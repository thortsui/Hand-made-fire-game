// 多人規則：溫度場、火力、推擠、計時、勝負。純邏輯，不碰畫面和網路；只有房主那台會跑。

import { RULE as R } from './config.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const N = R.cells + 1;
export const DT = 1 / 60;

// —— 溫度場 ——

const POWER = Math.log(.5) / Math.log(R.halfAt);
/** 離鑽點 r（熱半徑的幾倍）的地方，升溫是中心的多少：中心 1、2/3 處 0.5、邊緣 0 */
export const falloff = (r) => (r >= 1 ? 0 : 1 - Math.abs(r) ** POWER);

/** 在 x 鑽，讓那一點升溫 degrees 度，周圍依距離遞減。直接改 rise（各格點高出室溫幾度）。 */
export function heatAt(rise, x, degrees) {
  for (let i = 0; i < N; i++) rise[i] = Math.min(R.maxTemp - R.ambient, rise[i] + degrees * falloff(Math.abs(i / R.cells - x) / R.heatRadius));
}
export function cool(rise, dt) {
  const k = Math.exp(-R.cool * dt);
  for (let i = 0; i < N; i++) rise[i] *= k;
}
/** x 那一點高出室溫幾度（格點之間直線內插） */
export function riseAt(rise, x) {
  const p = clamp(x, 0, 1) * R.cells, i = Math.min(R.cells - 1, Math.floor(p));
  return rise[i] + (rise[i + 1] - rise[i]) * (p - i);
}
export const tempAt = (rise, x) => R.ambient + riseAt(rise, x);

/** 火力：位置的溫度和自己的速度要兩個都有，速度的影響比較大 */
export const firePower = (rise, hz) => 100 * (Math.max(0, rise) / R.refRise) ** R.heatPow * (Math.max(0, hz) / R.refHz) ** R.speedPow;

// —— 推擠 ——

/**
 * 每個人想去 want，但不能重疊、不能穿過、不能超出樹幹。
 * 推在一起的人合成一塊，整塊的位置是「推力加權平均」，所以推力大的人把別人帶走。
 * 做法是保序迴歸：先扣掉各人的寬度，再把順序顛倒的合併。不管幾個人連鎖都一次算完。
 * @param want 由左到右的想去位置   @param push 各人的推力
 */
export function separate(want, push, width = R.width) {
  const n = want.length, blocks = [];
  for (let i = 0; i < n; i++) {
    let b = { sum: (want[i] - i * width) * push[i], w: push[i], n: 1 };
    while (blocks.length && blocks.at(-1).sum / blocks.at(-1).w > b.sum / b.w) {
      const a = blocks.pop();
      b = { sum: a.sum + b.sum, w: a.w + b.w, n: a.n + b.n };
    }
    blocks.push(b);
  }
  const lo = width / 2, hi = 1 - width / 2 - (n - 1) * width, out = [];
  for (const b of blocks) for (let k = 0; k < b.n; k++) out.push(clamp(b.sum / b.w, lo, hi) + out.length * width);
  return out;
}

/** 手從 h0 移到 h1，目標跟著從 t0 走。用「剩下的路」等比例換算：手到底，木棍一定也到底；手沒動，目標就不動。 */
export function follow(t0, h0, h1) {
  if (h1 > h0) return h0 >= 1 ? t0 : t0 + (1 - t0) * (h1 - h0) / (1 - h0);
  if (h1 < h0) return h0 <= 0 ? t0 : t0 * (h1 / h0);
  return t0;
}

// —— 一局 ——

const round1 = (v) => Math.round(v * 10) / 10;

export class Sim {
  /** @param players [{id, hand}]：hand 是開始當下手的位置（0～1），不知道就 null。依手的位置決定誰在左邊。 */
  constructor(players, round = 1, random = Math.random) {
    this.round = round; this.t = 0; this.phase = 'countdown'; this.pre = R.countdown; this.left = R.time;
    this.rise = new Float64Array(N);
    this.heat = R.heatPerStroke / (1 + R.crowdHeat * (Math.max(1, players.length) - 1));
    const n = players.length;
    this.men = players.map((p) => ({ p, key: p.hand ?? random() })).sort((a, b) => a.key - b.key)
      .map(({ p }, i) => this.#man(p.id, n < 2 ? .5 : .12 + .76 * i / (n - 1)));
    this.tail = [];           // 最後 finalAvg 秒的火力
  }

  #man(id, x) {
    return { id, x, goal: x, hand: null, sent: null, credit: R.burst, due: 0, s1: 0, hz: 0, fire: 0, avg: 0, strokes: 0, pushed: 0, on: true, seen: false };
  }

  man(id) { return this.men.find((m) => m.id === id); }

