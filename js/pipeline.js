// 一格影像 → 找到合掌的手 → 就位判定 → 搓動計數。遊戲和 3D 測試共用這一條路。
//
// 指尖朝向鏡頭時，MediaPipe 常常找不到手，所以多一個自己訓練的「找合掌的手」網路（HandsFinder）。
// 搓動由手部區域的連續影格判斷（RubModel），不靠關節座標。

import { HandTracks, ReadyGate } from './hands.js';
import { RubCounter } from './counter.js';
import { HandsFinder, RubModel, PhaseCounter, toGray, FIND_SIZE, RUB_SIZE, RUB_ROI } from './rubnet.js';
import { SPOT } from './config.js';

const board = (w, h) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'medium'; g.fillStyle = '#000';
  return g;
};

export class HandPipeline {
  /** @param nets parseModel 的結果；模擬模式沒有影像，可以不給 */
  constructor(nets = null) {
    this.tracks = new HandTracks();
    this.gate = new ReadyGate();
    this.simCounter = new RubCounter();     // 模擬模式只有關節座標，用原本的座標算法
    this.counter = new PhaseCounter();
    if (nets) this.use(nets);
    this.reset();
  }

  use(nets) {
    this.finder = new HandsFinder(nets.find); this.rub = new RubModel(nets.rub);
    this.patch = board(RUB_SIZE * 2, RUB_SIZE * 2); this.wide = board(FIND_SIZE, FIND_SIZE);
    this.gray = new Float32Array(RUB_SIZE * RUB_SIZE);
  }

  /** 新的一回合：重新等待就位 */
  reset() {
    this.tracks.reset(); this.gate.reset(); this.rub?.reset(); this.counter.reset(); this.startCounting();
    this.frame = { pair: null, single: null, seen: 0, scale: 0 };
    this.region = null;            // 手部區域：中心和邊長，單位是畫面高度（x 已乘長寬比）
    this.spot = null;              // 最近一次找到的合掌位置
    this.lookedAt = this.spotAt = this.movedAt = -1e9; this.far = 0; this.out = this.cells = this.found = null;
    this.queue = []; this.locked = false; this.turn = 0;
  }

  /** 開始計次。倒數時已經在搓也沒關係，從現在的相位接著算。 */
  startCounting() {
    this.simCounter.reset(); this.counter.zero(); this.half = 0;
  }

  /** 目前累計的單向次數 */
  get halfStrokes() { return this.half; }

  /**
   * @param t       毫秒
   * @param hands   MediaPipe 的 landmarks（0～2 隻）；null 表示這一格沒有跑 MediaPipe
   * @param source  影像（video 或 canvas）；模擬模式沒有影像，傳 null
   * @param counting 是否正在計次；watching：是否要先看手部動作（倒數時暖身）
   */
  process(t, hands, source, width, height, counting, watching = counting) {
    const aspect = width / height;
    if (hands) this.frame = this.tracks.update(t, hands, aspect);
    const frame = this.frame;
    if (!source || !this.rub) {
      const ready = this.gate.update(t, frame);
      const stroke = counting ? this.simCounter.update(t, frame) : null;
      if (stroke) this.half += stroke.added;
      return { frame, ready, stroke, seen: frame.seen > 0, spot: null };
    }

    if (t - this.lookedAt >= (watching ? SPOT.playEveryMs : SPOT.waitEveryMs)) { this.lookedAt = t; this.#look(t, source, width, height); this.#aim(t, hands ?? [], aspect); }
    const spot = t - this.spotAt < SPOT.keepMs ? this.spot : null;
    const ready = this.gate.update(t, frame, spot);
    let stroke = null;
    if (watching && this.region) {
      const cut = this.regionUsed !== this.region; this.regionUsed = this.region;
      this.out = this.rub.step(t, this.#sample(source, height), cut);
      const from = Math.sin(2 * Math.PI * this.counter.phase), step = this.counter.push(this.out);
      if (counting) {
        const half = Math.floor(this.counter.total * 2 + 1e-6), added = half - this.half; this.half = half;
        stroke = { added, spin: step ? .25 * (Math.sin(2 * Math.PI * this.counter.phase) - from) : 0, rate: this.counter.active ? this.out.rate : 0, p: this.out.p };
      }
    } else if (counting) stroke = { added: 0, spin: 0, rate: 0, p: 0 };
    return { frame, ready, stroke, seen: frame.seen > 0 || !!spot, spot };
  }

  /**
   * 找合掌的手，每次只跑一次網路：
   * 還沒鎖定時，先看全畫面挑出最多兩個候選，再逐一放大確認；鎖定後就放大看手附近，隔幾次才重看全畫面。
   */
  #look(t, source, width, height) {
    const long = Math.max(width, height) / height;            // 畫面長邊，單位是畫面高度
    if (this.queue.length) {
      const c = this.queue.shift(), r = this.#zoom(source, height, c, long);
      r.score = (r.score + c.score) / 2;
      const ok = r.score >= SPOT.minScore || (r.score >= SPOT.movingScore && c.move > .5), rank = r.score + c.bonus;
      if (ok && rank > (this.found?.rank ?? 0)) this.found = { ...r, rank };
      if (!this.queue.length) {
        this.locked = !!this.found; if (this.found) this.#set(t, this.found);
        this.found = null; this.turn = 0;
      }
    } else if (this.locked && ++this.turn < 4) {
      const r = this.#zoom(source, height, this.spot, long);
      if (r.score >= SPOT.minScore) this.#set(t, r); else this.turn = 9;
    } else {
      const k = FIND_SIZE / Math.max(width, height), w = Math.round(width * k), h = Math.round(height * k), g = this.wide;
      const pw = HandsFinder.pad(w), ph = HandsFinder.pad(h), u = FIND_SIZE / h, now = this.region;
      g.fillRect(0, 0, FIND_SIZE, FIND_SIZE); g.drawImage(source, 0, 0, w, h);
      const rgba = g.getImageData(0, 0, pw, ph).data, motion = this.#motion(rgba, pw, ph);
      this.queue = this.finder.find(rgba, pw, ph).map((r) => {
        // 背景裡靜止、有點像手的東西，分數可能和真的手差不多；有在動的優先，正在看的位置也稍微優先
        const move = motion(r), c = { x: r.x * u, y: r.y * u, size: r.size * u, score: r.score, move };
        c.bonus = .35 * move + (now && Math.hypot(c.x - now.x, c.y - now.y) < .2 * now.size ? .1 : 0);
        return c;
      }).filter((c) => c.score > .1).sort((p, q) => q.score + q.bonus - p.score - p.bonus).slice(0, 2);
      if (!this.queue.length) this.locked = false;
    }
  }

  #set(t, { x, y, size, score }) { this.spot = { x, y, size, score }; this.spotAt = t; }

  /** 放大某個位置（三倍手的範圍）再找一次 */
  #zoom(source, height, at, long) {
    const side = Math.min(long, Math.max(.15 * long, at.size * 3)), g = this.wide, x0 = at.x - side / 2, y0 = at.y - side / 2;
    g.fillRect(0, 0, FIND_SIZE, FIND_SIZE);
    g.drawImage(source, x0 * height, y0 * height, side * height, side * height, 0, 0, FIND_SIZE, FIND_SIZE);
    const [r] = this.finder.find(g.getImageData(0, 0, FIND_SIZE, FIND_SIZE).data, FIND_SIZE, FIND_SIZE, 1);
    return { x: x0 + r.x * side, y: y0 + r.y * side, size: r.size * side, score: r.score };
  }

