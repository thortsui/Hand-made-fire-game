// 真瀏覽器介面測試（模擬手部＋假鏡頭）。playwright 裝在專案外：
//   TOOLS=<有 node_modules 的資料夾> OUT=<截圖資料夾> node tests/ui.mjs
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { TOOLS, OUT } = process.env;
if (!TOOLS || !OUT) { console.error('請設定 TOOLS、OUT'); process.exit(2); }
const { chromium } = createRequire(join(resolve(TOOLS), 'x.js'))('playwright');
mkdirSync(OUT, { recursive: true });
const PORT = 8137, base = `http://localhost:${PORT}/`;
const server = spawn(process.execPath, [fileURLToPath(new URL('../tools/serve.mjs', import.meta.url)), String(PORT)]);
await new Promise((r) => server.stdout.once('data', r));
let browser;
const launch = () => chromium.launch({ channel: 'chromium', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
browser = await launch();

let bad = 0;
const ok = (name, pass, more = '') => { if (!pass) bad++; console.log(`${pass ? '✔' : '✖'} ${name}${more ? `（${more}）` : ''}`); };
const VIEWS = { desktop: { viewport: { width: 1280, height: 720 } }, portrait: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }, landscape: { viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } };

async function open(view, query, init) {
  const ctx = await browser.newContext({ ...VIEWS[view], locale: 'zh-TW' });
  const page = await ctx.newPage(), errors = [], outside = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/^INFO:/.test(m.text())) errors.push(m.text()); });   // TFLite 會用 console.error 印 INFO
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => { if (!/^(http:\/\/localhost|blob:|data:)/.test(r.url())) outside.push(r.url()); });
  if (init) await init(page);
  await page.goto(base + query);
  return { ctx, page, errors, outside };
}
const phase = (page, p, ms = 20000) => page.waitForFunction((q) => window.__fire.game.phase === q, p, { timeout: ms, polling: 50 });
const overflow = (page) => page.evaluate(() => [...document.querySelectorAll('.panel:not([hidden]), .panel:not([hidden]) *, #hud:not([hidden]) :is(b, #hint, #close, #gauge), #mute')]
  .filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1); }).map((e) => e.id || e.className || e.tagName));

/** 靜音按鈕有沒有蓋到其他看得見的元件，或被蓋住按不到 */
const covered = (page) => page.evaluate(() => {
  const m = document.getElementById('mute'), a = m.getBoundingClientRect(), hit = document.elementFromPoint(a.x + a.width / 2, a.y + a.height / 2);
  const list = [...document.querySelectorAll('.panel:not([hidden]), #hud:not([hidden]) :is(.stat, #hint:not(:empty), #big:not(:empty), #close, #gauge, #temp), #notice:not([hidden]), .sim-tag')]
    .filter((e) => { const b = e.getBoundingClientRect(); return b.width && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom; }).map((e) => `蓋到 ${e.id || e.className}`);
  return m.contains(hit) ? list : [...list, `被 ${hit?.id || hit?.tagName} 蓋住`];
});
/** 在喇叭前接分析器，之後用 peak() 取一段時間內的最大音量 */
const listen = (page) => page.evaluate(() => {
  const s = window.__fire.sound, a = s.ctx.createAnalyser(), d = new Float32Array(a.fftSize = 4096); s.master.connect(a);
  window.__peak = async (ms) => { let p = 0; const end = performance.now() + ms; while (performance.now() < end) { a.getFloatTimeDomainData(d); for (const v of d) p = Math.max(p, Math.abs(v)); await new Promise((r) => setTimeout(r, 40)); } return +p.toFixed(4); };
});
const peak = (page, ms = 400) => page.evaluate((n) => window.__peak(n), ms);

