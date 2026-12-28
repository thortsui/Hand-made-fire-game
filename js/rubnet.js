// 搓手判斷：兩個自己訓練的小型神經網路，用純 JavaScript 計算，不碰 DOM、不用外部函式庫。
//   HandsFinder  整個畫面 → 合掌的手在哪裡、多大
//   RubModel     手部區域的連續影格 → 正在搓的機率、搓到哪個相位、每秒幾個來回
//   PhaseCounter 把逐格輸出累計成次數
// 前處理和計數規則與 tools/rub/common.py 完全一致，tests/rubnet.test.mjs 會逐值比對。

export const RUB_SIZE = 64;      // 手部區域縮成的邊長
export const RUB_ROI = 1.6;      // 手部區域 = 兩手範圍的長邊 × 1.6
export const FIND_SIZE = 128;    // 找手用的影像長邊
const DIFF_GAIN = 4;

/** 半精度浮點數 → Float32Array */
function halfToFloat(u16) {
  const out = new Float32Array(u16.length);
  for (let i = 0; i < out.length; i++) {
    const h = u16[i], s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
    out[i] = e === 0 ? s * f * 2 ** -24 : s * (1 + f / 1024) * 2 ** (e - 15);
  }
  return out;
}

/** 模型檔：4 位元組表頭長度＋JSON 表頭＋半精度權重。回傳 {find, rub} 兩組層。 */
export function parseModel(buffer) {
  const n = new DataView(buffer).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, n)));
  const w = halfToFloat(new Uint16Array(buffer.slice(4 + n)));
  const take = ([at, len]) => w.subarray(at, at + len);
  const nets = {};
  for (const [name, layers] of Object.entries(head.nets)) {
    nets[name] = layers.map((l) => ({ ...l, w: take(l.w), b: take(l.b), ...(l.u ? { u: take(l.u) } : {}) }));
  }
  return nets;
}

/** 卷積（＋ReLU）。資料排列是 [y][x][通道]，權重是 [輸出][ky][kx][輸入]。邊界補 0。 */
function conv(x, w, h, L) {
  const { i: ci, o: co, k, s, p, w: W, b: B, relu } = L;
  const ow = Math.floor((w + 2 * p - k) / s) + 1, oh = Math.floor((h + 2 * p - k) / s) + 1;
  const out = (L.out?.length === ow * oh * co) ? L.out : (L.out = new Float32Array(ow * oh * co));
  const per = k * k * ci, row = k * ci;
  for (let oy = 0; oy < oh; oy++) {
    const y0 = oy * s - p, ka = Math.max(0, -y0), kb = Math.min(k, h - y0);
    for (let ox = 0; ox < ow; ox++) {
      const x0 = ox * s - p, xa = Math.max(0, -x0) * ci, xb = Math.min(k, w - x0) * ci, at = (oy * ow + ox) * co;
      let c = 0;
      for (; c + 3 < co; c += 4) {                 // 一次算四個輸出通道，輸入只讀一次
        let s0 = B[c], s1 = B[c + 1], s2 = B[c + 2], s3 = B[c + 3];
        for (let ky = ka; ky < kb; ky++) {
          const q = ((y0 + ky) * w + x0) * ci, r = c * per + ky * row;
          for (let j = xa; j < xb; j++) {
            const v = x[q + j];
            if (v === 0) continue;                 // ReLU 之後約一半是 0
            const u = r + j;
            s0 += v * W[u]; s1 += v * W[u + per]; s2 += v * W[u + 2 * per]; s3 += v * W[u + 3 * per];
          }
        }
        if (relu) { if (s0 < 0) s0 = 0; if (s1 < 0) s1 = 0; if (s2 < 0) s2 = 0; if (s3 < 0) s3 = 0; }
        out[at + c] = s0; out[at + c + 1] = s1; out[at + c + 2] = s2; out[at + c + 3] = s3;
      }
      for (; c < co; c++) {
        let sum = B[c];
        for (let ky = ka; ky < kb; ky++) {
          const q = ((y0 + ky) * w + x0) * ci, r = c * per + ky * row;
          for (let j = xa; j < xb; j++) sum += x[q + j] * W[r + j];
        }
        out[at + c] = relu && sum < 0 ? 0 : sum;
      }
    }
  }
  return { x: out, w: ow, h: oh };
}

