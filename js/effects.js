// 粒子特效：煙、火花、火焰、餘燼、雨、水花。數量有上限，貼圖預先畫好。

const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);

function sprite(size, stops) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d'), h = size / 2;
  const r = g.createRadialGradient(h, h, 0, h, h, h);
  for (const [o, color] of stops) r.addColorStop(o, color);
  g.fillStyle = r; g.fillRect(0, 0, size, size);
  return c;
}

/** 煙用幾團疊起來，邊緣才不會是完美的圓 */
function smokeSprite(rgb) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  for (let i = 0; i < 16; i++) {
    const a = rand(0, TAU), d = rand(0, 28), r = rand(16, 34);
    const x = 64 + Math.cos(a) * d, y = 64 + Math.sin(a) * d;
    const q = g.createRadialGradient(x, y, 0, x, y, r);
    q.addColorStop(0, `rgba(${rgb},.17)`); q.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = q; g.fillRect(0, 0, 128, 128);
  }
  return c;
}

/** 火舌：上尖下圓的水滴形。用多層半透明疊出柔邊，不靠 canvas filter（Safari 不支援） */
function flameSprite(inner, mid, outer) {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 112;
  const g = c.getContext('2d');
  const shape = (w, top) => {
    g.beginPath();
    g.moveTo(32, top);
    g.bezierCurveTo(34 + w * .3, top + 30, 32 + w, 58, 32 + w * .85, 80);
    g.bezierCurveTo(32 + w * .6, 104, 32 - w * .6, 104, 32 - w * .85, 80);
    g.bezierCurveTo(32 - w, 58, 30 - w * .2, top + 34, 32, top);
    g.fill();
  };
  for (const [w, top, color] of [[26, 4, outer], [18, 28, mid], [11, 50, inner]]) {
    g.fillStyle = color;
    for (let i = 0; i < 8; i++) shape(w * (1 - i * .07), top + i * 2.4);
  }
  return c;
}

export class Effects {
  constructor({ reduced, small }) {
    this.reduced = reduced;
    this.max = reduced ? 60 : small ? 150 : 260;
    this.quality = 1;
    this.list = [];
    this.acc = {};
    this.smoke = [0, 1, 2].map(() => smokeSprite('214,206,196'));
    this.dark = [0, 1].map(() => smokeSprite('88,80,74'));
    this.flames = [
      flameSprite('rgba(255,240,190,.16)', 'rgba(255,170,40,.14)', 'rgba(226,70,12,.1)'),
      flameSprite('rgba(255,220,130,.15)', 'rgba(255,130,20,.13)', 'rgba(200,44,8,.1)'),
    ];
    this.glow = sprite(128, [[0, 'rgba(255,190,90,.9)'], [.25, 'rgba(255,120,30,.45)'], [1, 'rgba(255,70,0,0)']]);
    this.spark = sprite(32, [[0, 'rgba(255,250,220,1)'], [.3, 'rgba(255,180,70,.9)'], [1, 'rgba(255,90,0,0)']]);
    this.rain = 0;
  }

  clear() { this.list.length = 0; this.acc = {}; this.rain = 0; }