async function round(view, sim, want) {
  const { ctx, page, errors, outside } = await open(view, `?debug&sim=${sim}`);
  const shot = (n) => page.screenshot({ path: join(OUT, `${view}-${sim}-${n}.png`) });
  const off = [];
  const check = async () => off.push(...await overflow(page), ...await covered(page));
  const vol = {};
  await page.waitForTimeout(1200);
  await check(); if (want === 'success') await shot('1-start');
  await page.click('#open'); await listen(page); await page.waitForTimeout(400); await check(); if (want === 'success') await shot('2-waiting');
  vol.等待 = await peak(page, 200);
  await phase(page, 'countdown'); vol.倒數 = await peak(page, 500); await check(); if (want === 'success') await shot('3-countdown');
  await phase(page, 'playing'); await page.waitForTimeout(sim === 'stop' ? 5000 : 5500); vol.搓木 = await peak(page, 500); await check(); await shot('4-playing');
  await phase(page, want); vol.結果 = await peak(page, 900); await shot('5-effect');
  await page.waitForSelector('#result:not([hidden])'); await page.waitForTimeout(700); await check(); await shot('6-result');
  const r = await page.evaluate(() => ({ ...window.__fire.game.result, text: document.getElementById('result').innerText.replace(/\s+/g, ' '), stored: localStorage.getItem('hand-made-fire.best.sim'), real: localStorage.getItem('hand-made-fire.best') }));
  // 結果畫面上的靜音按鈕：按下全靜、再按恢復
  const mute = async () => { await page.click('#mute'); await page.waitForTimeout(250); return [await page.getAttribute('#mute', 'aria-pressed'), await peak(page), await page.evaluate(() => localStorage.getItem('hand-made-fire.muted'))]; };
  const m1 = await mute(); await shot('7-muted'); const m2 = await mute();
  ok(`${view} ${sim} 靜音按鈕`, m1[0] === 'true' && m1[1] === 0 && m1[2] === '1' && m2[0] === 'false' && m2[1] > .01 && m2[2] === '0', `靜音 ${m1[1]}，取消 ${m2[1]}`);
  await page.click('#again');
  const again = await page.evaluate(() => { const g = window.__fire.game; return [g.phase, g.halfStrokes, g.heat, document.getElementById('result').hidden, document.getElementById('count').textContent]; });
  const t0 = Date.now(); await page.waitForTimeout(300); vol.重來 = await peak(page, 200); vol.殘留 = await page.evaluate(() => window.__fire.sound.voices.size);
  await phase(page, 'countdown', 8000); const wait = Date.now() - t0;
  ok(`${view} ${sim} → ${want}`, true, r.text);
  ok(`${view} ${sim} 重來後歸零，並自動再次倒數`, again[0] === 'waiting' && again[1] === 0 && again[2] === 0 && again[3] && wait > 800, `${again.join(' ')}，${wait} ms 後倒數`);
  ok(`${view} ${sim} 音效跟著遊戲`, vol.等待 === 0 && vol.倒數 > .05 && (sim === 'stop' ? vol.搓木 < .001 : vol.搓木 > .03) && vol.結果 > .05 && Math.max(...Object.values(vol).slice(0, 4)) < 1 && vol.重來 === 0 && vol.殘留 === 0, JSON.stringify(vol));
  ok(`${view} ${sim} 最佳紀錄`, (want === 'success') === !!r.stored && !r.real, r.stored ?? '無');
  ok(`${view} ${sim} 版面沒有超出畫面、靜音按鈕沒有擋到東西`, off.length === 0, [...new Set(off)].join(','));
  ok(`${view} ${sim} 主控台無錯誤、沒有對外連線`, !errors.length && !outside.length, [...errors, ...outside].join(' | '));
  await ctx.close();
}

// 內建假鏡頭在這版 Chromium 會自己消失（純文字頁也會），所以用 canvas 串流代替鏡頭
const canvasCamera = (page) => page.addInitScript(() => {
  navigator.mediaDevices.getUserMedia = async () => {
    const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); let i = 0;
    setInterval(() => { g.fillStyle = `hsl(${i++ % 360} 30% 40%)`; g.fillRect(0, 0, 1280, 720); }, 33);
    return c.captureStream(30);
  };
});

