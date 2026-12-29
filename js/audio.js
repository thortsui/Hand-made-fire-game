// 音效。全部用 Web Audio 即時合成，不用外部音檔。
// 任何一步失敗都只是沒有聲音，不能影響遊戲。

import { makeRandom } from './sim.js';

export const MUTE_KEY = 'hand-made-fire.muted';
const FADE = .15;           // 停止聲音時的淡出秒數
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 搓動速度 → 搓木聲大小 0～1。spin 是這一格轉了多少（單向約 0.5），dt 是毫秒。 */
export function rubLevel(spin, dt) {
  const perSecond = Math.abs(spin) / Math.max(8, dt) * 1000;
  return clamp((perSecond - .6) / 4.4, 0, 1);
}

/** 音量上限：0.6 以下不變，以上慢慢壓住，最後不會到 1。 */
export function limitCurve(n = 1025) {
  return Float32Array.from({ length: n }, (_, i) => {
    const x = i / (n - 1) * 2 - 1, a = Math.abs(x);
    return a <= .6 ? x : Math.sign(x) * (.6 + .35 * Math.tanh((a - .6) / .35));
  });
}

export class Sound {
  /** 參數只有測試時才需要換掉 */
  constructor({ createContext = () => new AudioContext(), storage = () => localStorage } = {}) {
    this.createContext = createContext;
    this.storage = storage;
    this.ctx = null;
    this.broken = false;
    this.hidden = false;
    this.resting = true;      // 還沒開始玩，或已經關閉鏡頭
    this.voices = new Set();  // 正在響的聲音，結束就移除
    this.#forget();
    try { this.muted = storage().getItem(MUTE_KEY) === '1'; } catch { this.muted = false; }
  }

  /** 真的在出聲（iOS 還有 interrupted 狀態，所以只認 running） */
  get awake() { return this.ctx?.state === 'running'; }

  #forget() { this.count = null; this.rubbing = null; this.fireplace = null; this.rubT = this.strokeAt = -1e9; this.hold = 700; }

