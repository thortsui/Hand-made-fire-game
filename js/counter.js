// 搓動計數。純函式模組：輸入時間戳和整理好的手部資料，輸出「單向」次數。
//
// 三個訊號來源，各自跑一個峰谷偵測器：
//   two  兩手相對位移（掌心、指尖）＋兩手大小比（深度方向）
//   flow 手部區域左右兩半的相對畫面流動。合掌後 MediaPipe 多半只看到一隻手，實際上最常用這個
//   one  那一隻手自己的位移和大小（沒有畫面流動可用時的最後備援）
// 平時聽 two；它沒動靜而其他來源連續有動作時才換手，並補上中間漏掉的次數。

import { COUNTER as C } from './config.js';

const sub = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const norm = (a) => Math.sqrt(dot(a, a));

/** 多維訊號的峰谷偵測：自動找主要運動方向，用遲滯門檻判定折返。 */
export class StrokeDetector {
  constructor(minAmplitude) { this.min = minAmplitude; this.reset(); }

  reset() {
    this.buf = []; this.axis = null; this.dir = 0;
    this.filtered = null; this.extreme = null; this.start = null;
    this.events = [];       // 折返時間（取極值那一格的時間，不是確認的時間）
    this.lastT = -1e9; this.delta = 0; this.amplitude = 0;
  }

  #rebase(t, f) {
    this.buf = [{ t, f }]; this.filtered = f; this.dir = 0;
    this.start = { t, f }; this.extreme = { t, f }; this.delta = 0;
    this.lastT = t;
  }

  /** @returns {boolean} 這一格是否確認了一次折返 */
  push(t, raw) {
    const gap = t - this.lastT;
    if (gap <= 0) return false;
    if (!this.filtered || gap > C.gapMs || norm(sub(raw, this.filtered)) > C.jump) {
      this.#rebase(t, raw);
      return false;
    }
    this.lastT = t;
    // 約 8 Hz 的低通，依實際間隔計算，所以 15 fps 和 60 fps 行為一致
    const k = 1 - Math.exp(-2 * Math.PI * 8 * gap / 1000);
    const prev = this.filtered;
    const f = prev.map((v, i) => v + (raw[i] - v) * k);
    this.filtered = f;
    this.buf.push({ t, f });
    while (t - this.buf[0].t > C.windowMs) this.buf.shift();

    this.#updateAxis();
    this.delta = dot(this.axis, sub(f, prev));

    const proj = this.buf.map((b) => dot(this.axis, b.f)).sort((a, b) => a - b);
    const q = (p) => proj[Math.round(p * (proj.length - 1))];
    this.amplitude = q(0.92) - q(0.08);
    const th = Math.max(this.min, C.relThreshold * this.amplitude);

    if (this.dir === 0) {
      const d = dot(this.axis, sub(f, this.start.f));
      if (Math.abs(d) > th) { this.dir = Math.sign(d); this.extreme = { t, f }; }
      return false;
    }
    const ahead = this.dir * dot(this.axis, sub(f, this.extreme.f));
    if (ahead > 0) { this.extreme = { t, f }; return false; }
    if (-ahead < th) return false;

    const at = this.extreme.t;
    this.dir = -this.dir;
    this.extreme = { t, f };
    const last = this.events.at(-1) ?? -1e9;
    if (at - last < C.minHalfMs) return false;
    this.events.push(at);
    if (this.events.length > 40) this.events.shift();
    return true;
  }

  /** 對最近的樣本做主成分分析（冪次法），並維持正負號連續。 */
  #updateAxis() {
    const n = this.buf.length, d = this.buf[0].f.length;
    const m = Array(d).fill(0);
    for (const { f } of this.buf) for (let i = 0; i < d; i++) m[i] += f[i] / n;
    const cov = Array.from({ length: d }, () => Array(d).fill(0));
    for (const { f } of this.buf) {
      for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) cov[i][j] += (f[i] - m[i]) * (f[j] - m[j]);
    }
    let v = this.axis;
    if (!v) {
      // 從變化最大的那一維開始
      let best = 0;
      for (let i = 1; i < d; i++) if (cov[i][i] > cov[best][best]) best = i;
      v = Array(d).fill(0.01); v[best] = 1;
    }
    const before = v;
    for (let it = 0; it < 6; it++) {
      const w = cov.map((row) => dot(row, v));
      const l = norm(w);
      if (l < 1e-9) break;
      v = w.map((x) => x / l);
    }
    if (this.axis && dot(v, before) < 0) v = v.map((x) => -x);
    this.axis = v;
  }
}

export class RubCounter {
  constructor() { this.reset(); }

