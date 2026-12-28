// 音效量測（真瀏覽器）：離線算出每種聲音的音量、確認沒有殘留，並比較有無音效時的每格時間。
//   TOOLS=<有 node_modules 的資料夾> node tests/audio.mjs
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { TOOLS } = process.env;
if (!TOOLS) { console.error('請設定 TOOLS'); process.exit(2); }
const pw = createRequire(join(resolve(TOOLS), 'x.js'))('playwright');
const PORT = 8138, base = `http://localhost:${PORT}/`;
const server = spawn(process.execPath, [fileURLToPath(new URL('../tools/serve.mjs', import.meta.url)), String(PORT)]);
await new Promise((r) => server.stdout.once('data', r));
let bad = 0, browser;
const ok = (name, pass, more = '') => { if (!pass) bad++; console.log(`${pass ? '✔' : '✖'} ${name}${more ? `（${more}）` : ''}`); };
async function open(query = '', init, arg) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage(), errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/^INFO:/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  if (init) await page.addInitScript(init, arg);
  await page.goto(base + query);
  return { page, errors };
}

/** 在頁面裡用 OfflineAudioContext 跑一段劇本，回傳音量 */
async function measure() {
  const { Sound } = await import('/js/audio.js'), RATE = 44100;
  async function render({ seconds, quiet, cues, muted = false, raw = false }) {
    const ctx = new OfflineAudioContext(1, seconds * RATE, RATE);
    const s = new Sound({ createContext: () => ctx, storage: () => ({ getItem: () => (muted ? '1' : '0'), setItem() {} }) });
    Object.defineProperty(s, 'awake', { value: true });
    s.unlock();
    if (raw) s.bus.curve = null;                 // 不經過音量上限，看原本多大聲
    const at = new Map();                        // 同一個時間點只能暫停一次
    for (const [t, cue] of cues) { const k = Math.ceil(t * RATE / 128); at.set(k, [...at.get(k) ?? [], cue]); }
    for (const [k, list] of at) ctx.suspend(k * 128 / RATE).then(() => { list.forEach((c) => c(s)); ctx.resume(); });
    const d = (await ctx.startRendering()).getChannelData(0);
    await new Promise((r) => setTimeout(r, 30));  // 等 onended
    const part = (a, b) => { let p = 0, q = 0; const i0 = Math.round(a * RATE), i1 = Math.min(d.length, Math.round(b * RATE)); for (let i = i0; i < i1; i++) { p = Math.max(p, Math.abs(d[i])); q += d[i] ** 2; } return { peak: p, rms: Math.sqrt(q / (i1 - i0)) }; };
    let jump = 0; for (let i = 1; i < d.length; i++) jump = Math.max(jump, Math.abs(d[i] - d[i - 1]));
    let freq = 0; for (let i = 1; i < .1 * RATE; i++) if (d[i - 1] <= 0 && d[i] > 0) freq += 10;
    return { ...part(0, quiet), tail: part(quiet, seconds).peak, left: s.voices.size, finite: d.every(Number.isFinite), jump, freq, part };
  }
  /** 正弦搓動，每秒 hz 個來回，到 until 停手 */
  const rubs = (hz, until, end, heat) => {
    const list = [[0, (s) => s.startRub()]]; let last = 0, half = 0;
    for (let t = .034; t < end; t += 1 / 30) {
      const x = t < until ? .25 * Math.sin(2 * Math.PI * hz * t - Math.PI / 2) : last;
      const n = t < until ? Math.floor(t * hz * 2) : half, spin = x - last, added = n - half; last = x; half = n;
      list.push([t, (s) => s.rub({ added, spin }, t * 1000, heat)]);
    }
    return list;
  };
  const end = (t) => [t, (s) => s.silence()];
  const cases = {
    '倒數 3': { seconds: 1, quiet: .3, cues: [[0, (s) => s.tick(3)]] },
    '倒數 2': { seconds: 1, quiet: .3, cues: [[0, (s) => s.tick(2)]] },
    '倒數 1': { seconds: 1, quiet: .3, cues: [[0, (s) => s.tick(1)]] },
    '開始': { seconds: 1.2, quiet: .7, cues: [[0, (s) => s.go()]] },
    '搓木（3.6 Hz、低溫）': { seconds: 4, quiet: 3.5, cues: [...rubs(3.6, 3, 3.9, .1), [3.9, (s) => s.stopRub()]] },
    '搓木（3.6 Hz、高溫）': { seconds: 4, quiet: 3.5, cues: [...rubs(3.6, 3, 3.9, .95), [3.9, (s) => s.stopRub()]] },
    '搓木（1.4 Hz）': { seconds: 4, quiet: 3.7, cues: [...rubs(1.4, 3, 3.9, .1), [3.9, (s) => s.stopRub()]] },
    '起火＋營火': { seconds: 9, quiet: 8.3, cues: [[0, (s) => s.ignite()], end(8)] },
    '下雨＋嘶聲': { seconds: 9, quiet: 8.3, cues: [[0, (s) => s.rain(.9)], end(8)] },
    '全部同時（最壞情況）': { seconds: 6, quiet: 5.4, cues: [...rubs(4, 5, 5, 1), [1, (s) => { s.go(); s.ignite(); s.rain(1); for (let i = 0; i < 6; i++) s.crackle(.42); }], end(5)] },
  };
  const out = {};
  for (const [name, c] of Object.entries(cases)) {
    const [a, m, r] = await Promise.all([render(c), render({ ...c, muted: true }), render({ ...c, raw: true })]);
    out[name] = { peak: a.peak, rms: a.rms, tail: a.tail, left: a.left, finite: a.finite, freq: a.freq, raw: r.peak, muted: Math.max(m.peak, m.tail) };
    if (name.startsWith('起火') || name.startsWith('下雨')) out[name].steady = a.part(5, 7.9).rms;
  }
  // 播放中按靜音、再取消
  const t = await render({ seconds: 4, quiet: 4, cues: [[0, (s) => s.ignite()], [2, (s) => s.setMuted(true)], [3, (s) => s.setMuted(false)]] });
  out.toggle = { before: t.part(1, 2).peak, muted: t.part(2.04, 3).peak, after: t.part(3.1, 4).peak };
  return out;
}

