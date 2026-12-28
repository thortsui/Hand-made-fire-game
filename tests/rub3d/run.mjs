// 端到端測試：3D 手影像 → 真的 MediaPipe → 遊戲的 HandPipeline。環境變數見 tools/rub/host.mjs。
//   node tests/rub3d/run.mjs <tune|final> <輸出.json> [同時幾頁] [編號加鹽] [old]     old：同一批影像也跑 GAME/old 的舊版
//   node tests/rub3d/run.mjs frames <清單.json> <輸出.json> [old]                      真人影片（逐格 JPG，路徑相對 EXTRA）
//   node tests/rub3d/run.mjs photos <清單.json> <輸出.json>                            真人照片的合掌偵測
//   node tests/rub3d/run.mjs round-fast|round-slow <截圖資料夾>                         用正式頁面玩完整一局
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { host } from '../../tools/rub/host.mjs';
import { build } from './scenarios.mjs';
const [what, a, b, c, d] = process.argv.slice(2), old = process.argv.includes('old'), model = process.env.MODEL ? `&model=${process.env.MODEL}` : '';
const h = await host({ split: what === 'final' ? 'final' : 'tune' });
async function open() {
  const page = await h.browser.newPage({ viewport: { width: 640, height: 360 } }); page.on('pageerror', (e) => console.error('頁面錯誤', e.message));
  await page.goto(`${h.base}/tests/rub3d/page.html?x${old ? '&old' : ''}${model}`); await page.waitForFunction(() => window.stageReady, null, { timeout: 90000 }); return page;
}
async function all(list, fn, pages) {
  const out = []; let i = 0; const t0 = Date.now();
  await Promise.all(Array.from({ length: pages }, async () => { const page = await open(); while (i < list.length) { const k = i++; if (k % 20 === 0) console.log(k, ((Date.now() - t0) / 1000).toFixed(0), '秒'); try { out[k] = await page.evaluate(fn[0], list[k]); } catch (e) { console.error(list[k].name ?? list[k], e.message.slice(0, 300)); } } }));
  console.log(`${list.length} 個，${((Date.now() - t0) / 1000).toFixed(0)} 秒`); return out;
}
export function table(rows) {
  const g = {}; for (const r of rows) (g[r.group] ??= []).push(r); const med = (v) => v.sort((x, y) => x - y)[v.length >> 1];
  console.table(Object.entries(g).map(([k, v]) => { const e = v.map((r) => r.count - r.truth), f = v.map((r) => r.old - r.truth), s = (q) => ({ 平均絕對誤差: +(q.reduce((x, y) => x + Math.abs(y), 0) / q.length).toFixed(2), 最大: +Math.max(...q.map(Math.abs)).toFixed(1), 二下以內: `${q.filter((x) => Math.abs(x) <= 2).length}/${q.length}` });
    return { 組別: k, ...Object.fromEntries(Object.entries(s(e)).map(([x, y]) => ['新 ' + x, y])), ...(v[0].old != null ? Object.fromEntries(Object.entries(s(f)).map(([x, y]) => ['舊 ' + x, y])) : {}), 找不到手: med(v.map((r) => r.noHand)), 就位: `${v.filter((r) => r.ready != null && r.ready < 1700).length}`, 舊就位: `${v.filter((r) => r.oldReady != null && r.oldReady < 1700).length}` }; }));
}
try {
  if (what === 'tune' || what === 'final') {
    const list = build(what, Number(c ?? 0)), r = await all(list, [(s) => window.runScenario(s)], Number(b ?? 4)); r.forEach((x, i) => x && (x.group = list[i].group));
    writeFileSync(a, JSON.stringify(r)); console.table(r.filter(Boolean).map((x) => ({ 組別: x.group, 情境: x.name, 實際: x.truth, 新: x.count, 新誤差: +(x.count - x.truth).toFixed(1), 舊: x.old, 舊誤差: x.old == null ? null : +(x.old - x.truth).toFixed(1), 沒手: x.noHand, 合掌: x.spots, 就位: x.ready, 舊就位: x.oldReady }))); table(r.filter(Boolean));
  } else if (what === 'frames') {
    const r = await all(JSON.parse(readFileSync(a)), [(s) => window.runFrames(s)], 2); writeFileSync(b, JSON.stringify(r)); console.table(r.filter(Boolean).map(({ log, ...x }) => x));
  } else if (what === 'photos') {
    const r = await all(JSON.parse(readFileSync(a)), [(s) => window.lookAt(s)], 4); writeFileSync(b, JSON.stringify(r)); console.log(r.length);
  } else await round(what === 'round-slow' ? { hz: 1.7, want: 'fail' } : { hz: 3.6, want: 'success' }, a);
} finally { await h.close(); }