  #safe(work) {
    if (this.broken) return;
    try { work(); } catch (e) {
      this.broken = true;
      console.warn('音效停用：', e);
      try { this.ctx?.close()?.catch?.(() => {}); } catch { /* 已經關了 */ }
      this.ctx = null; this.voices.clear(); this.#forget();
    }
  }

  // —— 開關 ——

  /** 一定要在點擊事件裡同步呼叫，iOS 才准出聲。 */
  unlock() {
    this.#safe(() => {
      this.resting = false;
      clearTimeout(this.restTimer);
      if (this.ctx?.state === 'closed') { this.ctx = null; this.voices.clear(); this.#forget(); }
      if (!this.ctx) this.#build();
      this.wake();
    });
  }

  /** 被系統暫停（來電、開鏡頭、切換 App）之後，試著恢復。 */
  wake() {
    if (!this.ctx || this.hidden || this.resting || this.awake) return;
    try { this.ctx.resume()?.catch?.(() => {}); } catch { /* 等下一次點擊再試 */ }
  }

  #sleep() { try { this.ctx?.suspend()?.catch?.(() => {}); } catch { /* 沒關係 */ } }

  /** 切到背景：短音直接切掉，營火和雨聲暫停；回來再繼續。 */
  background(hidden) {
    this.#safe(() => {
      this.hidden = hidden;
      if (!hidden) { this.wake(); return; }
      for (const v of [...this.voices]) if (!v.loop) this.#release(v);
      this.#sleep();
    });
  }

  /** 停掉全部聲音（新的一回合）。沒在播放時直接切掉，免得恢復時冒出殘音。 */
  silence() {
    this.#safe(() => {
      for (const v of [...this.voices]) if (this.awake && !this.hidden) this.#fadeOut(v); else this.#release(v);
      this.#forget();
    });
  }

  /** 關閉鏡頭或出錯：停掉聲音，淡出後讓音效系統休息，省電。 */
  rest() {
    this.silence();
    this.resting = true;
    clearTimeout(this.restTimer);
    if (this.ctx) this.restTimer = setTimeout(() => { if (this.resting) this.#sleep(); }, FADE * 1000 + 150);
  }

  setMuted(muted) {
    this.muted = muted;
    try { this.storage().setItem(MUTE_KEY, muted ? '1' : '0'); } catch { /* 不能存就只在這次有效 */ }
    this.#safe(() => {
      if (!this.ctx) return;
      const g = this.master.gain, t = this.ctx.currentTime;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(muted ? 0 : 1, t + .03);   // 線性才會真的到 0
    });
  }

  // —— 遊戲事件 → 聲音 ——

  /** 每格呼叫一次。event 是 game.update() 的回傳值。 */
  follow(game, now, event) {
    if (event === 'cancel') this.count = null;
    if (event === 'start') { this.count = null; this.go(); this.startRub(); }
    if (event === 'success') { this.stopRub(); this.ignite(); }
    if (event === 'fail') { this.stopRub(); this.rain(game.result.heat); }
    if (game.phase === 'countdown') {
      const n = game.countdownNumber(now);
      if (n !== this.count) { this.count = n; this.tick(n); }
    }
  }

  /** 倒數 3、2、1：敲木頭的短音，一聲比一聲高 */
  tick(n) { this.#knock([[{ 3: 392, 2: 440, 1: 494 }[n] ?? 440, .3]], .16); }

  /** 開始：高八度的雙音，比較長，和倒數明顯不同 */
  go() { this.#knock([[784, .2], [1175, .13]], .55); }

  #knock(tones, length) {
    this.#shot((v, t) => {
      for (const [freq, level] of tones) {
        const o = this.#osc(v, freq, t, t + length + .05);
        o.connect(this.#env(v, [[t, 0], [t + .004, level], [t + length, 0]]));
        const body = this.#osc(v, freq * 2.76, t, t + .06);      // 木頭的非整數泛音
        body.connect(this.#env(v, [[t, 0], [t + .002, level * .4], [t + .045, 0]]));
      }
    });
  }

  startRub() {
    this.#safe(() => {
      if (!this.ctx || this.rubbing) return;
      const v = this.#voice(true), t = this.ctx.currentTime;
      const src = this.#loop(v, this.buffers.scrape, t);
      const tone = this.#filter(v, 'bandpass', 800, .7), gain = this.#gain(v, 0);
      src.connect(tone).connect(gain).connect(v.out);
      this.rubbing = { v, src, tone, gain };
    });
  }

  stopRub() { this.#safe(() => { if (this.rubbing) this.#fadeOut(this.rubbing.v, .06); this.rubbing = null; }); }

  /** 每處理一格影像呼叫一次：聲音大小跟速度，音色跟方向和溫度。 */
  rub({ added, spin }, t, heat) {
    this.#safe(() => {
      const dt = clamp(t - this.rubT, 8, 200);
      this.rubT = t;
      if (added) { this.hold = clamp((t - this.strokeAt) * 1.7, 260, 700); this.strokeAt = t; }
      if (!this.rubbing || !this.awake) return;
      // 一陣子沒有採計到搓動，就算有小幅晃動也不出聲
      const level = t - this.strokeAt > this.hold ? 0 : rubLevel(spin, dt);
      const { src, tone, gain } = this.rubbing, now = this.ctx.currentTime;
      const to = (p, value, tau) => { p.cancelScheduledValues(now); p.setTargetAtTime(value, now, tau); };
      to(gain.gain, level * .85, .022);
      gain.gain.setTargetAtTime(0, now + .18, .04);   // 影像停住時自己收掉
      if (level) {
        to(tone.frequency, (spin > 0 ? 980 : 700) * (1 + .9 * heat), .02);
        to(src.playbackRate, .8 + .35 * level + .25 * heat, .03);
      }
      if (Math.random() < (heat - .4) * level * dt * .02) this.crackle(.12 + .3 * heat * Math.random());
    });
  }

  /** 木頭快起火時的一聲劈啪 */
  crackle(level) {
    this.#shot((v, t) => {
      const pops = this.buffers.pops;
      const s = this.#play(v, pops[Math.floor(Math.random() * pops.length)], t);
      s.playbackRate.value = .8 + Math.random() * .7;
      s.connect(this.#gain(v, level)).connect(v.out);
    });
  }

  /** 起火：轟一聲，接著是持續的營火 */
  ignite() {
    this.#shot((v, t) => {
      const air = this.#play(v, this.buffers.noise, t, 1.5);
      const sweep = this.#filter(v, 'lowpass', 160, .8);
      sweep.frequency.setValueAtTime(160, t);
      sweep.frequency.exponentialRampToValueAtTime(1900, t + .2);
      sweep.frequency.exponentialRampToValueAtTime(240, t + 1.4);
      air.connect(sweep).connect(this.#env(v, [[t, 0], [t + .14, .9], [t + .45, .45], [t + 1.45, 0]]));
      const thump = this.#osc(v, 110, t, t + .7);
      thump.frequency.setValueAtTime(110, t);
      thump.frequency.exponentialRampToValueAtTime(48, t + .4);
      thump.connect(this.#env(v, [[t, 0], [t + .03, .4], [t + .65, 0]]));
    });
    this.#safe(() => {
      if (!this.ctx) return;
      const v = this.#voice(true), t = this.ctx.currentTime;
      const level = this.#env(v, [[t, 0], [t + .7, 1], [t + 5, .7]]);
      // 火焰的低沉呼呼聲，用兩個不成比例的慢速起伏避免規律感
      const flame = this.#gain(v, 1.05);
      this.#loop(v, this.buffers.noise, t).connect(this.#filter(v, 'lowpass', 260, .5)).connect(flame).connect(level);
      for (const [freq, depth] of [[.83, .21], [2.9, .15]]) this.#osc(v, freq, t).connect(this.#gain(v, depth)).connect(flame.gain);
      this.#loop(v, this.buffers.fire, t).connect(this.#gain(v, .5)).connect(level);
    });
  }

  /** 失敗：火被澆熄的嘶聲，接著是持續的雨聲。木頭越熱，嘶聲越大。 */
  rain(heat = 0) {
    this.#shot((v, t) => {
      const steam = this.#filter(v, 'highpass', 2600, .5);
      steam.frequency.setValueAtTime(2600, t);
      steam.frequency.linearRampToValueAtTime(5200, t + 1.5);
      const level = .16 + .16 * clamp(heat, 0, 1);
      this.#play(v, this.buffers.noise, t, 1.7).connect(steam)
        .connect(this.#env(v, [[t, 0], [t + .05, level], [t + .5, level * .5], [t + 1.65, 0]]));
    });
    this.#safe(() => {
      if (!this.ctx) return;
      const v = this.#voice(true), t = this.ctx.currentTime;
      const level = this.#env(v, [[t, 0], [t + .9, 1], [t + 6, .6]]);
      this.#loop(v, this.buffers.noise, t).connect(this.#filter(v, 'highpass', 700, .4))
        .connect(this.#filter(v, 'lowpass', 5200, .4)).connect(this.#gain(v, .2)).connect(level);
      this.#loop(v, this.buffers.drops, t).connect(this.#gain(v, .5)).connect(level);
    });
  }

  // —— 多人模式 ——

  /** 樹幹上的火：level 0～1，跟著場上的火變大變小。沒叫過就不會有聲音 */
  blaze(level) {
    this.#safe(() => {
      if (!this.ctx || this.hidden) return;
      if (!this.fireplace) {
        if (level < .02) return;
        const v = this.#voice(true), t = this.ctx.currentTime, gain = this.#gain(v, 0);
        this.#loop(v, this.buffers.noise, t).connect(this.#filter(v, 'lowpass', 300, .5)).connect(this.#gain(v, .7)).connect(gain);
        this.#loop(v, this.buffers.fire, t).connect(this.#gain(v, .45)).connect(gain); gain.connect(v.out);
        this.fireplace = gain.gain;
      }
      this.fireplace.setTargetAtTime(clamp(level, 0, 1) * .8, this.ctx.currentTime, .25);
    });
  }

  /** 被擠開：木頭相撞的悶響 */
  bump() { this.#knock([[165, .32]], .12); }

  /** 有人獲勝：三個往上的木琴音 */
  win() { [523, 659, 880].forEach((f, i) => setTimeout(() => this.#knock([[f, .24], [f * 2, .06]], .5), i * 130)); }

  // —— 節點 ——

  /** 只響一次的聲音。沒在播放時略過，不然恢復時會一次全部響起來。 */
  #shot(make) {
    this.#safe(() => { if (this.awake && !this.hidden) make(this.#voice(false), this.ctx.currentTime); });
  }

  #voice(loop) {
    const v = { loop, nodes: [], sources: new Set() };
    v.out = this.#gain(v, 1);
    v.out.connect(this.bus);
    this.voices.add(v);
    return v;
  }
  #keep(v, node) { v.nodes.push(node); return node; }
  #gain(v, value) { const g = this.#keep(v, this.ctx.createGain()); g.gain.value = value; return g; }
  #filter(v, type, freq, q) {
    const f = this.#keep(v, this.ctx.createBiquadFilter());
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    return f;
  }
  /** 音量曲線：[[時間, 音量], …]，直接接到這個聲音的輸出 */
  #env(v, points) {
    const g = this.#gain(v, 0);
    points.forEach(([t, level], i) => (i ? g.gain.linearRampToValueAtTime(level, t) : g.gain.setValueAtTime(level, t)));
    g.connect(v.out);
    return g;
  }
  #begin(v, src, t, end) {
    this.#keep(v, src); v.sources.add(src);
    src.onended = () => { v.sources.delete(src); if (!v.sources.size) this.#release(v); };
    src.start(t);
    if (end != null) src.stop(end);
    return src;
  }
  #osc(v, freq, t, end) { const o = this.ctx.createOscillator(); o.frequency.value = freq; return this.#begin(v, o, t, end); }
  #play(v, buffer, t, length) {
    const s = this.ctx.createBufferSource(); s.buffer = buffer;
    return this.#begin(v, s, t, length && t + length);
  }
  #loop(v, buffer, t) { const s = this.ctx.createBufferSource(); s.buffer = buffer; s.loop = true; return this.#begin(v, s, t); }

  #fadeOut(v, fade = FADE) {
    if (v.ending) return;
    v.ending = true;
    const t = this.ctx.currentTime;
    v.out.gain.setValueAtTime(1, t);
    v.out.gain.linearRampToValueAtTime(0, t + fade);
    for (const s of v.sources) s.stop(t + fade + .02);
  }
  #release(v) {
    if (!this.voices.delete(v)) return;
    for (const s of v.sources) { s.onended = null; try { s.stop(); } catch { /* 已經停了 */ } }
    v.sources.clear();
    for (const n of v.nodes) n.disconnect();
  }

  #build() {
    const ctx = this.ctx = this.createContext();
    // 聲音 → 音量上限 → 靜音開關 → 喇叭
    this.bus = ctx.createWaveShaper(); this.bus.curve = limitCurve();
    this.master = ctx.createGain(); this.master.gain.value = this.muted ? 0 : 1;
    this.bus.connect(this.master).connect(ctx.destination);
    this.buffers = lazyBuffers(ctx);
    ctx.onstatechange = () => {
      if (ctx !== this.ctx) return;
      if (this.hidden && this.awake) this.#sleep(); else this.wake();
    };
  }
}