async function realModel(query, label) {
  const { ctx, page, errors, outside } = await open('desktop', `?debug${query}`, canvasCamera);
  const t = Date.now();
  await page.click('#open'); await page.waitForTimeout(150);
  await page.screenshot({ path: join(OUT, `loading-${label}.png`) });
  await page.waitForFunction(() => document.body.dataset.panel === 'game', null, { timeout: 60000 });
  const boot = Date.now() - t;
  const r = await page.evaluate(async () => {
    const d = window.__fire.detector, v = document.getElementById('cam'), a = [];
    for (let i = 0; i < 30; i++) { const s = performance.now(); d.detect(v, performance.now()); a.push(performance.now() - s); await new Promise((k) => setTimeout(k, 15)); }
    a.sort((x, y) => x - y); return { delegate: d.delegate, failures: d.failures, ms: +a[15].toFixed(1), video: `${v.videoWidth}x${v.videoHeight}`, fps: +window.__fire.fps.toFixed(0) };
  });
  // 切到背景再回來、關閉鏡頭
  await page.click('#close');
  const closed = await page.evaluate(() => !document.getElementById('cam').srcObject && document.body.dataset.panel === 'start');
  ok(`真模型 ${label}`, r.failures === 0 && r.delegate === label, `${JSON.stringify(r)}，載入 ${boot} ms`);
  ok(`真模型 ${label}：關閉鏡頭後釋放`, closed);
  ok(`真模型 ${label}：主控台無錯誤、沒有對外連線`, !errors.length && !outside.length, [...errors, ...outside].join(' | '));
  await ctx.close();
}

const stub = (name) => (page) => page.addInitScript((n) => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('測試', n); }; }, name);
async function failure(label, want, init, act) {
  const { ctx, page } = await open('portrait', '?debug', init);
  await page.click('#open'); if (act) await act(page);
  await page.waitForSelector('#error:not([hidden])', { timeout: 30000 });
  const text = await page.innerText('#errTitle');
  ok(`錯誤提示：${label}`, text === want && await page.isVisible('#retryCam') && !(await overflow(page)).length && !(await covered(page)).length, text);
  await page.screenshot({ path: join(OUT, `error-${label}.png`) });
  await ctx.close();
}

