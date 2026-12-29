// 多人畫面：一根長樹幹、所有人的木棍和火、溫度分布、往外擴散的熱環。只看 session.frame() 給的狀態，不管規則。

import { Effects } from '../effects.js';
import { RULE } from './config.js';
import { falloff } from './sim.js';
import { makeRandom } from '../sim.js';

const TAU = Math.PI * 2, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), mix = (a, b, k) => a + (b - a) * k;
/** 每個人的顏色：在鏡頭畫面和火光上都分得出來 */
export const COLORS = ['#ffd23f', '#4cc9f0', '#ff5d8f', '#80ed99', '#c39bff', '#ff8c42', '#f4f4f4', '#5b8cff'];
const RING_EVERY = .5, RING_LIFE = 1.5, SLICES = 40;

/** 升溫（度）→ 木頭發紅的顏色和不透明度 */
function glowColor(rise) {
  const k = clamp(rise / 520, 0, 1);
  return `rgba(255,${Math.round(45 + 105 * k ** 1.5)},${Math.round(12 + 60 * k ** 3)},${(clamp(rise / 25, 0, 1) * (.06 + .86 * k ** .9)).toFixed(3)})`;
}

export class TrunkView {
  constructor(canvas) {
    this.canvas = canvas; this.g = canvas.getContext('2d');
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches; this.small = Math.min(screen.width, screen.height) < 600;
    this.fx = new Effects({ reduced: this.reduced, small: this.small });
    const r = makeRandom(45); this.edge = Array.from({ length: SLICES + 1 }, () => r());      // 燒掉的邊緣高低不平
    this.men = new Map(); this.rings = []; this.slow = 0; this.time = 0; this.ash = 0;
    this.resize();
  }

  resize() {
    const w = this.canvas.clientWidth || innerWidth, h = this.canvas.clientHeight || innerHeight, dpr = Math.min(devicePixelRatio || 1, this.small ? 1.5 : 2, Math.sqrt(2_600_000 / (w * h)));
    this.w = w; this.h = h; this.dpr = this.fx.dpr = dpr; this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    const pad = Math.max(14, w * .035), portrait = h > w;
    this.L = w - pad * 2; this.x0 = pad; this.T = clamp(Math.min(this.L * .085, h * .13), 30, 96);      // 樹幹長度、左端、粗細
    this.y = h * (portrait ? .74 : h < 480 ? .68 : .78); this.base = this.y; this.S = clamp(h * (portrait ? .2 : .27), 90, 260); this.R = clamp(this.L * .0085, 4.5, 11);   // 樹幹中線、木棍長度和半徑
    this.font = clamp(Math.min(w, h) * .032, 12, 19);
    this.#paintBark();
  }

  clear() { this.fx.clear(); this.men.clear(); this.rings.length = 0; this.ash = 0; }
  /** 自己的木棍立刻跟著手轉，不等網路 */
  spin(id, delta) { const m = this.men.get(id); if (m) m.kick += delta * 9; }

