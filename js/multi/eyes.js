// 鏡頭 → 手的位置和搓動次數。沿用單人的鏡頭、MediaPipe、搓手判斷，影像只在這台裝置上處理。

import { openCamera, closeCamera } from '../camera.js';
import { HandDetector, ModelError } from '../detector.js';
import { HandPipeline } from '../pipeline.js';
import { parseModel } from '../rubnet.js';
import { makeHands } from '../sim.js';
import { SPOT } from '../config.js';
import { SPOT_EVERY } from './config.js';
import { HandSteer } from './steer.js';

SPOT.playEveryMs = SPOT_EVERY;      // 只影響多人頁：要一直知道手在哪裡

export class Eyes {
  /** @param o.sim 模擬的手 {hz, x}（x 是畫面上的左右 0～1）；沒有就用真的鏡頭 */
  constructor(video, { sim = null, cpu = false } = {}) {
    Object.assign(this, { video, sim, cpu, live: false, session: 0, detector: null, pipeline: new HandPipeline(), steer: new HandSteer(), ms: 0, skipped: 0, fresh: null, lastTime: -1, frameAt: 0, phase: 0, counting: false, onEnd: () => {} });
  }

  /** 開鏡頭、載入模型。失敗會丟出帶 kind 的錯誤（說明在 ui.js 的 ERRORS） */
  async open(progress = () => {}) {
    const id = ++this.session; if (this.sim) { this.live = true; return; }
    progress('請允許使用鏡頭');
    const stream = await openCamera(this.video), stale = () => id !== this.session; if (stale()) { stream.getTracks().forEach((t) => t.stop()); return; }
    document.body.classList.add('camera-on'); const track = stream.getVideoTracks()[0], ended = () => { if (!stale()) { this.close(); this.onEnd(); } };
    track.addEventListener('ended', ended);
    if (!this.detector) {
      const d = await HandDetector.create({ delegate: this.cpu ? 'CPU' : 'GPU', onProgress: (r) => { if (!stale()) progress(r < 1 ? `載入手部模型 ${Math.round(r * 100)}%` : '準備手部偵測'); } });
      d.onFatal = () => { this.detector = null; ended(); }; this.detector = d;
    }
    if (!this.pipeline.rub) {
      try { const res = await fetch(new URL('../../models/rub.bin', import.meta.url)); if (!res.ok) throw new Error(`HTTP ${res.status}`); this.pipeline.use(parseModel(await res.arrayBuffer())); } catch (e) { throw new ModelError('model', e); }
    }
    if (stale()) return; if (track.readyState !== 'live') { ended(); return; }
    this.pipeline.reset(); this.steer.reset(); this.live = true; this.#watch(id);
  }
  close() { this.session++; this.live = false; closeCamera(this.video); document.body.classList.remove('camera-on'); this.pipeline.reset(); this.steer.reset(); }

  #watch(id) {
    const v = this.video; if (!v.requestVideoFrameCallback) return;
    const next = (now, meta) => { if (id !== this.session) return; const t = meta.captureTime; this.fresh = Number.isFinite(t) && Math.abs(now - t) < 500 ? t : now; v.requestVideoFrameCallback(next); };
    v.requestVideoFrameCallback(next);
  }
  #frame(now) {
    const v = this.video; if (v.requestVideoFrameCallback) { const t = this.fresh; this.fresh = null; return t; }
    if (v.currentTime === this.lastTime) return null; this.lastTime = v.currentTime; return now;
  }

  /** 新的一局開始計次 */
  start() { this.pipeline.startCounting(); }

  /**
   * 每個畫面幀呼叫。沒有新影格就回傳 null。
   * @param playing 正在計次  @param warm 倒數中（先看動作暖身）
   * @returns {{hand, strokes, stroke, seen, hint, t}|null}
   */
  look(now, playing, warm) {
    if (!this.live) return null; let t = now, found, source = this.video, w = this.video.videoWidth, h = this.video.videoHeight;
    if (this.sim) {
      if (now - this.frameAt < 30) return null; const S = this.sim; w = innerWidth; h = innerHeight; source = null;
      this.phase += S.hz * Math.min(100, now - this.frameAt) / 1000; found = S.x == null ? [] : makeHands(S.hz ? this.phase : null, { x: 1 - S.x, aspect: w / h, size: w < h ? .2 : .34, noise: .008, drift: .008 });
    } else {
      t = this.#frame(now); if (t == null || !w) return null;
      // MediaPipe 在這台裝置上偏慢時，遊戲中隔幾格才跑一次，把影格速度留給搓手判斷
      if (!playing || this.ms < 12 || ++this.skipped >= 3) { const s = performance.now(); this.skipped = 0; found = this.detector ? this.detector.detect(this.video, t) : []; this.ms += (performance.now() - s - this.ms) * .1; } else found = null;
    }
    this.frameAt = now; const out = this.pipeline.process(t, found, source, w, h, playing, playing || warm), q = this.steer.update(t, out, !!found?.length, w / h);
    return { ...q, stroke: out.stroke, seen: q.hand != null, hint: this.pipeline.gate.hint, t };
  }
}
