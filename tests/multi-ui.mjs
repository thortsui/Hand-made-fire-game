// 多人頁的畫面測試：一個瀏覽器、假網路（同一頁裡放 7 個機器人），不連外。約 1.5 分鐘。
//   TOOLS=<有 playwright 的資料夾> OUT=<截圖資料夾> node tests/multi-ui.mjs [fps]
// 加 fps 只量每格時間：8 人整局，模擬的手和真模型（假鏡頭）各一次。
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { TOOLS, OUT } = process.env; if (!TOOLS || !OUT) { console.error('請設定 TOOLS、OUT'); process.exit(2); }
const { chromium } = createRequire(join(resolve(TOOLS), 'x.js'))('playwright'); mkdirSync(OUT, { recursive: true });
const PORT = 8138, base = `http://localhost:${PORT}/`, server = spawn(process.execPath, [fileURLToPath(new URL('../tools/serve.mjs', import.meta.url)), String(PORT)]); await new Promise((r) => server.stdout.once('data', r));
const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
let bad = 0; const ok = (name, pass, more = '') => { if (!pass) bad++; console.log(`${pass ? '✔' : '✖'} ${name}${more !== '' ? `（${more}）` : ''}`); };
const phone = { deviceScaleFactor: 3, isMobile: true, hasTouch: true }, VIEWS = { desktop: { viewport: { width: 1280, height: 720 } }, portrait: { viewport: { width: 390, height: 844 }, ...phone }, landscape: { viewport: { width: 844, height: 390 }, ...phone } };

async function open(view, { query = '?debug&sim=4,0.4', init, time = 9 } = {}) {
  const ctx = await browser.newContext({ ...VIEWS[view], locale: 'zh-TW' }), page = await ctx.newPage(), errors = [], outside = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/^INFO:/.test(m.text())) errors.push(m.text()); }); page.on('pageerror', (e) => errors.push(e.message)); page.on('request', (r) => { if (!/^(http:\/\/localhost|blob:|data:)/.test(r.url())) outside.push(r.url()); });
  // 只在測試時把傳輸換成假網路、把一局縮短；正式程式沒有這個開關
  await page.route('**/js/multi/session.js', async (r) => { const f = await r.fetch(); await r.fulfill({ response: f, body: (await f.text()).replace('|| peerTransport()', '|| globalThis.testNet.transport()') }); });
  await page.route('**/js/multi/config.js', async (r) => { const f = await r.fetch(); await r.fulfill({ response: f, body: (await f.text()).replace('time: 45,', `time: ${time},`) }); });
  if (init) await init(page); await page.goto(`${base}multi.html${query}`); await page.evaluate(async () => { const { FakeNet } = await import('/js/multi/net.js'); window.testNet = new FakeNet({ delay: 30, jitter: 20, loss: .03 }); });
  return { ctx, page, errors, outside };
}
/** 加 n 個機器人，名字故意取到最長 */
const bots = (page, n) => page.evaluate(async (n) => {
  const { Session } = await import('/js/multi/session.js'), code = window.__multi.session.code; window.bots = [];
  await Promise.all(Array.from({ length: n }, async (_, i) => { const s = new Session({ name: ['阿嬤拖鞋很大雙啊', '小明', 'Kevin', '珍奶去冰半糖加', 'WWWWWWWW', '年糕黏牙', '巷口雞排大份的'][i], store: null }); s.cam = true; s.fixedScore = 1; await s.join(code); window.bots.push(s); s.go = { hz: 2 + i * .5, x: (i + .5) / n, a: 0 }; }));
  setInterval(() => { for (const s of window.bots) { s.go.a += s.go.hz * .066; const k = Math.floor(s.go.a); s.go.a -= k; s.input(s.go.x, k); } }, 33);
}, n);
/** 超出畫面、或按鈕和文字互相蓋到 */
const layout = (page) => page.evaluate(() => {
  document.getElementById('big').getAnimations().forEach((a) => a.finish());      // 彈出動畫一開始會放大，量的是停下來的樣子
  const seen = (q) => [...document.querySelectorAll(q)].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.height && !e.closest('[hidden]') && e.textContent !== ''; }), box = (e) => e.getBoundingClientRect(), name = (e) => e.id || e.className || e.tagName, out = [];
  for (const e of seen('.panel, .panel *:not(canvas), #hud :is(b, span, li, #hint), #mute, #quit')) { const r = box(e); if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) out.push('超出 ' + name(e)); }
  for (const e of seen('#people .nick')) if (box(e).width < 28) out.push('暱稱被擠掉');
  for (const p of seen('.panel')) if (p.scrollHeight > p.clientHeight + 2) out.push(`要捲動 ${p.id} ${p.scrollHeight - p.clientHeight}`);
  const parts = [...seen('#mute, #quit, #ranks, #mine, .stat, #hint, #big'), ...seen('.panel > *')]; document.querySelectorAll('.panel:not([hidden]) canvas').forEach((c) => parts.push(c.parentElement));
  parts.forEach((a, i) => parts.slice(i + 1).forEach((b) => { const p = box(a), q = box(b); if (a !== b && !a.contains(b) && !b.contains(a) && p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) out.push(`${name(a)} 蓋到 ${name(b)}`); }));
  if (document.body.dataset.panel === 'game') for (const q of window.__multi.view.tags ?? []) for (const e of seen('#ranks li, #mine, .stat, #big, #hint')) { const p = box(e); if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) out.push(`暱稱被 ${name(e)} 蓋到`); }
  return out;
});
const phase = (page, p, ms = 20000) => page.waitForFunction((q) => window.__multi.session?.room?.phase === q, p, { timeout: ms, polling: 50 });
const listen = (page) => page.evaluate(() => { const s = window.__multi.sound, a = s.ctx.createAnalyser(), d = new Float32Array(a.fftSize = 4096); s.master.connect(a); window.peak = async (ms) => { let p = 0; const end = performance.now() + ms; while (performance.now() < end) { a.getFloatTimeDomainData(d); for (const v of d) p = Math.max(p, Math.abs(v)); await new Promise((r) => setTimeout(r, 40)); } return +p.toFixed(3); }; });

