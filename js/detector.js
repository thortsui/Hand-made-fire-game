// MediaPipe HandLandmarker 的包裝：載入、GPU 失敗退回 CPU、逐格推論。
// 所有檔案都從本站載入，不連外部伺服器。

const BASE = new URL('../vendor/mediapipe/', import.meta.url);
const url = (p) => new URL(p, BASE).href;

export class ModelError extends Error {
  constructor(kind, cause) { super(kind); this.kind = kind; this.cause = cause; }
}

async function download(href, onProgress) {
  const res = await fetch(href);
  if (!res.ok) throw new Error(`${href}：HTTP ${res.status}`);
  const total = Number(res.headers.get('Content-Length')) || 7_819_105;
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    onProgress(Math.min(1, got / total));
  }
  const out = new Uint8Array(got);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export class HandDetector {
  static async create({ onProgress = () => {}, delegate = 'GPU' } = {}) {
    const d = new HandDetector();
    let mp;
    try {
      [mp, d.model] = await Promise.all([
        import('../vendor/mediapipe/vision_bundle.mjs'),
        download(url('hand_landmarker.task'), onProgress),
      ]);
    } catch (e) { throw new ModelError('model', e); }
    if (!(await mp.FilesetResolver.isSimdSupported())) throw new ModelError('old');
    d.mp = mp;
    try {
      await d.#build(delegate);
    } catch (e) {
      if (delegate !== 'GPU') throw new ModelError('model', e);
      console.warn('GPU 無法使用，改用 CPU 偵測。', e);
      try { await d.#build('CPU'); } catch (e2) { throw new ModelError('model', e2); }
    }
    return d;
  }

  async #build(delegate) {
    this.landmarker?.close();
    this.landmarker = null;
    const made = await this.mp.HandLandmarker.createFromOptions(
      { wasmLoaderPath: url('wasm/vision_wasm_internal.js'), wasmBinaryPath: url('wasm/vision_wasm_internal.wasm') },
      {
        // 傳副本：建立時緩衝區可能被轉移，退回 CPU 時還要再用一次
        baseOptions: { modelAssetBuffer: this.model.slice(), delegate },
        runningMode: 'VIDEO', numHands: 2,
        // 合掌時信心偏低，門檻放寬
        minHandDetectionConfidence: 0.4, minHandPresenceConfidence: 0.4, minTrackingConfidence: 0.4,
      },
    );
    this.delegate = delegate;
    this.lastTs = 0; this.failures = 0;
    // 先空跑一次：GPU 不能用時這裡就會丟錯，也避免第一格卡頓
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    c.getContext('2d').fillRect(0, 0, 64, 64);
    made.detectForVideo(c, ++this.lastTs);
    this.landmarker = made;
  }

  /** @returns {Array<Array<{x,y,z}>>} 每隻手 21 點；失敗或重建中回傳空陣列 */
  detect(video, t) {
    if (!this.landmarker) return [];
    this.lastTs = Math.max(this.lastTs + 1, Math.round(t));
    try {
      const r = this.landmarker.detectForVideo(video, this.lastTs);
      this.failures = 0;
      return r.landmarks;
    } catch (e) {
      if (++this.failures >= 3) {
        if (this.delegate === 'GPU') {
          console.warn('GPU 偵測中斷，改用 CPU。', e);
          this.#build('CPU').catch((err) => { this.landmarker = null; this.onFatal?.(err); });
        } else { this.landmarker = null; this.onFatal?.(e); }
      }
      return [];
    }
  }
}