  /**
   * 收到一個人的輸入。
   * @param hand  手的位置 0～1；null 表示看不到手
   * @param total 他累計的單向次數（0～65535 循環）。用累計值，掉封包也不會少算
   */
  input(id, hand, total) {
    const m = this.man(id);
    if (!m) return;
    m.seen = hand != null;
    if (m.sent != null && this.phase === 'play') m.due += Math.min(R.burst, (total - m.sent) & 65535);
    m.sent = total;
    if (hand == null) return;
    if (m.hand == null) { if (this.phase === 'countdown') m.goal = hand; }        // 倒數時先走到手的位置；局中重新連線就從現在的位置接著動
    else m.goal = follow(m.goal, m.hand, hand);
    m.hand = hand;
  }

  /** 換連線或換房主之後，累計次數要重新對齊 */
  resync(id) { const m = this.man(id); if (m) m.sent = null; }
  setOnline(id, on) { const m = this.man(id); if (m) { m.on = on; if (!on) { m.seen = false; m.sent = null; m.goal = m.x; } } }

  step(dt = DT) {
    if (this.phase === 'end') return;
    this.t += dt * 1000;
    this.#move(dt);
    if (this.phase === 'countdown') {
      this.pre -= dt;
      if (this.pre <= 1e-9) { this.phase = 'play'; this.pre = 0; }
      return;
    }
    cool(this.rise, dt);
    // 先把所有人的熱都加上去再算火，誰先誰後才沒有差別
    for (const m of this.men) {
      m.credit = Math.min(R.burst, m.credit + R.maxHz * 2 * dt);
      const n = Math.min(m.due, Math.floor(m.credit));
      m.due = 0; m.credit -= n; m.strokes += n;
      if (n) heatAt(this.rise, m.x, n * this.heat);
      const k = 1 - Math.exp(-dt / R.speedTau);        // 兩段平滑，數字才不會一跳一跳
      m.s1 += n / 2 / R.speedTau;
      m.hz += (m.s1 - m.hz) * k; m.s1 *= 1 - k;
    }
    for (const m of this.men) m.fire = firePower(riseAt(this.rise, m.x), m.hz);
    this.left = Math.max(0, this.left - dt);
    this.#average();
    if (this.left <= 1e-9) { this.left = 0; this.phase = 'end'; }
  }