/**
 * 預先算好的素材。會循環的都頭尾相接，聽不到接縫。
 * 點擊之後才一個一個分開算，不讓畫面卡住；還沒算好就要用的話，用到時立刻算。
 */
function lazyBuffers(ctx) {
  const rate = 24000;      // 噪音類素材用不到更高的取樣率，計算量減半
  const random = makeRandom(20261228), noise = () => random() * 2 - 1;
  const make = (seconds, fill) => {
    const b = ctx.createBuffer(1, Math.round(seconds * rate), rate);
    fill(b.getChannelData(0));
    return b;
  };
  /** 在 at 加一個很短的「啪」；超過結尾就繞回開頭 */
  const pop = (d, at, level, freq, decay, rough) => {
    const n = Math.min(d.length, Math.round(decay * 6 * rate));
    for (let i = 0; i < n; i++) {
      const s = i / rate, wave = (1 - rough) * Math.sin(2 * Math.PI * freq * s) + rough * noise();
      d[(at + i) % d.length] += level * Math.exp(-s / decay) * Math.min(1, i / 12) * wave;
    }
  };
  const scatter = (d, perSecond, add) => {
    for (let k = d.length / rate * perSecond; k > 0; k--) add(Math.floor(random() * d.length));
  };
  const recipes = {
    noise: () => make(2.3, (d) => { for (let i = 0; i < d.length; i++) d[i] = noise(); }),
    // 木纖維的粗糙感：底噪加上很密的小顆粒
    scrape: () => make(1.7, (d) => {
      for (let i = 0; i < d.length; i++) d[i] = noise() * .4;
      scatter(d, 260, (at) => pop(d, at, .25 + .5 * random(), 500 + 1500 * random(), .0016, .6));
    }),
    fire: () => make(7.1, (d) => {
      scatter(d, 13, (at) => pop(d, at, .1 + .8 * random() ** 4, 700 + 2600 * random(), .002 + .007 * random(), .65));
    }),
    drops: () => make(5.3, (d) => {
      scatter(d, 45, (at) => pop(d, at, .05 + .3 * random() ** 3, 900 + 2400 * random(), .004 + .008 * random(), .25));
    }),
    pops: () => [1100, 1700, 2400, 3100].map((freq) => make(.05, (d) => pop(d, 0, .9, freq, .006, .6))),
  };
  const done = {}, buffers = {};
  for (const name of Object.keys(recipes)) Object.defineProperty(buffers, name, { get: () => (done[name] ??= recipes[name]()) });
  const names = Object.keys(recipes);
  const next = () => {
    const name = names.shift();
    if (!name) return;
    try { void buffers[name]; } catch { return; }     // 真的要用時會再試，由那邊處理錯誤
    setTimeout(next, 30);
  };
  setTimeout(next, 30);
  return buffers;
}