function dense(x, L) {
  const { i: n, o: m, w: W, b: B, relu } = L, out = L.out ??= new Float32Array(m);
  for (let c = 0; c < m; c++) {
    let s = B[c];
    for (let j = 0, r = c * n; j < n; j++) s += x[j] * W[r + j];
    out[c] = relu && s < 0 ? 0 : s;
  }
  return out;
}

const sigmoid = (v) => 1 / (1 + Math.exp(-v));

/** GRU 一步（和 PyTorch 的定義相同）。h 會直接更新。 */
function gru(x, h, L) {
  const { i: n, o: m, w: W, u: U, b: B } = L, g = L.tmp ??= new Float64Array(m * 6);
  for (let c = 0; c < m * 3; c++) {
    let a = B[c], b = B[m * 3 + c];
    for (let j = 0, r = c * n; j < n; j++) a += x[j] * W[r + j];
    for (let j = 0, r = c * m; j < m; j++) b += h[j] * U[r + j];
    g[c] = a; g[m * 3 + c] = b;
  }
  for (let c = 0; c < m; c++) {
    const r = sigmoid(g[c] + g[m * 3 + c]), z = sigmoid(g[m + c] + g[m * 4 + c]);
    const nw = Math.tanh(g[m * 2 + c] + r * g[m * 5 + c]);
    h[c] = (1 - z) * nw + z * h[c];
  }
}

export class HandsFinder {
  constructor(layers) { this.layers = layers; }

  /** 影像放在左上角、長邊 128；高寬補黑到 32 的倍數，下緣至少留 8 像素 */
  static pad(n) { return Math.min(FIND_SIZE, Math.ceil((n + 8) / 32) * 32); }

  /**
   * @param rgba 補黑後的影像（寬 w、高 h）
   * @param most 最多幾個候選
   * @returns {{score:number, x:number, y:number, size:number}[]} 分數由高到低；位置和大小都以 128 像素為 1
   */
  find(rgba, w, h, most = 4) {
    const n = w * h, x = this.input?.length === n * 3 ? this.input : (this.input = new Float32Array(n * 3));
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) x[i * 3 + c] = (rgba[i * 4 + c] / 255 - .5) * 4;
    let t = { x, w, h };
    for (const L of this.layers) t = conv(t.x, t.w, t.h, L);
    const o = t.x, u = 8 / FIND_SIZE, cells = t.w * t.h, list = [];
    const left = this.left?.length === cells ? this.left : (this.left = new Float32Array(cells));
    for (let i = 0; i < cells; i++) left[i] = o[i * 4];
    while (list.length < most) {
      let k = 0;
      for (let i = 1; i < cells; i++) if (left[i] > left[k]) k = i;
      if (list.length && sigmoid(left[k]) < .2) break;
      const r = {
        score: sigmoid(left[k]),
        x: (k % t.w + .5 + o[k * 4 + 1]) * u, y: (Math.floor(k / t.w) + .5 + o[k * 4 + 2]) * u,
        size: Math.exp(o[k * 4 + 3]),
      };
      list.push(r);
      const cx = k % t.w, cy = Math.floor(k / t.w), far = Math.max(1.5, .6 * r.size / u);   // 同一雙手附近的格子不再列入
      for (let i = 0; i < cells; i++) if (Math.hypot(i % t.w - cx, Math.floor(i / t.w) - cy) < far) left[i] = -99;
    }
    return list;
  }
}

/** 128×128 的 RGBA → 64×64 灰階（每 2×2 平均） */
export function toGray(rgba, out = new Float32Array(RUB_SIZE * RUB_SIZE)) {
  const n = RUB_SIZE, m = n * 2;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let s = 0;
    for (let j = 0; j < 4; j++) { const i = ((y * 2 + (j >> 1)) * m + x * 2 + (j & 1)) * 4; s += .3 * rgba[i] + .59 * rgba[i + 1] + .11 * rgba[i + 2]; }
    out[y * n + x] = s / 4;
  }
  return out;
}

export class RubModel {
  constructor(layers) {
    this.conv = layers.filter((l) => l.t === 'conv');
    [this.fc, this.head] = layers.filter((l) => l.t === 'fc');
    this.gru = layers.find((l) => l.t === 'gru');
    this.input = new Float32Array(RUB_SIZE * RUB_SIZE * 2);
    this.feat = new Float32Array(this.gru.i);
    this.reset();
  }

  reset() { this.h = new Float32Array(this.gru.o); this.prev = null; this.lastT = null; }