/** 用正式的遊戲頁跑完整一局；只把 getUserMedia 換成 3D 畫面的串流 */
async function round({ hz, want }, out) {
  mkdirSync(out, { recursive: true }); const page = await h.browser.newPage({ viewport: { width: 1280, height: 720 } }), errors = [], outside = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/^INFO:/.test(m.text())) errors.push(m.text()); }); page.on('pageerror', (e) => errors.push(e.message)); page.on('request', (r) => { if (!/^(http:\/\/127\.0\.0\.1|blob:|data:)/.test(r.url())) outside.push(r.url()); });
  await page.goto(`${h.base}/index.html?debug`); await page.screenshot({ path: join(out, `${what}-0-start.png`) });
  await page.evaluate(async ([seed, over]) => {
    const f = document.createElement('iframe'); f.src = '/tests/rub3d/page.html'; f.style.cssText = 'position:fixed;left:0;top:0;width:320px;height:180px;opacity:0.01;pointer-events:none;z-index:99'; document.body.append(f);
    await new Promise((r) => { const k = setInterval(() => { if (f.contentWindow?.stageReady) { clearInterval(k); r(); } }, 100); }); window.stage3d = f.contentWindow;
    const s = await f.contentWindow.openStream(seed, over, () => window.__fire.game); navigator.mediaDevices.getUserMedia = async () => s;
  }, [77, { kind: 'rub', hz, fps: 30, vary: .06, tilt: 0, yaw: 0, dist: .5, aspect: 16 / 9, amp: .03, leave: false, pauses: 0, light: 1, noise: .01, tone: 1.6, fov: 46, at: [0, -.05] }]);
  await page.evaluate(() => { const p = window.__fire.pipeline, f = p.process.bind(p), T = window.times = []; p.process = (...a) => { const s = performance.now(), looked = p.lookedAt, r = f(...a); if (a[5]) T.push([performance.now() - s, p.lookedAt !== looked]); return r; }; });      // 每格花的時間（不含 MediaPipe）
  await page.click('#open');
  const shot = (n) => page.screenshot({ path: join(out, `${what}-${n}.png`) }), phase = (p) => page.waitForFunction((q) => window.__fire.game.phase === q, p, { timeout: 60000, polling: 50 });
  await phase('waiting'); await page.waitForTimeout(700); await shot('1-waiting'); await phase('countdown'); await page.waitForTimeout(500); await shot('2-countdown'); await phase('playing'); await page.waitForTimeout(6000); await shot('3-playing');
  await page.waitForFunction(() => ['success', 'fail'].includes(window.__fire.game.phase), null, { timeout: 15000, polling: 50 });
  const r = await page.evaluate(() => ({ ...window.__fire.game.result, truth: window.stage3d.truth, fps: window.__fire.fps, ms: [false, true].map((k) => { const v = window.times.filter((t) => t[1] === k).map((t) => t[0]).sort((x, y) => x - y); return [v.length, v[v.length >> 1]?.toFixed(1), v[Math.floor(v.length * .95)]?.toFixed(1)].join('／'); }) })); await page.waitForTimeout(900); await shot('4-effect'); await page.waitForTimeout(1600); await shot('5-result');
  console.log(JSON.stringify({ 頻率: hz, 結果: r, 符合預期: r.success === (want === 'success'), 主控台錯誤: errors, 對外連線: outside }, null, 1));
}