/** 記錄主迴圈每格花的時間 */
const timeFrames = (off) => {
  if (off) window.AudioContext = undefined;
  const real = window.requestAnimationFrame.bind(window), cost = window.__cost = [];
  window.requestAnimationFrame = (f) => real((t) => { const a = performance.now(); f(t); cost.push(performance.now() - a); });
  navigator.mediaDevices && (navigator.mediaDevices.getUserMedia = async () => {
    const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); let i = 0;
    setInterval(() => { g.fillStyle = `hsl(${i++ % 360} 30% 40%)`; g.fillRect(0, 0, 1280, 720); }, 33);
    return c.captureStream(30);
  });
};
const stats = (list) => { const s = [...list].sort((a, b) => a - b); return { n: s.length, median: +s[s.length >> 1].toFixed(2), p95: +s[Math.floor(s.length * .95)].toFixed(2) }; };

try {
  browser = await pw.chromium.launch({ channel: 'chromium', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
  {
    const { page, errors } = await open();
    const r = await page.evaluate(measure), f = (v) => v.toFixed(3);
    for (const [name, v] of Object.entries(r)) {
      if (name === 'toggle') continue;
      ok(name, v.finite && v.rms > .01 && v.peak > .05 && v.peak < 1 && v.muted === 0 && v.tail < 1e-3 && v.left === 0,
        `峰值 ${f(v.peak)}，未限制前 ${f(v.raw)}，RMS ${f(v.rms)}${v.steady ? `，5 秒後 RMS ${f(v.steady)}` : ''}，靜音 ${v.muted}，結束後 ${v.tail.toExponential(1)}，殘留 ${v.left}`);
    }
    const hz = ['倒數 3', '倒數 2', '倒數 1', '開始'].map((k) => r[k].freq);
    ok('倒數一聲比一聲高，「開始」明顯更高', hz[0] < hz[1] && hz[1] < hz[2] && hz[3] > hz[2] * 1.4, `${hz.join(' → ')} Hz`);
    ok('播放中切換靜音', r.toggle.before > .05 && r.toggle.muted === 0 && r.toggle.after > .05, JSON.stringify(r.toggle));
    ok('量測頁主控台無錯誤', !errors.length, errors.join(' | '));
    await page.context().close();
  }
  // 音效壞掉時，遊戲照常完成
  await Promise.all(Object.entries({
    '沒有 Web Audio': () => { window.AudioContext = undefined; },
    '建立時丟出錯誤': () => { window.AudioContext = class { constructor() { throw new Error('測試'); } }; },
    '一直是 suspended': () => { AudioContext.prototype.resume = () => Promise.reject(new Error('測試')); Object.defineProperty(BaseAudioContext.prototype, 'state', { get: () => 'suspended' }); },
    'localStorage 不能用': () => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('測試', 'SecurityError'); } }),
  }).map(async ([name, init]) => {
    const { page, errors } = await open('?debug&sim=good', init);
    await page.click('#open'); await page.click('#mute');
    const pressed = await page.getAttribute('#mute', 'aria-pressed');
    await page.waitForFunction(() => window.__fire.game.phase === 'success', null, { timeout: 30000 });
    await page.waitForSelector('#result:not([hidden])');
    ok(`${name}：仍可玩完一局、按鈕可切換`, pressed === 'true' && !errors.length, errors.join(' | '));
    await page.context().close();
  }));
  {
    // 有無音效的每格時間：依序開，不同時跑；順序 有、無、無、有，抵銷暖機差異
    const frames = { on: [], off: [] }, build = [];
    for (const k of ['on', 'off', 'off', 'on']) {
      const { page } = await open('?debug&sim=good', timeFrames, k === 'off');
      build.push(`${k === 'on' ? '有' : '無'} ${(await page.evaluate(() => { const a = performance.now(); document.getElementById('open').click(); return performance.now() - a; })).toFixed(0)}`);
      await page.waitForFunction(() => window.__fire.game.phase === 'playing', null, { timeout: 20000 });
      await page.evaluate(() => { window.__cost.length = 0; });
      await page.waitForFunction(() => window.__fire.game.phase === 'success', null, { timeout: 20000 });
      frames[k].push(...await page.evaluate(() => window.__cost));
      await page.context().close();
    }
    const on = stats(frames.on), off = stats(frames.off);
    ok('主迴圈每格時間（毫秒）沒有明顯變慢', on.median - off.median < 1 && on.p95 - off.p95 < 2, `有音效 ${JSON.stringify(on)}，沒有 ${JSON.stringify(off)}`);
    ok('點擊當下沒有卡住', Math.max(...build.map((b) => +b.slice(2))) < 400, build.join('、'));
    const { page, errors } = await open('?debug', timeFrames, false);
    await page.click('#open');
    await page.waitForFunction(() => document.body.dataset.panel === 'game', null, { timeout: 60000 });
    const d = await page.evaluate(async () => {
      const { sound: s, detector } = window.__fire, v = document.getElementById('cam'), on = [], off = [];
      for (let round = 0; round < 6; round++) {
        const loud = round % 2 === 1, list = loud ? on : off;
        if (loud) { s.startRub(); s.ignite(); } else s.silence();
        await new Promise((r) => setTimeout(r, 250));
        for (let i = 0; i < 40; i++) {
          const a = performance.now(); detector.detect(v, a);
          if (loud) s.rub({ added: i % 4 === 0 ? 1 : 0, spin: .12 }, a, 1);
          list.push(performance.now() - a); await new Promise((r) => setTimeout(r, 12));
        }
      }
      s.silence(); return { on, off, state: s.ctx.state, delegate: detector.delegate };
    });
    const a = stats(d.on), b = stats(d.off);
    ok('真模型偵測時間（毫秒）沒有明顯變慢', a.median - b.median < 2 && d.state === 'running' && !errors.length, `${d.delegate}，有音效 ${JSON.stringify(a)}，沒有 ${JSON.stringify(b)}`);
    await page.click('#close'); await page.waitForTimeout(500);
    ok('關閉鏡頭後音效系統休息、沒有殘留', await page.evaluate(() => { const s = window.__fire.sound; return s.ctx.state === 'suspended' && s.voices.size === 0; }));
  }
} catch (e) { bad++; console.error('✖ 測試中斷', e.message); } finally { await browser?.close(); server.kill(); }
console.log(bad ? `有 ${bad} 項失敗` : '全部通過'); process.exit(bad ? 1 : 0);