async function full(view) {
  const { ctx, page, errors, outside } = await open(view), off = [], vol = {}, shot = (n) => page.screenshot({ path: join(OUT, `${view}-${n}.png`) }), check = async (n) => { off.push(...(await layout(page)).map((v) => `${n}：${v}`)); await shot(n); };
  await page.waitForTimeout(900); await check('1-加入'); await page.fill('#name', '測試員小華同學好'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); await page.waitForSelector('#wait:not([hidden])'); await listen(page);
  ok(`${view} 一個人不能開始`, await page.isDisabled('#begin'), await page.innerText('#waitNote')); await bots(page, 7); await page.waitForTimeout(500); await check('2-等候室'); vol.等候 = await page.evaluate(() => window.peak(200));
  await page.click('#begin'); await phase(page, 'countdown'); await page.waitForTimeout(700); await check('3-倒數'); vol.倒數 = await page.evaluate(() => window.peak(1100)); await phase(page, 'play'); await page.waitForTimeout(3500); await check('4-遊戲'); vol.搓木 = await page.evaluate(() => window.peak(500));
  await page.click('#mute'); await page.waitForTimeout(200); vol.靜音 = await page.evaluate(() => window.peak(300)); await page.click('#mute'); await page.evaluate(() => { window.bots.forEach((b) => { b.go.x = .5; b.go.hz = 5; }); }); await page.waitForTimeout(1800); await check('5-擠在一起'); await phase(page, 'result'); vol.獲勝 = await page.evaluate(() => window.peak(600)); await page.waitForSelector('#result:not([hidden])'); await page.waitForTimeout(700); await check('6-結果');
  ok(`${view} 結果列出 8 個人`, await page.locator('#resList li').count() === 8, await page.innerText('#resTitle')); await page.click('#again'); await phase(page, 'play'); ok(`${view} 再來一局`, await page.isVisible('#hud') && !await page.isVisible('#result'));
  await page.evaluate(() => { const h = window.__multi.session; window.bots.forEach((b) => { b.fixedScore = 200; }); h.fixedScore = 1; }); await page.click('#quit'); await page.waitForTimeout(400); ok(`${view} 離開：回到加入畫面、聲音停掉`, await page.isVisible('#join') && await page.evaluate(() => window.peak(200)) === 0);
  ok(`${view} 音效`, vol.等候 === 0 && vol.倒數 > .05 && vol.搓木 > .03 && vol.靜音 === 0 && vol.獲勝 > .05 && Math.max(...Object.values(vol)) < 1, JSON.stringify(vol)); ok(`${view} 版面沒有超出、沒有互相蓋到`, !off.length, [...new Set(off)].join('；')); ok(`${view} 沒有錯誤、沒有對外連線`, !errors.length && !outside.length, [...errors, ...outside].slice(0, 4).join(' | ')); await ctx.close();
}