try {
  for (const v of Object.keys(VIEWS)) await Promise.all([round(v, 'good', 'success'), round(v, 'slow', 'fail')]);
  await Promise.all([round('desktop', 'stop', 'fail'), round('portrait', 'one', 'success')]);
  for (let i = 1; i <= 6; i++) {   // 真的 getUserMedia；假鏡頭消失就重開瀏覽器
    const { ctx, page, errors } = await open('desktop', '?debug');
    await page.click('#open'); await page.waitForTimeout(5000);
    const s = await page.evaluate(() => `${document.body.dataset.panel}，${document.getElementById('cam').videoWidth}x${document.getElementById('cam').videoHeight}`);
    if (s.startsWith('game') || i === 6) { ok('真的 getUserMedia ＋內建假鏡頭', s.startsWith('game') && !errors.length, `${s}，第 ${i} 次`); await ctx.close(); break; }
    await browser.close(); browser = await launch();
  }
  await realModel('', 'GPU'); await realModel('&delegate=cpu', 'CPU');
  const setProp = (k, v) => (page) => page.addInitScript(([a, b]) => Object.defineProperty(a === 'isSecureContext' ? window : navigator, a, { value: b }), [k, v]);
  await Promise.all([
    failure('拒絕權限', '沒有鏡頭權限', stub('NotAllowedError')),
    failure('沒有鏡頭', '找不到鏡頭', stub('NotFoundError')),
    failure('被占用', '鏡頭被其他程式用掉了', stub('NotReadableError')),
    failure('非 https', '這個網址不能使用鏡頭', setProp('isSecureContext', false)),
    failure('App 內建瀏覽器', '這個瀏覽器不能使用鏡頭', setProp('mediaDevices', undefined)),
  ]);
  await failure('模型載入失敗', '手部偵測載入失敗', async (page) => { await canvasCamera(page); await page.route('**/hand_landmarker.task', (r) => r.fulfill({ status: 404 })); });
  await failure('鏡頭中途中斷', '鏡頭中斷了', canvasCamera, async (page) => { await page.waitForFunction(() => document.body.dataset.panel === 'game', null, { timeout: 60000 }); await page.waitForTimeout(800); await page.evaluate(() => document.getElementById('cam').srcObject.getVideoTracks()[0].dispatchEvent(new Event('ended'))); });
  const setHidden = (page, v) => page.evaluate((h) => { Object.defineProperty(document, 'hidden', { value: h, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }, v);
  const audio = (page) => page.evaluate(() => { const s = window.__fire.sound; return `${s.ctx.state} ${s.voices.size}`; });
  await Promise.all([(async () => {
    const { ctx, page } = await open('desktop', '?debug&sim=good');
    await page.click('#open'); await listen(page); await phase(page, 'playing'); await page.waitForTimeout(1500);
    await setHidden(page, true);
    ok('切到背景：回合作廢並提示', await page.evaluate(() => window.__fire.game.phase === 'waiting' && window.__fire.game.halfStrokes === 0) && await page.isVisible('#notice'), await page.innerText('#notice'));
    await page.waitForTimeout(150); const away = await audio(page);
    await setHidden(page, false); await page.waitForTimeout(250); const back = await audio(page), p = await peak(page, 200);
    ok('切到背景：聲音停掉，回來沒有殘音', away === 'suspended 0' && back === 'running 0' && p === 0, `${away} → ${back}，音量 ${p}`);
    await phase(page, 'success', 25000); await page.waitForTimeout(2600);
    await setHidden(page, true); await page.waitForTimeout(150); const away2 = await audio(page);
    await setHidden(page, false); await page.waitForTimeout(250); const p2 = await peak(page);
    ok('結果畫面切到背景：營火暫停，回來繼續', away2 === 'suspended 1' && p2 > .01, `${away2}，回來音量 ${p2}`);
    await page.click('#close'); await page.waitForTimeout(500);
    ok('關閉鏡頭：聲音全部停掉', await audio(page) === 'suspended 0', await audio(page));
    await page.click('#mute'); await page.reload();
    ok('重新整理後記得靜音', await page.getAttribute('#mute', 'aria-pressed') === 'true');
    await page.focus('#mute'); await page.keyboard.press('Space');
    ok('靜音按鈕可用鍵盤操作、有名稱', await page.getAttribute('#mute', 'aria-pressed') === 'false' && await page.getByRole('button', { name: '靜音' }).count() === 1);
    await ctx.close();
  })(), (async () => {
    const { ctx, page } = await open('desktop', '?debug&sim=lost');
    await page.click('#open'); await phase(page, 'playing'); await page.waitForTimeout(4800);
    ok('玩到一半手離開：有提示', (await page.innerText('#hint')).includes('看不到手'), await page.innerText('#hint'));
    const n = await page.evaluate(() => window.__fire.game.rounds); await page.waitForTimeout(2500);
    const m = await page.evaluate(() => window.__fire.game.rounds); ok('手回來後次數接續累加', n > 5 && m > n, `${n} → ${m}`);
    await ctx.close();
  })(), (async () => {
    const { ctx, page } = await open('portrait', '?debug&sim=good', (p) => p.emulateMedia({ reducedMotion: 'reduce' }));
    await page.click('#open'); await phase(page, 'success', 25000); await page.waitForTimeout(900);
    await page.screenshot({ path: join(OUT, 'reduced-motion.png') }); ok('減少動態效果模式可完成一局', true); await ctx.close();
  })()]);
} catch (e) { bad++; console.error('✖ 測試中斷', e.message); } finally { await browser.close(); server.kill(); }
console.log(bad ? `有 ${bad} 項失敗` : '全部通過'); process.exit(bad ? 1 : 0);