  #average() {
    const keep = Math.round(R.finalAvg / DT);
    this.tail.push(this.men.map((m) => m.fire));
    if (this.tail.length > keep) this.tail.shift();
    this.men.forEach((m, i) => { m.avg = this.tail.reduce((s, f) => s + f[i], 0) / this.tail.length; });
  }

  #move(dt) {
    const M = this.men, want = [], push = [];
    for (const m of M) {
      if (m.seen && m.on && m.hand != null) {
        if (m.hand >= 1 - R.edge) m.goal = Math.min(1, m.goal + R.lean * dt);
        else if (m.hand <= R.edge) m.goal = Math.max(0, m.goal - R.lean * dt);
      }
      const v = m.on ? clamp((m.goal - m.x) * R.follow, -R.speed, R.speed) : 0;
      want.push(m.x + v * dt); push.push(m.on ? R.pushBase + R.pushPerHz * Math.min(R.maxHz, m.hz) : R.pushAway);
    }
    const at = separate(want, push), top = R.speed * dt;
    M.forEach((m, i) => {
      const old = m.x, moved = at[i] - old;
      m.x = at[i];
      // 被推離想去的地方：目標跟著讓開，手沒動就不會彈回去
      if (moved && (m.goal - m.x) * moved < 0) {
        const past = Math.abs(m.goal - old) < 1e-12 || (m.goal - old) * moved < 0 ? moved : m.x - m.goal;
        m.goal = clamp(m.goal + past, 0, 1);
      }
      const shoved = Math.abs(at[i] - want[i]) > top * .15 && (at[i] - want[i]) * moved > 0 && Math.abs(moved) > top * .1;
      m.pushed = shoved ? Math.sign(moved) : 0;
    });
  }

  /** 名次。火力四捨五入到小數一位，一樣就並列。 */
  ranking() { return rank(this.men.map((m) => ({ id: m.id, fire: m.avg, strokes: m.strokes }))); }

  // —— 快照：完整狀態，換房主時新房主靠它接著算 ——

  pack() {
    const M = this.men, b = new ArrayBuffer(HEAD + N * 2 + M.length * MAN), d = new DataView(b);
    d.setUint8(0, KIND); d.setUint8(1, this.round & 255); d.setUint8(2, PHASES.indexOf(this.phase)); d.setUint8(3, M.length);
    d.setUint32(4, Math.round(this.t)); d.setUint16(8, Math.round(this.pre * 1000)); d.setUint16(10, Math.round(this.left * 1000)); d.setUint16(12, Math.round(this.heat * 10000));
    let o = HEAD;
    for (let i = 0; i < N; i++, o += 2) d.setUint16(o, Math.round(this.rise[i] * 64));
    for (const m of M) {
      d.setUint8(o, m.id); d.setUint8(o + 1, (m.on ? 1 : 0) | (m.seen ? 2 : 0) | (m.pushed > 0 ? 4 : m.pushed < 0 ? 8 : 0));
      d.setUint16(o + 2, Math.round(m.x * 65535)); d.setUint16(o + 4, Math.round(m.goal * 65535)); d.setUint16(o + 6, Math.round(Math.min(60, m.hz) * 1000));
      d.setUint16(o + 8, Math.round(m.fire * 100)); d.setUint16(o + 10, Math.round(m.avg * 100)); d.setUint16(o + 12, m.strokes & 65535);
      o += MAN;
    }
    return b;
  }

  static load(s) {
    const q = new Sim([], s.round);
    Object.assign(q, { t: s.t, phase: s.phase, pre: s.pre, left: s.left, heat: s.heat, rise: Float64Array.from(s.rise) });
    q.men = s.men.map((m) => ({ ...q.#man(m.id, m.x), goal: m.goal, hz: m.hz, s1: m.hz, fire: m.fire, avg: m.avg, strokes: m.strokes, on: m.on }));
    // 最後一秒才換房主時，用已知的平均補滿
    q.tail = Array.from({ length: Math.min(Math.round(R.finalAvg / DT), Math.round((R.time - s.left) / DT)) }, () => q.men.map((m) => m.avg));
    return q;
  }
}

/** @param list [{id, fire, …}] → 由大到小，加上 fire（一位小數）和 rank。全部沒有火就沒有人贏（rank 都是 0）。 */
export function rank(list) {
  const l = list.map((m) => ({ ...m, fire: round1(m.fire) })).sort((a, b) => b.fire - a.fire || a.id - b.id);
  l.forEach((m, i) => { m.rank = !l[0].fire ? 0 : i && l[i - 1].fire === m.fire ? l[i - 1].rank : i + 1; });
  return l;
}

const KIND = 0xF1, HEAD = 14, MAN = 14, PHASES = ['countdown', 'play', 'end'];

/** 快照 → 物件；格式或數值不對回傳 null */
export function unpack(b) {
  if (!(b instanceof ArrayBuffer) || b.byteLength < HEAD + N * 2) return null;
  const d = new DataView(b), n = d.getUint8(3), phase = PHASES[d.getUint8(2)];
  if (d.getUint8(0) !== KIND || !phase || n > R.maxPlayers || b.byteLength !== HEAD + N * 2 + n * MAN) return null;
  const s = { round: d.getUint8(1), phase, t: d.getUint32(4), pre: Math.min(R.countdown, d.getUint16(8) / 1000), left: Math.min(R.time, d.getUint16(10) / 1000), heat: Math.min(R.heatPerStroke, d.getUint16(12) / 10000), rise: new Float32Array(N), men: [] };
  let o = HEAD;
  for (let i = 0; i < N; i++, o += 2) s.rise[i] = Math.min(R.maxTemp - R.ambient, d.getUint16(o) / 64);
  for (let i = 0; i < n; i++, o += MAN) {
    const f = d.getUint8(o + 1);
    s.men.push({ id: d.getUint8(o), on: !!(f & 1), seen: !!(f & 2), pushed: f & 4 ? 1 : f & 8 ? -1 : 0, x: d.getUint16(o + 2) / 65535, goal: d.getUint16(o + 4) / 65535, hz: Math.min(R.maxHz * 2, d.getUint16(o + 6) / 1000), fire: d.getUint16(o + 8) / 100, avg: d.getUint16(o + 10) / 100, strokes: d.getUint16(o + 12) });
  }
  return s;
}

// —— 訪客輸入：7 位元組 ——

export function packInput(seq, hand, strokes) {
  const b = new ArrayBuffer(7), d = new DataView(b);
  d.setUint8(0, 0xF2); d.setUint16(1, seq & 65535); d.setUint16(3, hand == null ? 65535 : Math.round(clamp(hand, 0, 1) * 10000)); d.setUint16(5, strokes & 65535);
  return b;
}
export function unpackInput(b) {
  if (!(b instanceof ArrayBuffer) || b.byteLength !== 7) return null;
  const d = new DataView(b), h = d.getUint16(3);
  if (d.getUint8(0) !== 0xF2 || (h > 10000 && h !== 65535)) return null;
  return { seq: d.getUint16(1), hand: h === 65535 ? null : h / 10000, strokes: d.getUint16(5) };
}