  reset() {
    this.two = new StrokeDetector(C.minTwo);
    this.one = new StrokeDetector(C.minOne);
    this.flow = new StrokeDetector(C.minFlow);
    this.leader = 'two';
    this.halfStrokes = 0;
    this.lastStroke = -1e9;   // 最後一次採計的折返時間
    this.leaderSince = -1e9;
    this.pairTimes = [];      // 最近每格有沒有看到兩隻手
    this.followId = null; this.followT = -1e9;
    this.startT = null;
    this.rubAt = -1e9;
    this.rubSince = null;     // 畫面流動從什麼時候起一直是「兩手反向」
  }

  get rounds() { return Math.floor(this.halfStrokes / 2); }

  /**
   * @param t      毫秒
   * @param frame  HandTracks.update 的結果
   * @param flow   FlowTracker 的結果 {value:[..], relative:boolean} 或 null
   * @returns {{added:number, spin:number, source:string, rate:number}}
   */
  update(t, frame, flow = null) {
    if (this.startT == null) { this.startT = t; this.lastStroke = t - C.minHalfMs; }
    const s = frame.scale || 1;

    if (frame.pair) {
      const [a, b] = frame.pair;
      this.two.push(t, [
        (a.palm.x - b.palm.x) / s, (a.palm.y - b.palm.y) / s,
        0.6 * (a.tips.x - b.tips.x) / s, 0.6 * (a.tips.y - b.tips.y) / s,
        0.9 * Math.log(a.size / b.size),
      ]);
    } else if (frame.single) {
      const { id, hand } = frame.single;
      // 只跟同一隻手；換手時重新起算，避免左右交替被誤認成搓動
      if (id !== this.followId && t - this.followT > 200) {
        this.followId = id;
        this.one.filtered = null;
      }
      if (id === this.followId) {
        this.followT = t;
        this.one.push(t, [hand.palm.x / s, hand.palm.y / s, 0.9 * Math.log(hand.size / s)]);
      }
    }
    if (flow) {
      this.flow.push(t, flow.value);
      if (flow.relative) { this.rubSince ??= t - C.rubLookbackMs; this.rubAt = t; }
      else if (t - this.rubAt > C.rubGapMs) this.rubSince = null;   // 一兩格的誤判不中斷
    }

    this.pairTimes.push({ t, ok: !!frame.pair });
    while (t - this.pairTimes[0].t > 500) this.pairTimes.shift();
    const pairRatio = this.pairTimes.filter((p) => p.ok).length / this.pairTimes.length;
    this.#chooseLeader(t, pairRatio >= 0.6, flow);

    // 備援訊號只採計「兩手反向」期間的動作；一變成整體移動就暫停，也不回頭補算
    const from = !flow || (this.leader === 'two' && pairRatio >= 0.6) ? this.startT : Math.max(this.startT, this.rubSince ?? Infinity);
    let added = 0;
    for (const e of this[this.leader].events) {
      if (e >= from && e - this.lastStroke >= C.minHalfMs) {
        this.lastStroke = e; added++;
      }
    }
    this.halfStrokes += added;

    const L = this[this.leader];
    return {
      added,
      spin: L.lastT === t ? 0.5 * L.delta / Math.max(L.amplitude, L.min) : 0,   // 各來源振幅不同，統一成單向約 0.5
      source: this.leader,
      rate: L.events.filter((e) => t - e < 1000).length / 2,
    };
  }

  #chooseLeader(t, pairTrusted, flow) {
    const from = Math.max(this.lastStroke + C.minHalfMs, flow ? this.rubSince ?? Infinity : -1e9);
    const recent = (name) => this[name].events.filter((e) => e > from && t - e < 900).length;
    const silent = t - this.lastStroke;

    if (this.leader !== 'two') {
      // 兩手訊號恢復而且真的有在動，才切回去
      const alive = this.two.events.filter((e) => t - e < 700).length >= 2;
      if (pairTrusted && (alive || silent > 700)) { this.#switch('two', t); return; }
    }
    if (silent < 300 || t - this.leaderSince < 300) return;
    // 畫面流動要「兩手反向」才可信；兩手一起平移時不會成立
    if (this.leader !== 'flow' && flow && recent('flow') >= (pairTrusted ? 3 : 2)) {
      this.#switch('flow', t); return;
    }
    // 單手訊號分不出搓動和整體平移，所以同樣受 rubSince 限制
    if (!pairTrusted && this.leader !== 'one' && recent('one') >= 2) this.#switch('one', t);
  }

  #switch(name, t) { this.leader = name; this.leaderSince = t; }
}
