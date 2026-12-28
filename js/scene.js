// 疊在鏡頭畫面上的場景：木棍、木板、餘燼，加上粒子。

import { Effects } from './effects.js';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const FINGERS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
const PALM = [0, 1, 5, 9, 13, 17];

export class Scene {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.layer = document.createElement('canvas');   // 木棍單獨一層，才能挖掉被手擋住的部分
    this.lg = this.layer.getContext('2d');
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.small = Math.min(screen.width, screen.height) < 600;
    this.fx = new Effects({ reduced: this.reduced, small: this.small });
    // 木紋：固定在棍子表面，跟著轉
    this.grain = Array.from({ length: 22 }, (_, i) => ({
      a: (i * 2.399) % TAU, from: (i * .37) % 1, len: .1 + ((i * .61) % 1) * .3, dark: i % 3 !== 0,
    }));
    this.realHands = true;     // 模擬模式沒有真的手，不用挖空
    this.angle = 0; this.spinV = 0;
    this.anchor = null;
    this.slow = 0;
    this.resize();
  }

  resize() {
    const w = this.canvas.clientWidth || innerWidth, h = this.canvas.clientHeight || innerHeight;
    const dpr = Math.min(devicePixelRatio || 1, this.small ? 1.5 : 2, Math.sqrt(2_600_000 / (w * h)));
    this.w = w; this.h = h; this.dpr = this.fx.dpr = dpr;
    for (const c of [this.canvas, this.layer]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    this.anchor = null;
  }

  /** 鏡頭座標（0～1，未鏡像）→ 螢幕座標（鏡像、object-fit: cover） */
  toScreen(p, aspect) {
    const scale = Math.max(this.w / aspect, this.h);   // 影片高度在螢幕上的長度
    return {
      x: this.w / 2 - (p.x - .5) * aspect * scale,
      y: this.h / 2 + (p.y - .5) * scale,
    };
  }

  /** 回合之間清掉特效 */
  clear() { this.fx.clear(); this.spinV = 0; }

  spin(delta) { this.spinV += delta * 9; }

  #updateAnchor(v, dt) {
    const { w, h } = this;
    const unit = Math.min(w, h);
    let goal = { x: w * v.home.x, y: h * v.home.y, s: unit * v.home.s };
    let seen = false;
    if (v.hands?.length) {
      const hs = v.hands.map((lm) => lm.map((p) => this.toScreen(p, v.aspect)));
      let x = 0, y = 0, r = 0;
      for (const lm of hs) {
        const cx = lm.reduce((a, p) => a + p.x, 0) / 21, cy = lm.reduce((a, p) => a + p.y, 0) / 21;
        r += Math.sqrt(lm.reduce((a, p) => a + (p.x - cx) ** 2 + (p.y - cy) ** 2, 0) / 21) * 3;
        x += cx; y += cy;
      }
      const n = hs.length;
      goal = { x: x / n, y: y / n, s: clamp(r / n, unit * .2, unit * .6) };
      this.screenHands = hs; seen = true; this.unseen = 0;
    } else if (v.spot) {      // 沒有關節座標，但找得到合掌的位置：木棍還是跟著手
      const p = this.toScreen({ x: v.spot.x / v.aspect, y: v.spot.y }, v.aspect), one = this.toScreen({ x: 0, y: 1 }, v.aspect).y - this.toScreen({ x: 0, y: 0 }, v.aspect).y;
      goal = { x: p.x, y: p.y, s: clamp(v.spot.size * one * 1.1, unit * .2, unit * .6) };
      seen = true; this.unseen = (this.unseen ?? 9) + dt;
      if (this.unseen > .25) this.screenHands = null;
    } else {
      this.unseen = (this.unseen ?? 9) + dt;
      if (this.unseen < 1.5 && this.anchorGoal) goal = this.anchorGoal;
      if (this.unseen > .25) this.screenHands = null;
    }
    this.anchorGoal = goal;
    if (!this.anchor) this.anchor = { ...goal };
    const k = 1 - Math.exp(-dt / (seen ? .09 : .35));
    for (const q of ['x', 'y', 's']) this.anchor[q] += (goal[q] - this.anchor[q]) * k;
  }

  /**
   * @param v.mode  demo / waiting / countdown / playing / success / fail
   * @param v.heat  0～1
   * @param v.since 這個階段過了幾秒
   * @param v.home  沒看到手時木棍的位置（畫面比例）
   * @param v.spot  找到的合掌位置（沒有關節座標時用）
   */
  render(dt, v) {
    const { g, w, h, fx } = this;
    this.#adapt(dt);
    dt = Math.min(dt, .05);
    this.#updateAnchor(v, dt);
    if (v.mode === 'demo') this.spinV = Math.sin(performance.now() / 260) * (this.reduced ? 1 : 7);
    else this.spinV *= Math.exp(-dt * 9);
    this.angle += this.spinV * dt * 9;

    const { x, y, s } = this.anchor;
    const boardY = clamp(y + s * 1.12, h * .3, h - Math.max(26, s * .24));
    const topY = Math.min(y - s * .95, boardY - s * 1.1);
    const tip = { x, y: boardY - s * .015 };
    const heat = v.mode === 'success' ? 1 : v.heat;
    const wet = v.mode === 'fail' ? clamp(v.since / 1.2, 0, 1) : 0;
    const burn = v.mode === 'success' ? clamp(v.since / 1.1, 0, 1) : 0;

    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    // 整體光線：升溫偏暖、下雨偏冷
    if (wet) { g.fillStyle = `rgba(14,24,34,${.5 * wet})`; g.fillRect(0, 0, w, h); }
    if (burn) { g.fillStyle = `rgba(24,8,0,${.34 * burn})`; g.fillRect(0, 0, w, h); }
    fx.drawGlow(g, tip.x, tip.y, s * (1.1 + heat + burn * 1.6), (heat * .5 + burn * .4) * (1 - wet));

    // 粒子生成
    const active = v.mode === 'playing' || v.mode === 'demo';
    if (active && heat > .04) fx.emitSmoke(tip.x, tip.y, s, heat, dt);
    if (active && heat > .3) fx.emitSparks(tip.x, tip.y, s, (heat - .3) * 75 * (v.moving ? 1 : .25), dt, .7 + heat * .5);
    if (v.mode === 'success') {
      const len = tip.y - topY;
      fx.emitFire(tip.x, tip.y, s * 1.25, s * .3, 54 * (.4 + burn), dt, 'base');
      fx.emitFire(x, tip.y - len * Math.random() * burn, s, s * .1, 95 * burn, dt, 'stick');   // 火沿著木棍往上燒
      fx.emitSmoke(x, topY, s, .3, dt, true);
      if (v.since < .5) fx.emitSparks(tip.x, tip.y, s, 160, dt, 1.7);
    }
    if (v.mode === 'fail') {
      fx.emitRain(w, h, dt, { x, y: boardY, w: s * .8 });
      if (v.since < 2.2) fx.emitSmoke(tip.x, tip.y, s, .55 * (1 - v.since / 2.2), dt);
    }
    fx.update(dt);

    this.#board(x, boardY, s, heat * (1 - wet), wet);
    this.#stick(x, topY, tip.y, s, heat, burn, wet, v.mode);
    fx.drawSmoke(g);
    fx.drawFire(g);
    if (v.mode === 'fail') fx.drawRain(g);
  }

  /** 畫面跟不上就減少粒子 */
  #adapt(dt) {
    this.slow += ((dt > .028 ? 1 : 0) - this.slow) * .03;
    if (this.slow > .6 && this.fx.quality > .4) { this.fx.quality -= .15; this.slow = .2; }
  }

  #board(x, y, s, heat, wet) {
    const { g } = this;
    const L = s * .82, d = s * .15, t = s * .13;
    const tone = (r, gg, b) => `rgb(${r * (1 - wet * .4)},${gg * (1 - wet * .35)},${b * (1 - wet * .2)})`;
    g.fillStyle = 'rgba(0,0,0,.32)';
    g.beginPath(); g.ellipse(x, y + t + d * .7, L * 1.04, d * .7, 0, 0, TAU); g.fill();
    // 正面
    const f = g.createLinearGradient(0, y + d * .5, 0, y + d * .5 + t);
    f.addColorStop(0, tone(126, 82, 46)); f.addColorStop(1, tone(66, 40, 22));
    g.fillStyle = f;
    g.beginPath();
    g.moveTo(x - L, y + d * .5); g.lineTo(x + L * .98, y + d * .5);
    g.lineTo(x + L * .965, y + d * .5 + t); g.lineTo(x - L * .985, y + d * .5 + t * .93);
    g.closePath(); g.fill();
    // 頂面
    const top = g.createLinearGradient(x - L, 0, x + L, 0);
    top.addColorStop(0, tone(160, 110, 66)); top.addColorStop(.5, tone(196, 143, 90)); top.addColorStop(1, tone(150, 101, 60));
    g.fillStyle = top;
    g.beginPath();
    g.moveTo(x - L * .93, y - d * .5); g.lineTo(x + L * .92, y - d * .5);
    g.lineTo(x + L * .98, y + d * .5); g.lineTo(x - L, y + d * .5);
    g.closePath(); g.fill();
    // 木紋
    g.strokeStyle = 'rgba(80,46,22,.42)'; g.lineWidth = Math.max(1, s * .006);
    for (let i = 0; i < 5; i++) {
      const yy = y - d * .36 + i * d * .18, k = i % 2 ? 1 : -1;
      g.beginPath(); g.moveTo(x - L * .92, yy);
      g.bezierCurveTo(x - L * .4, yy + k * d * .07, x + L * .3, yy - k * d * .09, x + L * .93, yy + d * .02);
      g.stroke();
    }
    g.strokeStyle = 'rgba(255,226,180,.35)';
    g.beginPath(); g.moveTo(x - L, y + d * .5); g.lineTo(x + L * .98, y + d * .5); g.stroke();
    // 焦黑的鑽孔，加上缺口
    const char = .35 + heat * .65;
    const c = g.createRadialGradient(x, y, 0, x, y, s * .2);
    c.addColorStop(0, `rgba(16,9,6,${.95 * char})`); c.addColorStop(.5, `rgba(26,14,8,${.7 * char})`); c.addColorStop(1, 'rgba(30,16,8,0)');
    g.fillStyle = c; g.beginPath(); g.ellipse(x, y, s * .2, d * .46, 0, 0, TAU); g.fill();
    g.fillStyle = `rgba(20,11,7,${.6 + heat * .4})`;
    g.beginPath(); g.moveTo(x - s * .03, y + d * .1); g.lineTo(x + s * .03, y + d * .1);
    g.lineTo(x + s * .055, y + d * .5 + t); g.lineTo(x - s * .055, y + d * .5 + t); g.closePath(); g.fill();
    if (heat > .15) {
      const flick = this.reduced ? .95 : .85 + Math.random() * .15;
      this.fx.drawGlow(g, x, y + d * .15, s * (.1 + heat * .2), (heat - .1) * 1.2 * flick);
      this.fx.drawGlow(g, x, y + d * .5 + t * .6, s * .12 * heat, heat * flick);
    }
  }

  #stick(x, top, bottom, s, heat, burn, wet, mode) {
    const { lg: g, w, h, dpr } = this;
    const R = s * .062;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, w, h);

    const m = 1 - wet * .3;
    const body = g.createLinearGradient(x - R, 0, x + R, 0);
    for (const [o, r, gg, b] of [[0, 74, 44, 24], [.28, 176, 120, 70], [.45, 214, 162, 104], [.7, 146, 94, 52], [1, 56, 32, 18]]) {
      body.addColorStop(o, `rgb(${r * m},${gg * m},${b * m})`);
    }
    const shape = () => {
      g.beginPath();
      g.moveTo(x - R, top + R * .4);
      g.quadraticCurveTo(x - R * .9, top - R * .3, x, top - R * .3);
      g.quadraticCurveTo(x + R * .9, top - R * .3, x + R, top + R * .4);
      g.lineTo(x + R * .94, bottom - R * 1.1);
      g.quadraticCurveTo(x + R * .7, bottom, x, bottom + R * .1);
      g.quadraticCurveTo(x - R * .7, bottom, x - R * .94, bottom - R * 1.1);
      g.closePath();
    };
    g.fillStyle = body; shape(); g.fill();
    g.save(); shape(); g.clip();
    // 會轉的木紋：角度轉到背面就看不到
    const L = bottom - top;
    for (const q of this.grain) {
      const a = q.a + this.angle, z = Math.cos(a);
      if (z < .05) continue;
      const px = x + Math.sin(a) * R, y0 = top + q.from * L;
      g.strokeStyle = q.dark ? `rgba(58,30,12,${.75 * z})` : `rgba(255,226,176,${.55 * z})`;
      g.lineWidth = Math.max(1, R * .2 * z);
      g.beginPath(); g.moveTo(px, y0); g.lineTo(px, y0 + q.len * L); g.stroke();
    }
    // 兩圈樹皮繩，斜紋讓旋轉更明顯
    for (const at of [.1, .8]) {
      const yy = top + L * at, bh = R * 1.7;
      g.fillStyle = '#4a2417'; g.fillRect(x - R, yy, R * 2, bh);
      for (let i = 0; i < 6; i++) {
        const a = this.angle + i * TAU / 6, z = Math.cos(a);
        if (z < 0) continue;
        const px = x + Math.sin(a) * R;
        g.fillStyle = `rgba(226,150,84,${.35 + .65 * z})`;
        g.beginPath(); g.moveTo(px - R * .2 * z, yy); g.lineTo(px + R * .2 * z, yy);
        g.lineTo(px + R * .45 * z, yy + bh); g.lineTo(px + R * .05 * z, yy + bh); g.fill();
      }
    }
    // 底部燒黑、發紅；起火後往上延伸
    const reach = L * (.1 + heat * .16 + burn * .74);
    const c = g.createLinearGradient(0, bottom, 0, bottom - reach);
    c.addColorStop(0, `rgba(18,9,5,${.6 + heat * .4})`); c.addColorStop(.6, `rgba(24,12,6,${.3 + heat * .5})`); c.addColorStop(1, 'rgba(24,12,6,0)');
    g.fillStyle = c; g.fillRect(x - R, bottom - reach, R * 2, reach);
    if (heat > .25 && wet < 1) {
      const e = g.createLinearGradient(0, bottom, 0, bottom - s * .14);
      e.addColorStop(0, `rgba(255,${120 + heat * 80},40,${(heat - .2) * (1 - wet)})`); e.addColorStop(1, 'rgba(255,60,0,0)');
      g.fillStyle = e; g.fillRect(x - R, bottom - s * .14, R * 2, s * .14);
    }
    g.restore();

    // 被手擋住的部分挖掉，看起來才像真的夾在兩手之間
    if (this.screenHands && this.realHands) {
      g.globalCompositeOperation = 'destination-out';
      g.lineCap = g.lineJoin = 'round'; g.strokeStyle = g.fillStyle = '#000';
      for (const lm of this.screenHands) {
        g.lineWidth = s * .085;
        for (const f of FINGERS) {
          g.beginPath(); g.moveTo(lm[f[0]].x, lm[f[0]].y);
          for (let i = 1; i < 4; i++) g.lineTo(lm[f[i]].x, lm[f[i]].y);
          g.stroke();
        }
        g.beginPath();
        PALM.forEach((i, n) => (n ? g.lineTo(lm[i].x, lm[i].y) : g.moveTo(lm[i].x, lm[i].y)));
        g.closePath(); g.fill(); g.stroke();
      }
    }
    this.g.globalAlpha = mode === 'waiting' ? .82 : 1;
    this.g.drawImage(this.layer, 0, 0, w, h);
    this.g.globalAlpha = 1;
  }
}
