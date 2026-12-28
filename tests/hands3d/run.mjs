// 3D 手 → 真的 MediaPipe → 真的計數器。
// 需要 three、playwright（裝在專案外）和一個右手 glb：
//   HAND_GLB=<右手.glb> TOOLS=<有 node_modules 的資料夾> OUT=<輸出資料夾> \
//     node tests/hands3d/run.mjs tune|tune2|holdout|preview|round-fast|round-slow
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { all } from './scenarios.mjs';

const { HAND_GLB, TOOLS, OUT } = process.env, what = process.argv[2] ?? 'tune';
if (!HAND_GLB || !TOOLS || !OUT) { console.error('請設定 HAND_GLB、TOOLS、OUT'); process.exit(2); }
const { chromium } = createRequire(join(resolve(TOOLS), 'x.js'))('playwright');
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
mkdirSync(OUT, { recursive: true });
const type = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let body;
    if (p === '/hand.glb') body = readFileSync(HAND_GLB);
    else if (p.startsWith('/t/')) body = readFileSync(join(TOOLS, 'node_modules', p.slice(3))).toString().replace(/from 'three'/g, "from '/t/three/build/three.module.js'");
    else body = readFileSync(join(root, p.endsWith('/') ? p + 'index.html' : p));
    res.writeHead(200, { 'Content-Type': (type[extname(p) || '.html'] ?? 'application/octet-stream') + (/\.(html|m?js|css)$|\/$/.test(p) ? '; charset=utf-8' : '') }); res.end(body);
  } catch { res.writeHead(404).end(); }
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const pct = (v) => `${Math.round(v * 100)}%`;
try {
  if (what.startsWith('round')) await round(what === 'round-slow' ? { hz: 1.6, want: 'fail' } : { hz: 3.6, want: 'success' });
  else {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (e) => console.error('頁面錯誤', e.message));
    await page.goto(`${base}/tests/hands3d/page.html`);
    await page.waitForFunction(() => window.stageReady, null, { timeout: 30000 });
    if (what === 'preview') {
      let i = 0;
      for (const o of [all.tune[2], all.tune[5], all.tune[6], all.tune[7], all.tune[8], all.tune2[6]]) {
        await page.evaluate(([q, s]) => window.preview(q, s), [o, .083]);
        await page.locator('canvas').screenshot({ path: join(OUT, `preview${++i}.png`) });
      }
    } else {
      const rows = [], t0 = Date.now();
      for (const o of all[what]) {
        const r = await page.evaluate((q) => window.runScenario(q), o);
        writeFileSync(join(OUT, `${what}-${String(rows.length + 1).padStart(2, '0')}.json`), JSON.stringify(r));
        rows.push({ 情境: r.name, 實際: +r.truth.toFixed(1), 算到: r.count, 誤差: +(r.count - r.truth).toFixed(1), '0手': pct(r.seen[0]), '1手': pct(r.seen[1]), '2手': pct(r.seen[2]), 就位ms: r.ready, 來源: JSON.stringify(r.leaders) });
        if (rows.length === 1) console.log('推論：', r.delegate);
      }
      console.table(rows); console.log(`共 ${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
    }
  }
} finally { await browser.close(); server.close(); }

/** 用正式的遊戲頁跑完整一局；只把 getUserMedia 換成 3D 畫面的串流 */
async function round({ hz, want }) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/index.html?debug`);
  await page.evaluate(async (o) => {
    const f = document.createElement('iframe');
    f.src = '/tests/hands3d/page.html'; f.style.cssText = 'position:fixed;left:0;top:0;width:320px;height:180px;opacity:0.01;pointer-events:none;z-index:99';
    document.body.append(f);
    await new Promise((r) => { const k = setInterval(() => { if (f.contentWindow?.stageReady) { clearInterval(k); r(); } }, 100); });
    window.stage3d = f.contentWindow;
    navigator.mediaDevices.getUserMedia = async () => f.contentWindow.openStream(o, () => window.__fire.game);
  }, { ...all.tune[2], hz, seed: 5 });
  await page.click('#open');
  const shot = (n) => page.screenshot({ path: join(OUT, `${what}-${n}.png`) });
  const phase = (p) => page.waitForFunction((q) => window.__fire.game.phase === q, p, { timeout: 40000, polling: 50 });
  await phase('waiting'); await page.waitForTimeout(900); await shot('1-waiting');
  await phase('countdown'); await page.waitForTimeout(400); await shot('2-countdown');
  await phase('playing'); await page.waitForTimeout(6500); await shot('3-playing');
  await page.waitForFunction(() => ['success', 'fail'].includes(window.__fire.game.phase), null, { timeout: 15000, polling: 50 });
  const r = await page.evaluate(() => ({ ...window.__fire.game.result, truth: window.stage3d.truth, fps: window.__fire.fps, source: window.__fire.pipeline.counter.leader }));
  await page.waitForTimeout(900); await shot('4-effect');
  await page.waitForTimeout(1600); await shot('5-result');
  console.log(JSON.stringify({ 頻率: hz, 結果: r, 符合預期: r.success === (want === 'success'), 主控台錯誤: errors }, null, 1));
}
