// 手在鏡頭裡的左右位置 → 樹幹上的位置（0～1），並且在橫移太快時不讓搓動計數。純邏輯，不碰畫面。

import { STEER as C } from './config.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class HandSteer {
  constructor() { this.reset(); }

  reset() { this.x = null; this.hand = null; this.seenAt = -1e9; this.lastT = null; this.path = []; this.slide = 0; this.blockAt = -1e9; this.block = 0; this.part = 0; this.lost = 0; }

  /**
   * 每處理一格影像呼叫一次。
   * @param out   HandPipeline.process 的結果
   * @param fresh 這一格 MediaPipe 有沒有看到手（out.frame 會留著舊的，不能直接用）
   * @returns {{hand:number|null, strokes:number}} hand 是樹幹上的位置；strokes 是這一格算數的單向次數
   */
  update(t, out, fresh, aspect) {
    const dt = this.lastT == null ? 0 : (t - this.lastT) / 1000; this.lastT = t;
    const at = this.#where(out, fresh);
    if (at) {
      if (t - this.seenAt > C.keep) { this.x = null; this.path = []; }
      this.seenAt = t;
      this.path.push({ t, x: at.x }); while (t - this.path[0].t > C.slideWindow) this.path.shift();
      const from = this.path[0], span = t - from.t;
      this.slide = span > C.slideWindow * .4 ? Math.abs(at.x - from.x) / (span / 1000) / Math.max(.06, at.size) : 0;
      // 畫面是鏡像：手往右，鏡頭座標變小，樹幹上往右
      const half = Math.max(C.minReach, Math.min(C.reach, .48 - at.size / 2 / aspect)), goal = clamp(.5 + (.5 - at.x / aspect) / (2 * half), 0, 1);
      this.x = this.x == null ? goal : this.x + (goal - this.x) * (1 - Math.exp(-dt / C.smooth));
      this.hand = this.hand == null ? this.x : clamp(this.x, this.hand - C.dead, this.hand + C.dead) === this.x ? this.hand : this.x + (this.x > this.hand ? -C.dead : C.dead);
    } else if (t - this.seenAt > C.keep) { this.hand = null; this.slide = 0; }
    return { hand: this.hand, strokes: this.#count(t, out.stroke?.added ?? 0) };
  }

  /** 橫移越快，採計越少；停下來後再等一下，因為計數本來就慢半拍 */
  #count(t, added) {
    const block = clamp((this.slide - C.slideOk) / (C.slideMax - C.slideOk), 0, 1);
    if (block >= this.block || t - this.blockAt > C.slideHold) { this.block = block; this.blockAt = t; }
    this.part += added * (1 - this.block); this.lost += added * this.block;
    const n = Math.floor(this.part + 1e-9); this.part -= n; return n;
  }

  /** 手的中心和大小，單位是畫面高度。優先用「合掌偵測」：指尖朝鏡頭時 MediaPipe 常只看到一隻手，中心會跳來跳去 */
  #where({ spot, frame }, fresh) {
    if (spot) return spot;
    if (!fresh) return null;
    if (frame.pair) { const [a, b] = frame.pair; return { x: (a.x + b.x) / 2, size: Math.max(a.size, b.size) }; }
    return frame.single ? { x: frame.single.hand.x, size: frame.single.hand.size } : null;
  }
}
