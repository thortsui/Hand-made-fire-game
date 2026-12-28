// 把 MediaPipe 的 landmarks 整理成穩定的「兩隻手」。純函式模組，不碰 DOM。
// 不使用左右手標籤：合掌時常判錯，只用前一格的位置配對。

import { READY } from './config.js';

const PALM = [0, 5, 9, 13, 17];
const TIPS = [8, 12, 16];

function mean(points, ids, aspect) {
  let x = 0, y = 0;
  for (const i of ids) { x += points[i].x * aspect; y += points[i].y; }
  return { x: x / ids.length, y: y / ids.length };
}

/** 一隻手的量測值。座標單位是「畫面高度」，x 已乘上長寬比。 */
export function measureHand(landmarks, aspect) {
  let cx = 0, cy = 0;
  for (const p of landmarks) { cx += p.x * aspect; cy += p.y; }
  cx /= landmarks.length; cy /= landmarks.length;
  let r = 0;
  for (const p of landmarks) r += (p.x * aspect - cx) ** 2 + (p.y - cy) ** 2;
  // 21 點的均方根半徑乘 3，約等於整隻手的長度
  const size = 3 * Math.sqrt(r / landmarks.length);
  return {
    x: cx, y: cy, size,
    palm: mean(landmarks, PALM, aspect),
    tips: mean(landmarks, TIPS, aspect),
    landmarks,
  };
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export class HandTracks {
  constructor() { this.reset(); }

  reset() {
    this.tracks = [];   // 最多兩筆：{ id, hand, t }
    this.nextId = 1;
    this.scale = 0;     // 平滑後的手部大小，用來正規化
    this.lastT = null;
  }

  /** @returns {{pair: [hand,hand]|null, single: {id, hand}|null, seen: number, scale: number}} */
  update(t, rawHands, aspect) {
    this.tracks = this.tracks.filter((k) => t - k.t < 1000);
    let hands = rawHands
      .filter((lm) => lm && lm.length === 21)
      .map((lm) => measureHand(lm, aspect))
      .filter((h) => h.size > 0.02);

    // 同一隻手被偵測成兩隻：幾乎完全重疊就只留一隻
    if (hands.length >= 2) {
      const s = (hands[0].size + hands[1].size) / 2;
      const same = dist(hands[0].palm, hands[1].palm) < 0.1 * s
        && dist(hands[0].tips, hands[1].tips) < 0.1 * s;
      hands = same ? [hands[0]] : hands.slice(0, 2);
    }

    if (hands.length) {
      const s = hands.reduce((a, h) => a + h.size, 0) / hands.length;
      const dt = this.lastT == null ? 1e9 : t - this.lastT;
      this.scale = this.scale ? this.scale + (s - this.scale) * (1 - Math.exp(-dt / 500)) : s;
      this.lastT = t;
    }

    const assigned = this.#assign(hands);
    for (const [k, hand] of assigned) { k.hand = hand; k.t = t; }

    let pair = null, single = null;
    if (assigned.length === 2) {
      const [a, b] = [...assigned].sort((m, n) => m[0].id - n[0].id);
      pair = [a[1], b[1]];
    } else if (assigned.length === 1) {
      single = { id: assigned[0][0].id, hand: assigned[0][1] };
    }
    return { pair, single, seen: hands.length, scale: this.scale };
  }

  #assign(hands) {
    const T = this.tracks;
    const add = (hand) => {
      const k = { id: this.nextId++, hand, t: 0 };
      T.push(k);
      return k;
    };
    if (hands.length === 0) return [];
    if (hands.length === 1) {
      const h = hands[0];
      if (T.length === 0) return [[add(h), h]];
      const k = T.reduce((p, c) => (dist(c.hand, h) < dist(p.hand, h) ? c : p));
      // 離已知的手都很遠，而且還有空位：是新的手
      if (T.length < 2 && dist(k.hand, h) > 0.8 * h.size) return [[add(h), h]];
      return [[k, h]];
    }
    const [a, b] = hands;
    if (T.length === 0) {
      // 固定用畫面左右決定初始順序
      const [l, r] = a.x <= b.x ? [a, b] : [b, a];
      return [[add(l), l], [add(r), r]];
    }
    if (T.length === 1) {
      const near = dist(T[0].hand, a) <= dist(T[0].hand, b) ? a : b;
      const other = near === a ? b : a;
      const k = T[0];
      return [[k, near], [add(other), other]];
    }
    const keep = dist(T[0].hand, a) + dist(T[1].hand, b);
    const swap = dist(T[0].hand, b) + dist(T[1].hand, a);
    return keep <= swap ? [[T[0], a], [T[1], b]] : [[T[0], b], [T[1], a]];
  }
}

/** 判斷雙手是否就位。寬容：合掌後只看到一隻手也能過。 */
export class ReadyGate {
  constructor() { this.reset(); }

  reset() {
    this.since = null; this.lastOk = -1e9; this.lastPair = -1e9;
    this.kind = null; this.hint = 'none'; this.progress = 0;
  }

  /** @param frame HandTracks.update 的結果 @param spot 找到的合掌位置（{score, size}），沒有就是 null @returns {boolean} */
  update(t, frame, spot = null) {
    let kind = null;
    this.hint = 'none';
    if (frame.pair) {
      const [a, b] = frame.pair;
      const s = (a.size + b.size) / 2;
      if (s < READY.minSize) this.hint = 'far';
      else if (dist(a, b) > READY.maxDistance * s) this.hint = 'apart';
      else { kind = 'two'; this.lastPair = t; }
    } else if (frame.single) {
      if (frame.single.hand.size < READY.minSize) this.hint = 'far';
      else { kind = 'one'; this.hint = 'one'; }
    }

    // MediaPipe 看不清楚時，改信自己訓練的合掌偵測
    if (kind !== 'two' && spot && spot.score >= READY.spotScore) {
      if (spot.size < READY.minSize * .75) { kind = null; this.hint = 'far'; }   // 指尖朝鏡頭時，畫面上的手比較短
      else { kind = 'spot'; }
    }

    if (kind) {
      if (this.since == null || t - this.lastOk > READY.gapMs) this.since = t;
      this.lastOk = t;
      this.kind = kind;
    } else if (t - this.lastOk > READY.gapMs || this.hint === 'apart') {
      this.since = null;
    }
    if (this.since == null) { this.progress = 0; return false; }

    const need = this.kind === 'two' ? READY.twoHandsMs : this.kind === 'spot' ? READY.spotMs
      : t - this.lastPair < 3000 ? READY.oneHandRecentMs : READY.oneHandMs;
    this.progress = Math.min(1, (t - this.since) / need);
    if (this.progress > 0.15) this.hint = 'hold';
    return kind != null && this.progress >= 1;
  }
}
