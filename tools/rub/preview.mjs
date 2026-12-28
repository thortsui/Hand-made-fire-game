// 看訓練影像長什麼樣子：node tools/rub/preview.mjs <輸出資料夾> [起始種子] [張數] [覆寫參數 JSON]
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { host } from './host.mjs';
const out = process.argv[2], s0 = Number(process.argv[3] ?? 1), n = Number(process.argv[4] ?? 40), over = JSON.parse(process.argv[5] ?? '{}'); mkdirSync(out, { recursive: true });
const h = await host(); const page = await h.browser.newPage(); page.on('pageerror', (e) => console.error(e.message)); page.on('console', (m) => { if (m.type() === 'error') console.error(m.text().slice(0, 300)); });
await page.goto(h.base + '/tools/rub/preview.html'); await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
for (let i = 0; i < n; i++) { const r = await page.evaluate(([s, o]) => window.shot(s, o, 1.5, 640, 360), [s0 + i, over]); writeFileSync(join(out, `f${String(i).padStart(2, '0')}-${r.kind}.jpg`), Buffer.from(r.url.split(',')[1], 'base64')); }
await h.close();
