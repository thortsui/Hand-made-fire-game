// 合成手部資料。給單元測試，以及網址加 ?sim=… 的模擬模式使用。

// 一隻直立、掌心朝側面的手（單位：手長，原點在中心附近）
const BASE = [
  [0, .5], [-.14, .36], [-.2, .2], [-.2, .06], [-.18, -.06],
  [-.1, .02], [-.1, -.18], [-.09, -.3], [-.08, -.4],
  [-.02, 0], [-.01, -.22], [0, -.36], [0, -.48],
  [.06, .03], [.07, -.18], [.07, -.3], [.07, -.4],
  [.13, .1], [.14, -.06], [.14, -.16], [.14, -.24],
];

/** 可重現的亂數 */
export function makeRandom(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param phase  搓動相位，單位「來回」；null 表示不動
 * @param o.dy      上下位移振幅（手長）
 * @param o.depth   深度造成的大小變化振幅（比例）
 * @param o.gap     兩手中心距離（手長）
 * @param o.noise   每個點的雜訊；o.drift 整隻手一起晃的雜訊
 */
export function makeHands(phase, o = {}) {
  const {
    x = .5, y = .52, size = .34, aspect = 16 / 9, gap = .32,
    dy = .16, depth = .12, noise = 0, drift = 0, random = Math.random,
  } = o;
  const w = phase == null ? 0 : Math.sin(2 * Math.PI * phase);
  const g = () => (random() + random() + random() - 1.5) * 1.15;   // 近似常態
  return [-1, 1].map((side) => {
    const s = size * (1 + side * depth * w);
    const cx = x * aspect + side * gap * size / 2 + g() * drift * size;
    const cy = y + side * dy * w * size + g() * drift * size;
    return BASE.map(([px, py]) => ({
      x: (cx - side * px * s + g() * noise * size) / aspect,
      y: cy + py * s + g() * noise * size,
      z: 0,
    }));
  });
}

/** 模擬模式的劇本：回傳某個時間點的手。playing 是回合開始後的毫秒數，未開始為 null。 */
export function simScript(name, t, playing, aspect) {
  const size = aspect < 1 ? .2 : .34;
  const base = { aspect, size, noise: .008, drift: .008 };
  if (t < 900) return [];
  if (playing == null) {
    const k = Math.min(1, (t - 900) / 1200);
    return makeHands(null, { ...base, gap: 1.9 - 1.58 * k });
  }
  const s = playing / 1000;
  if (name === 'slow') return makeHands(s * 1.4, base);
  if (name === 'stop') return makeHands(s < 4 ? s * 3.6 : null, base);
  if (name === 'lost') return s > 3 && s < 6 ? [] : makeHands(s * 3.6, base);
  if (name === 'one') return makeHands(s * 3.6, base).slice(0, 1);
  return makeHands(s * 3.6, base);   // good
}