  /** 樹幹的樹皮只畫一次，之後直接貼 */
  #paintBark() {
    const { L, T, dpr } = this, c = this.bark = document.createElement('canvas'); c.width = Math.ceil(L * dpr); c.height = Math.ceil(T * dpr);
    const g = c.getContext('2d'), r = makeRandom(7); g.scale(dpr, dpr);
    const b = g.createLinearGradient(0, 0, 0, T); for (const [o, k] of [[0, '#c08a55'], [.16, '#b07a48'], [.5, '#85552f'], [.82, '#553319'], [1, '#2f1b0e']]) b.addColorStop(o, k);
    g.fillStyle = b; g.beginPath(); g.roundRect(0, 0, L, T, T * .3); g.fill(); g.clip();
    for (let i = 0; i < L / 5; i++) {      // 樹皮裂紋：長短不一、順著樹幹
      const x = r() * L, y = T * (.06 + .92 * r()), n = 14 + r() * 70, k = (r() - .5) * 5; g.strokeStyle = r() < .72 ? `rgba(42,22,10,${.2 + r() * .4})` : `rgba(255,214,160,${.08 + r() * .16})`; g.lineWidth = .8 + r() * 2;
      g.beginPath(); g.moveTo(x, y); g.bezierCurveTo(x + n * .3, y + k, x + n * .6, y - k, x + n, y + k * .4); g.stroke();
    }
    for (let i = 0; i < Math.max(2, L / 230); i++) {      // 樹節
      const x = L * (.08 + .84 * r()), y = T * (.35 + .35 * r()), q = T * (.08 + .07 * r()); for (let j = 3; j > 0; j--) { g.strokeStyle = `rgba(38,20,9,${.7 - j * .14})`; g.lineWidth = 1.4; g.beginPath(); g.ellipse(x, y, q * j * .62, q * j * .42, .1, 0, TAU); g.stroke(); }
    }
    for (const [x, s] of [[0, 1], [L, -1]]) { const e = g.createLinearGradient(x, 0, x + s * T * .5, 0); e.addColorStop(0, 'rgba(20,10,5,.65)'); e.addColorStop(1, 'rgba(20,10,5,0)'); g.fillStyle = e; g.fillRect(0, 0, L, T); }
  }

  px(x) { return this.x0 + x * this.L; }
  /** 燒到 burn（0～1）時，x 那裡樹幹上緣的高度 */
  #top(x, burn) { const p = clamp(x, 0, 1) * SLICES, i = Math.min(SLICES - 1, Math.floor(p)), n = mix(this.edge[i], this.edge[i + 1], p - i); return this.y - this.T / 2 + this.T * (burn ** 1.4 * .52 + burn * .16 * n + this.ash * .24); }
  #shape(burn) {
    const g = this.g, { x0, L, T, y } = this, bottom = y + T / 2, left = this.#top(0, burn), right = this.#top(1, burn), q = Math.min(T * .3, (bottom - left) * .45);
    g.beginPath(); g.moveTo(x0, left + q); g.quadraticCurveTo(x0, left, x0 + q, this.#top(q / L, burn));
    for (let i = 1; i < SLICES; i++) g.lineTo(this.px(i / SLICES), this.#top(i / SLICES, burn));
    g.lineTo(x0 + L - q, this.#top(1 - q / L, burn)); g.quadraticCurveTo(x0 + L, right, x0 + L, right + q); g.lineTo(x0 + L, bottom - q); g.quadraticCurveTo(x0 + L, bottom, x0 + L - q, bottom); g.lineTo(x0 + q, bottom); g.quadraticCurveTo(x0, bottom, x0, bottom - q); g.closePath();
  }

  /**
   * @param f     session.frame() 的結果（phase、rise、left、men）
   * @param o.me  自己的 id   @param o.who  Map(id → {name, color})   @param o.over 結束幾秒了（還沒結束是 null）   @param o.first 冠軍的 id
   * @param o.labels 要不要畫名字和溫度   @param o.y 樹幹的高度（畫面比例），不給就用平常的位置
   */
  render(dt, f, { me = null, who = new Map(), over = null, first = [], labels = true, y = null } = {}) {
    this.y = y == null ? this.base : this.h * y;
    const { g, w, h, fx } = this; this.slow += ((dt > .028 ? 1 : 0) - this.slow) * .03; if (this.slow > .6 && fx.quality > .4) { fx.quality -= .15; this.slow = .2; }
    dt = Math.min(dt, .05); this.time += dt;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); g.clearRect(0, 0, w, h); if (!f) { fx.update(dt); return; }
    const burn = f.phase === 'countdown' ? 0 : clamp(1 - f.left / RULE.time, 0, 1); this.ash = over == null ? 0 : clamp((over - .2) / 1.3, 0, 1);
    const n = f.men.length || 1, cap = fx.max * fx.quality * .5 / n;      // 每個人分到的火焰粒子數
    for (const m of f.men) {
      let q = this.men.get(m.id); if (!q) this.men.set(m.id, q = { a: m.id, kick: 0, fire: 0, ring: 0, bump: 0 });
      q.kick *= Math.exp(-dt * 9); q.a += (m.id === me ? q.kick * 9 : m.hz * 6 * Math.sin(this.time * m.hz * TAU)) * dt; q.fire += (m.fire - q.fire) * (1 - Math.exp(-dt / .12)); q.bump = m.pushed ? 1 : Math.max(0, q.bump - dt * 4); q.dir = m.pushed || q.dir;
      q.ring += dt; if (f.phase === 'play' && m.hz > .5 && q.ring > RING_EVERY) { q.ring = 0; this.rings.push({ x: m.x, t: 0, mine: m.id === me }); }
      if (over != null) { q.fire = first.includes(m.id) ? Math.max(20, m.avg) * (1 - clamp((over - 4) / 6, 0, .6)) : q.fire * Math.exp(-over * .4); }
      const x = this.px(m.x), y = this.#top(m.x, burn), k = Math.sqrt(clamp(q.fire, 0, 260) / 100), s = this.S * (.16 + .62 * k);
      if (q.fire > 1.5) fx.emitFire(x, y + 3, s, this.R * (.9 + 1.5 * k), Math.min(48, cap / .62) * clamp(.35 + k * .8, 0, 1), dt, 'f' + m.id);
      if (m.hz > .4 && m.temp > 45 || this.ash) fx.emitSmoke(x, y, this.S * .42, clamp((m.temp - 25) / 500, .04, .5) / Math.sqrt(n), dt, this.ash > 0);
      if (m.hz > .5 && m.temp > 130) fx.emitSparks(x, y, this.S * .5, (m.temp - 100) * .05 / Math.sqrt(n), dt, .8 + k * .4);
    }
    fx.update(dt);
    for (const r of this.rings) r.t += dt; this.rings = this.rings.filter((r) => r.t < RING_LIFE);

    this.#trunk(f, burn); this.#ringsOn(burn); const stand = 1 - this.ash;
    if (stand > 0) for (const m of f.men) if (m.id !== me) this.#stick(m, who.get(m.id), burn, stand, false);
    const mine = f.men.find((m) => m.id === me); if (mine && stand > 0) this.#stick(mine, who.get(me), burn, stand, true);
    for (const m of f.men) { const q = this.men.get(m.id), k = Math.sqrt(q.fire / 100); fx.drawGlow(g, this.px(m.x), this.#top(m.x, burn), this.S * (.12 + .5 * k), clamp(k * .55, 0, .6)); }
    fx.drawSmoke(g); fx.drawFire(g); if (labels) { if (over == null || over < 1.2) this.#names(f.men, me, who, burn); this.#ticks(f.rise); }
  }

  #trunk(f, burn) {
    const { g, x0, L, T, y } = this; g.fillStyle = 'rgba(0,0,0,.4)'; g.beginPath(); g.ellipse(x0 + L / 2, y + T * .56, L * .51, T * .17, 0, 0, TAU); g.fill();
    g.save(); this.#shape(burn); g.clip(); g.drawImage(this.bark, x0, y - T / 2, L, T);
    // 隨時間變焦黑：從上緣往下、整根一起
    const c = g.createLinearGradient(0, y - T / 2 + T * burn * .4, 0, y + T / 2); c.addColorStop(0, `rgba(12,7,5,${.2 + .72 * burn})`); c.addColorStop(1, `rgba(16,9,6,${.86 * burn ** 1.5})`); g.fillStyle = c; g.fillRect(x0, y - T, L, T * 2);
    // 溫度分布：越熱越紅、越亮
    const e = g.createLinearGradient(x0, 0, x0 + L, 0); for (let i = 0; i <= 32; i++) e.addColorStop(i / 32, glowColor(f.rise[i * 2] * (1 - this.ash * .5)));
    g.globalCompositeOperation = 'lighter'; g.fillStyle = e; g.fillRect(x0, y - T, L, T * 2);
    if (burn > .05) {      // 燒裂的縫透出火光
      g.lineWidth = Math.max(1.2, T * .025); for (let i = 0; i < SLICES; i++) { const x = (i + this.edge[i]) / SLICES, k = clamp(f.rise[Math.min(64, Math.round(x * 64))] / 300, .12, 1) * burn * (.6 + .4 * Math.sin(this.time * 3 + i * 1.7)); const px = this.px(x), a = this.#top(x, burn) + T * .04, d = T * (.15 + .3 * this.edge[(i * 7) % SLICES]); g.strokeStyle = `rgba(255,120,30,${k.toFixed(2)})`; g.beginPath(); g.moveTo(px, a); g.lineTo(px + (this.edge[i] - .5) * T * .3, a + d * .5); g.lineTo(px + (this.edge[(i * 3) % SLICES] - .5) * T * .4, a + d); g.stroke(); }
    }
    g.restore();
  }

  /** 熱環：以鑽點為中心往外擴散，走到熱半徑的邊緣剛好消失（亮度就是熱的分布） */
  #ringsOn(burn) {
    const g = this.g, R = RULE.heatRadius * this.L; g.save(); g.globalCompositeOperation = 'lighter';
    for (const r of this.rings) {
      const k = r.t / RING_LIFE, a = falloff(k) * (r.mine ? .6 : .34); if (a < .02) continue; const x = this.px(r.x), y = this.#top(r.x, burn) + this.T * .12;
      g.strokeStyle = `rgba(255,${Math.round(190 - 90 * k)},${Math.round(90 - 60 * k)},${a.toFixed(3)})`; g.lineWidth = (r.mine ? 3 : 2) * (1.3 - k * .7); g.beginPath(); g.ellipse(x, y, Math.max(1, R * k), Math.max(1, Math.min(R * k * .3, this.T * 1.15 * Math.sqrt(k))), 0, 0, TAU); g.stroke();
    }
    g.restore();
  }

  #stick(m, who, burn, stand, mine) {
    const { g, S, R } = this, q = this.men.get(m.id), color = COLORS[who?.color ?? 0], foot = this.#top(m.x, burn) + this.T * .1, top = foot - S * stand;
    g.save(); g.translate(this.px(m.x), foot); g.rotate(q.bump * (q.dir ?? 0) * .1); g.globalAlpha = (m.on ? 1 : .4) * Math.min(1, stand * 2);
    const len = foot - top; if (mine) { g.fillStyle = color; g.globalAlpha *= .3; g.beginPath(); g.roundRect(-R - 5, -len - 5, R * 2 + 10, len + 8, R + 5); g.fill(); g.globalAlpha /= .3; }
    const b = g.createLinearGradient(-R, 0, R, 0); for (const [o, c] of [[0, '#4a2c18'], [.28, '#b07846'], [.45, '#d6a268'], [.7, '#925e34'], [1, '#382012']]) b.addColorStop(o, c); g.fillStyle = b; g.beginPath(); g.roundRect(-R, -len, R * 2, len, [R * .8, R * .8, R * .5, R * .5]); g.fill();
    for (let i = 0; i < 7; i++) { const a = q.a + i * 2.4, z = Math.cos(a); if (z < .1) continue; g.strokeStyle = i % 3 ? `rgba(58,30,12,${.7 * z})` : `rgba(255,226,176,${.5 * z})`; g.lineWidth = Math.max(1, R * .2 * z); const x = Math.sin(a) * R * .9, y = -len * (.12 + (i * .37) % .6); g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + len * .2); g.stroke(); }
    for (const at of [.9, .3]) {      // 自己顏色的繩圈，斜紋看得出在轉
      const y = -len * at, bh = Math.max(7, R * 1.9); g.fillStyle = color; g.fillRect(-R - 1, y, R * 2 + 2, bh); g.fillStyle = 'rgba(30,14,6,.6)';
      for (let i = 0; i < 5; i++) { const a = q.a + i * TAU / 5, z = Math.cos(a); if (z < 0) continue; const x = Math.sin(a) * R; g.beginPath(); g.moveTo(x - R * .18 * z, y); g.lineTo(x + R * .18 * z, y); g.lineTo(x + R * .42 * z, y + bh); g.lineTo(x + R * .06 * z, y + bh); g.fill(); }
    }
    const c = g.createLinearGradient(0, 0, 0, -len * .28); c.addColorStop(0, 'rgba(14,8,5,.95)'); c.addColorStop(1, 'rgba(20,10,6,0)'); g.fillStyle = c; g.fillRect(-R, -len * .28, R * 2, len * .28);
    g.restore();
  }

  /** 名字和火力：排不下就往上疊一層 */
  #names(men, me, who, burn) {
    const { g, font: s } = this, rows = []; this.tags = []; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    for (const m of men) {
      const p = who.get(m.id); g.font = `700 ${s}px system-ui, 'PingFang TC', 'Microsoft JhengHei UI', sans-serif`;
      let name = m.id === me ? '你' : p?.name ?? ''; const most = Math.max(4, Math.floor(this.L / men.length / s * 1.9)); if ([...name].length > most) name = [...name].slice(0, most - 1).join('') + '…';
      const text = `${name} ${Math.round(m.fire)}`, tw = g.measureText(text).width + 14, x = clamp(this.px(m.x), tw / 2 + 4, this.w - tw / 2 - 4); let r = 0; while (rows[r] && rows[r] > x - tw / 2 - 3) r++; rows[r] = x + tw / 2;
      const top = this.#top(m.x, burn) + this.T * .1 - this.S - 10, y = top - s * .8 - r * (s + 10); if (r) { g.strokeStyle = COLORS[p?.color ?? 0]; g.globalAlpha = .6; g.lineWidth = 1.5; g.beginPath(); g.moveTo(this.px(m.x), top + 6); g.lineTo(this.px(m.x), y + s * .7); g.stroke(); }
      this.tags.push({ left: x - tw / 2, right: x + tw / 2, top: y - s * .8, bottom: y + s * .8 });      // 給版面測試用
      g.globalAlpha = m.on ? 1 : .5; g.fillStyle = m.id === me ? 'rgba(122,58,18,.95)' : 'rgba(21,16,12,.78)'; g.beginPath(); g.roundRect(x - tw / 2, y - s * .8, tw, s * 1.6, 4); g.fill(); g.fillStyle = COLORS[p?.color ?? 0]; g.fillText(text, x, y + 1);
    }
    g.globalAlpha = 1;
  }

  #ticks(rise) {
    const { g, font } = this, y = this.y + this.T * .5 + font * 1.15; g.font = `600 ${font * .82}px system-ui, sans-serif`; g.textBaseline = 'middle'; g.fillStyle = '#f6e8cf'; g.shadowColor = 'rgba(0,0,0,.9)'; g.shadowBlur = 5;
    for (const [x, a] of [[0, 'left'], [.25, 'center'], [.5, 'center'], [.75, 'center'], [1, 'right']]) { g.textAlign = a; g.fillText(`${Math.round(25 + rise[x * 64])}°C`, this.px(x), y); }
    g.shadowBlur = 0;
  }
}