  /** 依每秒數量累加，回傳這一格要生幾顆 */
  #due(key, perSec, dt) {
    this.acc[key] = (this.acc[key] ?? 0) + perSec * this.quality * (this.reduced ? .35 : 1) * dt;
    const n = Math.floor(this.acc[key]);
    this.acc[key] -= n;
    return n;
  }
  #add(p) { if (this.list.length < this.max * this.quality) this.list.push(p); }

  emitSmoke(x, y, s, level, dt, dark = false) {
    for (let i = this.#due(dark ? 'dark' : 'smoke', 3 + level * 26, dt); i > 0; i--) {
      this.#add({
        k: 'smoke', img: (dark ? this.dark : this.smoke)[Math.floor(Math.random() * (dark ? 2 : 3))],
        x: x + rand(-.06, .06) * s, y: y + rand(-.03, .03) * s,
        vx: rand(-.12, .12) * s, vy: -rand(.5, .95) * s * (.7 + level * .5),
        r: rand(.09, .16) * s, grow: rand(.28, .5) * s, a: .3 + level * .6,
        rot: rand(0, TAU), vr: rand(-.8, .8), t: 0, life: rand(1.2, 2.3),
      });
    }
  }

  emitSparks(x, y, s, perSec, dt, power = 1) {
    for (let i = this.#due('spark', perSec, dt); i > 0; i--) {
      const a = rand(-Math.PI * .95, -Math.PI * .05), v = rand(.8, 2.2) * s * power;
      this.#add({
        k: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
        g: 3.2 * s, r: rand(.012, .026) * s, t: 0, life: rand(.3, .8),
      });
    }
  }

  emitFire(x, y, s, width, perSec, dt, key = 'fire') {
    for (let i = this.#due(key, perSec, dt); i > 0; i--) {
      const off = rand(-1, 1);
      this.#add({
        k: 'flame', img: this.flames[Math.random() < .6 ? 0 : 1],
        x: x + off * width, y, vx: -off * width * .5 + rand(-.1, .1) * s, vy: -rand(.7, 1.5) * s,
        r: rand(.2, .38) * s * (1.15 - Math.abs(off) * .5), rot: rand(-.18, .18), vr: rand(-.5, .5),
        t: 0, life: rand(.4, .8),
      });
    }
    for (let i = this.#due(key + 'ember', perSec * .22, dt); i > 0; i--) {
      this.#add({
        k: 'spark', x: x + rand(-width, width), y: y - rand(0, .5) * s, vx: rand(-.4, .4) * s, vy: -rand(.9, 2) * s,
        g: -.3 * s, r: rand(.012, .024) * s, t: 0, life: rand(.7, 1.6),
      });
    }
  }

  emitRain(w, h, dt, ground) {
    this.rain = Math.min(1, this.rain + dt / .8);
    const unit = Math.min(w, h);
    for (let i = this.#due('rain', 210 * this.rain, dt); i > 0; i--) {
      const z = rand(.55, 1);
      this.#add({
        k: 'rain', x: rand(-.05, 1.2) * w, y: -20, vx: -.16 * h * z, vy: 1.75 * h * z,
        len: .055 * h * z, w: Math.max(1, unit * .0028 * z), a: .25 + .4 * z, end: h * rand(.8, 1.02), t: 0, life: 2,
      });
    }
    for (let i = this.#due('drip', 26 * this.rain, dt); i > 0; i--) {
      this.#add({ k: 'splash', x: ground.x + rand(-1, 1) * ground.w, y: ground.y, r: rand(.008, .02) * unit, t: 0, life: .28 });
    }
  }

  update(dt) {
    let n = 0;
    for (const p of this.list) {
      p.t += dt;
      if (p.t >= p.life || (p.k === 'rain' && p.y > p.end)) continue;
      if (p.g) p.vy += p.g * dt;
      p.x += (p.vx ?? 0) * dt; p.y += (p.vy ?? 0) * dt;
      if (p.vr) p.rot += p.vr * dt;
      if (p.grow) p.r += p.grow * dt;
      this.list[n++] = p;
    }
    this.list.length = n;
  }

  drawSmoke(g) {
    for (const p of this.list) {
      if (p.k !== 'smoke') continue;
      const q = p.t / p.life;
      g.globalAlpha = p.a * Math.min(1, q * 6) * (1 - q);
      this.#place(g, p.x, p.y, p.rot);
      g.drawImage(p.img, -p.r, -p.r, p.r * 2, p.r * 2);
    }
    this.#end(g);
  }

  drawFire(g) {
    g.globalCompositeOperation = 'lighter';
    for (const p of this.list) {
      const q = p.t / p.life;
      if (p.k === 'flame') {
        const r = p.r * (1 - q * .65);
        g.globalAlpha = Math.min(1, q * 8) * (1 - q) * .85;
        this.#place(g, p.x, p.y, p.rot);
        g.drawImage(p.img, -r * .6, -r * 1.5, r * 1.2, r * 2.1);
      } else if (p.k === 'spark') {
        // 沿速度方向拉長，看起來像飛出去的火星
        const stretch = Math.min(5, 1 + Math.hypot(p.vx, p.vy) * .006 / p.r);
        g.globalAlpha = 1 - q * q;
        this.#place(g, p.x, p.y, Math.atan2(p.vy, p.vx));
        g.drawImage(this.spark, -p.r * stretch * 1.6, -p.r * 1.6, p.r * stretch * 3.2, p.r * 3.2);
      }
    }
    this.#end(g);
  }

  drawGlow(g, x, y, r, a) {
    if (a <= 0) return;
    g.globalCompositeOperation = 'lighter'; g.globalAlpha = Math.min(1, a);
    g.drawImage(this.glow, x - r, y - r, r * 2, r * 2);
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  }

  drawRain(g) {
    g.lineCap = 'round';
    for (const p of this.list) {
      if (p.k === 'rain') {
        const k = p.len / Math.hypot(p.vx, p.vy);
        g.strokeStyle = `rgba(196,218,232,${p.a})`; g.lineWidth = p.w;
        g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x - p.vx * k, p.y - p.vy * k); g.stroke();
      } else if (p.k === 'splash') {
        const q = p.t / p.life;
        g.strokeStyle = `rgba(210,230,242,${.8 * (1 - q)})`; g.lineWidth = 1.5;
        g.beginPath(); g.ellipse(p.x, p.y, p.r * (1 + q * 2), p.r * (.4 + q), 0, 0, TAU); g.stroke();
      }
    }
  }

  /** 直接設定矩陣，比 save/restore 快 */
  #place(g, x, y, rot) {
    const d = this.dpr, c = Math.cos(rot) * d, s = Math.sin(rot) * d;
    g.setTransform(c, s, -s, c, x * d, y * d);
  }
  #end(g) {
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  }
}