  /**
   * @param t    毫秒
   * @param gray 64×64 灰階；cut：手部區域剛移動，不能和上一格相減
   * @returns {{p:number, sin:number, cos:number, rate:number, dt:number}} rate：每秒來回數
   */
  step(t, gray, cut = false) {
    const n = gray.length, X = this.input;
    const dt = this.lastT == null ? .0333 : (t - this.lastT) / 1000;
    if (!this.prev || dt > .5) cut = true;
    let m = 0, d0 = 0;
    for (let i = 0; i < n; i++) m += gray[i];
    m /= n;
    if (!cut) { for (let i = 0; i < n; i++) d0 += gray[i] - this.prev[i]; d0 /= n; }
    let v = 0;
    for (let i = 0; i < n; i++) v += (gray[i] - m) ** 2;
    const sd = Math.sqrt(v / n) + 8, k = DIFF_GAIN / sd;
    for (let i = 0; i < n; i++) {
      X[i * 2] = (gray[i] - m) / sd;
      X[i * 2 + 1] = cut ? 0 : Math.max(-4, Math.min(4, (gray[i] - this.prev[i] - d0) * k));
    }
    this.prev = gray.slice(); this.lastT = t;
    let c = { x: X, w: RUB_SIZE, h: RUB_SIZE };
    for (const L of this.conv) c = conv(c.x, c.w, c.h, L);
    const f = this.feat;
    f.set(dense(c.x, this.fc));
    f[f.length - 2] = Math.log(Math.max(.008, Math.min(.25, dt)) / .0333); f[f.length - 1] = cut ? 1 : 0;
    gru(f, this.h, this.gru);
    const o = dense(this.h, this.head);
    return { p: sigmoid(o[0]), sin: o[1], cos: o[2], rate: 2 * Math.log1p(Math.exp(o[3])), dt };
  }
}

export const COUNT_RULE = {
  on: .7, off: .5,         // 「相位一致程度＋機率加分」超過 on 開始算，低於 off 停
  trust: .3,               // 機率加分的比重
  tau: .2,                 // 一致程度的平均時間（秒）
  sure: .7, keep: .5,      // 或者機率夠高也算
  back: .05,               // 開始時補上確認所花的時間（秒）
  gain: .35, minRate: .3,
};

/**
 * 逐格輸出 → 累計來回數。
 * 模型是用 3D 手訓練的，看到真人時「正在搓的機率」常偏低，但相位仍跟得很準。
 * 所以相位照著速度穩定前進（一致程度高），或機率高，有一個成立就算在搓。
 * 計數用預測的速度往前推，再用預測的相位慢慢校正，不會多跳或漏跳。
 */
export class PhaseCounter {
  constructor(rule = COUNT_RULE) { this.rule = rule; this.reset(); }

  reset() { this.total = 0; this.active = false; this.phase = 0; this.u = this.v = this.sin = this.cos = this.step = 0; }

  /** 開始計次：累計歸零。如果已經在搓，就從目前的相位接著算。 */
  zero() { this.total = this.step = 0; }

  /** @returns {number} 這一格前進了多少個來回 */
  push({ p, sin, cos, rate, dt }) {
    const R = this.rule, w = 2 * Math.PI * rate * dt, c = Math.cos(w), s = Math.sin(w);
    const m = Math.hypot(this.sin, this.cos) + .05;           // 上一格的相位照速度往前推，現在應該在哪裡
    const ec = (this.cos * c - this.sin * s) / m, es = (this.sin * c + this.cos * s) / m, a = 1 - Math.exp(-dt / R.tau);
    this.u += (cos * ec + sin * es - this.u) * a; this.v += (sin * ec - cos * es - this.v) * a;
    this.sin = sin; this.cos = cos;
    const q = Math.min(.9933, Math.max(.0067, p)), score = Math.hypot(this.u, this.v) + R.trust * Math.log(q / (1 - q)) / 5;
    const th = Math.atan2(sin, cos) / (2 * Math.PI), r = rate > R.minRate ? rate : 0;
    let step = 0;
    if (!this.active) {
      if (score > R.on || p > R.sure) { this.active = true; this.phase = th; step = r * R.back; }
    } else {
      const adv = r * dt;
      let e = th - (this.phase + adv); e -= Math.floor(e + .5);
      step = Math.max(0, adv + R.gain * Math.min(1, Math.hypot(sin, cos)) * e);
      this.phase += step;
      if (score < R.off && p < R.keep) this.active = false;
    }
    this.total += step; this.step = step;
    return step;
  }
}