  /** 和上次找手的影像比，某個範圍比整個畫面多動了多少（0～1） */
  #motion(rgba, w, h) {
    const cw = w >> 3, ch = h >> 3, now = new Float32Array(cw * ch), was = this.cells, d = new Float32Array(cw * ch);
    for (let y = 0; y < ch * 8; y++) for (let x = 0; x < cw * 8; x++) now[(y >> 3) * cw + (x >> 3)] += rgba[(y * w + x) * 4 + 1] / 64;
    this.cells = now;
    if (was?.length !== now.length) return () => 0;
    for (let i = 0; i < d.length; i++) d[i] = Math.abs(now[i] - was[i]);
    const usual = Float32Array.from(d).sort()[d.length >> 1];
    return ({ x, y, size }) => {
      const k = FIND_SIZE / 8, r = size / 2; let s = 0, n = 0;
      for (let j = Math.max(0, Math.floor((y - r) * k)); j < Math.min(ch, (y + r) * k); j++) for (let i = Math.max(0, Math.floor((x - r) * k)); i < Math.min(cw, (x + r) * k); i++) { s += d[j * cw + i]; n++; }
      return n ? Math.min(1, Math.max(0, (s / n - 1.5 * usual - .7) / 4)) : 0;
    };
  }

  /** 手部區域跟著手，但小幅移動不追，避免把區域移動當成手在動。 */
  #aim(t, hands, aspect) {
    let goal = this.spotAt === t ? this.spot : null;
    if (!goal && this.frame.seen && hands.length) {      // 網路沒把握時，用 MediaPipe 的關節範圍
      let a = 9, b = 9, c = -9, d = -9;
      for (const lm of hands) for (const p of lm) { a = Math.min(a, p.x); c = Math.max(c, p.x); b = Math.min(b, p.y); d = Math.max(d, p.y); }
      goal = { x: (a + c) / 2 * aspect, y: (b + d) / 2, size: 1.12 * Math.max((c - a) * aspect, d - b) };
    }
    if (!goal) return;
    const size = goal.size * RUB_ROI, r = this.region;
    if (r) {
      const off = Math.hypot(goal.x - r.x, goal.y - r.y) / r.size, grow = Math.abs(Math.log(size / r.size));
      if (off < .16 && grow < .28) { this.far = 0; return; }
      if (++this.far < 2 || t - this.movedAt < 300) return;        // 連續兩次都偏了才移動
    }
    this.region = { x: goal.x, y: goal.y, size }; this.movedAt = t; this.far = 0;
  }

  #sample(source, height) {
    const { x, y, size } = this.region, g = this.patch, n = RUB_SIZE * 2;
    g.fillRect(0, 0, n, n);
    g.drawImage(source, (x - size / 2) * height, (y - size / 2) * height, size * height, size * height, 0, 0, n, n);
    return toGray(g.getImageData(0, 0, n, n).data, this.gray);
  }
}
