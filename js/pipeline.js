// 一格影像 → 手部追蹤 → 就位判定 → 搓動計數。遊戲和 3D 測試共用這一條路。

import { HandTracks, ReadyGate } from './hands.js';
import { RubCounter } from './counter.js';
import { FlowTracker, FLOW_SIZE, FLOW_REGION } from './flow.js';

export class HandPipeline {
  constructor() {
    this.tracks = new HandTracks();
    this.gate = new ReadyGate();
    this.counter = new RubCounter();
    this.flow = new FlowTracker();
    const c = document.createElement('canvas');
    c.width = c.height = FLOW_SIZE;
    this.sampler = c.getContext('2d', { willReadFrequently: true });
    this.reset();
  }

  /** 新的一回合：重新等待就位 */
  reset() {
    this.tracks.reset(); this.gate.reset(); this.startCounting();
    this.region = null;
  }

  startCounting() { this.counter.reset(); this.flow.reset(); }

  /**
   * @param t       毫秒
   * @param hands   偵測到的 landmarks（0～2 隻）
   * @param source  影像（video 或 canvas）；沒有就不算畫面流動
   * @param counting 是否正在計次
   */
  process(t, hands, source, width, height, counting) {
    const aspect = width / height;
    const frame = this.tracks.update(t, hands, aspect);
    const ready = this.gate.update(t, frame);
    this.#moveRegion(frame);
    let stroke = null, gray = null;
    if (counting) {
      let flow = null;
      if (source && this.region) {
        gray = this.#sample(source, height);
        flow = this.flow.update(t, gray);
      }
      stroke = this.counter.update(t, frame, flow);
    }
    return { frame, ready, stroke, gray };
  }

  /** 取樣區域跟著手，但小幅移動不追，避免干擾流動估計。 */
  #moveRegion(frame) {
    const size = frame.scale * FLOW_REGION;
    let x, y, slack = 0.3;
    if (frame.pair) {
      const [a, b] = frame.pair;
      x = (a.x + b.x) / 2; y = (a.y + b.y) / 2;
    } else if (frame.single) {
      ({ x, y } = frame.single.hand); slack = 0.7;
    } else return;
    const r = this.region;
    if (r && Math.hypot(x - r.x, y - r.y) < slack * frame.scale && Math.abs(size / r.size - 1) < 0.3) return;
    this.region = { x, y, size };
    this.flow.rebase();
  }

  #sample(source, height) {
    const { x, y, size } = this.region, g = this.sampler, n = FLOW_SIZE;
    g.fillStyle = '#777'; g.fillRect(0, 0, n, n);
    g.drawImage(source, (x - size / 2) * height, (y - size / 2) * height, size * height, size * height, 0, 0, n, n);
    const d = g.getImageData(0, 0, n, n).data, out = new Float32Array(n * n);
    for (let i = 0; i < out.length; i++) out[i] = .3 * d[i * 4] + .59 * d[i * 4 + 1] + .11 * d[i * 4 + 2];
    return out;
  }
}