const camera = (page) => page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); let i = 0; setInterval(() => { g.fillStyle = `hsl(${i++ % 360} 30% 40%)`; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#c98'; g.fillRect(600 + 60 * Math.sin(i / 9), 260, 120, 260); }, 33); return c.captureStream(30); }; });

async function others() {
  const { ctx, page } = await open('portrait', { query: '?debug&room=123456', init: (p) => p.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('測試', 'NotAllowedError'); }; }) });
  ok('分享連結：房號自動填好', await page.inputValue('#code') === '123456'); await page.click('#enter'); ok('沒填暱稱有提示', (await page.innerText('#joinError')).includes('暱稱')); await page.fill('#name', '小華'); await page.click('#create'); await page.waitForSelector('#retryCam:not([hidden])', { timeout: 15000 });
  ok('鏡頭被拒絕：留在房間、說明怎麼處理、可以重試', (await page.innerText('#camState')).includes('沒有鏡頭權限') && !(await layout(page)).length, (await layout(page)).join('；')); await page.screenshot({ path: join(OUT, 'camera-denied.png') });
  ok('安全設定擋掉其他網域', await page.evaluate(() => fetch('https://example.com/').then(() => false, () => true))); await page.reload(); ok('記得暱稱', await page.inputValue('#name') === '小華'); await ctx.close();
}

async function fps(view, real) {
  const { ctx, page, errors } = await open(view, { time: 45, query: real ? '?debug' : '?debug&sim=4,0.4', init: real ? camera : null }); await page.fill('#name', '小華'); await page.click('#create'); await page.waitForSelector('#wait:not([hidden])'); if (real) await page.waitForFunction(() => window.__multi.eyes.live, null, { timeout: 60000 }); await bots(page, 7);
  await page.click('#begin'); await phase(page, 'play'); await page.evaluate(() => { window.gaps = []; window.work = []; let l = performance.now(); const v = window.__multi.view, r = v.render.bind(v), e = window.__multi.eyes, k = e.look.bind(e); window.eye = []; v.render = (...a) => { const s = performance.now(); r(...a); window.work.push(performance.now() - s); }; e.look = (...a) => { const s = performance.now(), o = k(...a); if (o) window.eye.push(performance.now() - s); return o; }; (function f() { const n = performance.now(); window.gaps.push(n - l); l = n; requestAnimationFrame(f); })(); }); await phase(page, 'result', 60000);
  const r = await page.evaluate(() => { const q = (a) => { const s = [...a].sort((x, y) => x - y); return `${s[s.length >> 1].toFixed(1)}／${s[Math.floor(s.length * .95)].toFixed(1)}`; }; return { 每格間隔: q(window.gaps.slice(5)), 畫面: q(window.work), 看手: q(window.eye), 粒子: window.__multi.view.fx.quality }; });
  ok(`8 人整局每格毫秒（中位數／95%）${view} ${real ? '真模型' : '模擬手'}`, parseFloat(r.每格間隔) < 20 && !errors.length, JSON.stringify(r) + errors.join()); await ctx.close();
}
try { if (process.argv[2] === 'fps') { await fps('desktop', false); await fps('landscape', false); await fps('desktop', true); } else { for (const v of Object.keys(VIEWS)) await full(v); await others(); } } catch (e) { bad++; console.error('✖ 測試中斷', e.message); } finally { await browser.close(); server.kill(); }
console.log(bad ? `有 ${bad} 項失敗` : '全部通過'); process.exit(bad ? 1 : 0);
