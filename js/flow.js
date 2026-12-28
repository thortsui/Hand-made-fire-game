// 手部區域的畫面流動（備援訊號）。輸入是小張灰階圖，純計算、不碰 DOM。
//
// 合掌面對鏡頭時，兩隻手各占區域的一半。搓動時一半放大（靠近鏡頭）、另一半縮小，
// 或一上一下。做法：切成小格各自估計位移，找出最近一秒最主要的運動圖樣，
// 訊號就是沿著這個圖樣的位移；再檢查圖樣能不能用「整體平移＋縮放」解釋，
// 能解釋的是兩手一起動，不算搓動。

export const FLOW_SIZE = 40;      // 灰階圖邊長
export const FLOW_REGION = 2.0;   // 取樣範圍，單位是手的大小

function blur(src, n) {
  const tmp = new Float32Array(n * n), out = new Float32Array(n * n);
  const at = (i) => Math.max(0, Math.min(n - 1, i));
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    tmp[y * n + x] = (src[y * n + at(x - 1)] + 2 * src[y * n + x] + src[y * n + at(x + 1)]) / 4;
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    out[y * n + x] = (tmp[at(y - 1) * n + x] + 2 * tmp[y * n + x] + tmp[at(y + 1) * n + x]) / 4;
  }
  return out;
}

/** 解 3x3 對稱線性方程（克拉瑪法則）。 */
function solve3(m, b) {
  const [a, c, d, , e, f, , , g] = m;
  const A = e * g - f * f, B = d * f - c * g, D = c * f - d * e;
  const det = a * A + c * B + d * D;
  if (Math.abs(det) < 1e-9) return [0, 0, 0];
  const E = a * g - d * d, F = c * d - a * f, G = a * e - c * c;
  return [
    (A * b[0] + B * b[1] + D * b[2]) / det,
    (B * b[0] + E * b[1] + F * b[2]) / det,
    (D * b[0] + F * b[1] + G * b[2]) / det,
  ];
}

const GRID = 5, CELLS = GRID * GRID;   // 判斷是不是整體移動時，把區域切成 5×5 小格
const MODE_WINDOW = 1000;              // 看最近多久（毫秒）
const RIGID_LIMIT = 0.38;              // 3D 手實測：整體移動 ≤ 0.25，搓動 ≥ 0.49

/** 每個小格的平移，依序排成 [u0, v0, u1, v1, …] */
function cellMotion(p, q, n) {
  const out = new Float64Array(CELLS * 2), size = n / GRID;
  for (let k = 0; k < CELLS; k++) {
    const x0 = (k % GRID) * size, y0 = Math.floor(k / GRID) * size;
    let a = 250, b = 0, c = 250, d = 0, e = 0;    // 250：正則化
    for (let y = Math.max(1, y0 - 1); y < Math.min(n - 1, y0 + size + 1); y++) {
      for (let x = Math.max(1, x0 - 1); x < Math.min(n - 1, x0 + size + 1); x++) {
        const i = y * n + x;
        const ix = (p[i + 1] - p[i - 1] + q[i + 1] - q[i - 1]) / 4;
        const iy = (p[i + n] - p[i - n] + q[i + n] - q[i - n]) / 4;
        const it = q[i] - p[i], w = 1 / (1 + (it / 25) ** 2);
        a += w * ix * ix; b += w * ix * iy; c += w * iy * iy; d -= w * ix * it; e -= w * iy * it;
      }
    }
    const det = a * c - b * b;
    out[k * 2] = (c * d - b * e) / det; out[k * 2 + 1] = (a * e - b * d) / det;
  }
  return out;
}

/** 一段時間內最主要的運動圖樣（第一主成分，冪次法） */
function mainPattern(rows, start) {
  const d = CELLS * 2;
  let v = start;
  if (!v) {
    const energy = (r) => r.reduce((s, x) => s + x * x, 0);
    v = rows.reduce((a, b) => (energy(a) > energy(b) ? a : b));
  }
  for (let it = 0; it < 6; it++) {
    const w = new Float64Array(d);
    for (const r of rows) {
      let s = 0;
      for (let i = 0; i < d; i++) s += r[i] * v[i];
      for (let i = 0; i < d; i++) w[i] += s * r[i];
    }
    const len = Math.hypot(...w);
    if (len < 1e-12) return null;
    v = w.map((x) => x / len);
  }
  return v;
}

/**
 * 運動圖樣有多少比例「不能」用整體平移＋縮放解釋。
 * 兩手一起動 → 接近 0；兩手反向搓 → 接近 1。只看有在動的小格，靜止的背景不參與。
 */
function nonRigid(v) {
  let max = 0;
  for (let k = 0; k < CELLS; k++) max = Math.max(max, Math.hypot(v[k * 2], v[k * 2 + 1]));
  const m = new Float64Array(9), b = [0, 0, 0], used = [];
  m[8] = 1e-6;
  let total = 0;
  for (let k = 0; k < CELLS; k++) {
    const p = { u: v[k * 2], v: v[k * 2 + 1], x: k % GRID - (GRID - 1) / 2, y: Math.floor(k / GRID) - (GRID - 1) / 2 };
    if (Math.hypot(p.u, p.v) < 0.3 * max) continue;
    used.push(p);
    m[0]++; m[4]++; m[2] += p.x; m[5] += p.y; m[8] += p.x * p.x + p.y * p.y;
    b[0] += p.u; b[1] += p.v; b[2] += p.u * p.x + p.v * p.y;
    total += p.u * p.u + p.v * p.v;
  }
  if (used.length < 3 || total < 1e-12) return 0;     // 格數太少，什麼都能解釋
  m[6] = m[2]; m[7] = m[5];
  const [U, V, S] = solve3(m, b);
  return used.reduce((s, p) => s + (p.u - U - S * p.x) ** 2 + (p.v - V - S * p.y) ** 2, 0) / total;
}

export class FlowTracker {
  constructor() { this.reset(); }

  reset() {
    this.prev = null; this.lastT = 0; this.shift = new Float64Array(CELLS * 2);
    this.history = []; this.pattern = null; this.tick = 0;
    this.residual = 0;      // 0：整體移動，1：兩手反向
  }

  /** 取樣區域移動後要呼叫，避免把區域移動當成畫面流動。 */
  rebase() { this.prev = null; }

  /**
   * @returns {{value:number[], relative:boolean}} relative：是兩手反向在搓，不是整體移動
   */
  update(t, gray) {
    const n = FLOW_SIZE;
    const cur = blur(gray, n);
    const prev = this.prev, dt = t - this.lastT;
    this.prev = cur; this.lastT = t;
    if (prev && dt > 0 && dt <= 300) {
      const cells = cellMotion(prev, cur, n);
      const leak = Math.exp(-dt / 700);
      for (let i = 0; i < CELLS * 2; i++) this.shift[i] = this.shift[i] * leak + cells[i] * FLOW_REGION / n;
      this.history.push({ t, v: cells });
      while (t - this.history[0].t > MODE_WINDOW) this.history.shift();
      // 圖樣變化慢，兩格算一次就夠
      if (++this.tick % 2 === 0 && this.history.length >= 6) {
        this.pattern = mainPattern(this.history.map((h) => h.v), this.pattern);
        this.residual = this.pattern ? nonRigid(this.pattern) : 0;
      }
    }
    // 累積位移投影到主要圖樣上：正負交替就是來回
    let value = 0;
    if (this.pattern) for (let i = 0; i < CELLS * 2; i++) value += this.shift[i] * this.pattern[i];
    return { value: [value], relative: this.residual > RIGID_LIMIT };
  }
}
