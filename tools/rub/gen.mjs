// 產生訓練資料：node tools/rub/gen.mjs <輸出資料夾> <train|tune|final> <起始種子> <段數> [同時幾頁] [覆寫參數 JSON] [每段幾張全畫面] [每段最多幾格]
// 輸出 clips-XX.bin（影像）與 clips-XX.jsonl（標記與位移量）
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { host } from './host.mjs';
const [out, split, from, count, pages = 4, over = '{}', dets = 3, most = 200] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const tag = `${split}-${from}`, bin = join(out, tag + '.bin'), idx = join(out, tag + '.jsonl'); writeFileSync(bin, ''); writeFileSync(idx, '');
let at = 0, done = 0; const t0 = Date.now();
const h = await host({ split, save: (p, b) => { const n = b.readUInt32LE(0), head = JSON.parse(b.subarray(4, 4 + n)), px = b.subarray(4 + n); appendFileSync(bin, px); appendFileSync(idx, JSON.stringify({ ...head, at }) + '\n'); at += px.length; done++; } });
let next = Number(from); const end = next + Number(count);
await Promise.all(Array.from({ length: Number(pages) }, async () => {
  const page = await h.browser.newPage(); page.on('pageerror', (e) => console.error(e.message));
  await page.goto(h.base + '/tools/rub/gen.html'); await page.waitForFunction(() => window.ready, null, { timeout: 90000 });
  while (next < end) { const s = next++; try { await page.evaluate(([q, o, d, m]) => window.clip(q, o, d, m), [s, JSON.parse(over), Number(dets), Number(most)]); } catch (e) { console.error('種子', s, e.message.slice(0, 200)); } if (done % 100 === 0) console.log(done, ((Date.now() - t0) / 1000).toFixed(0) + ' 秒'); }
}));
console.log(`完成 ${done} 段，${((Date.now() - t0) / 1000).toFixed(0)} 秒，${(at / 1e6).toFixed(0)} MB`); await h.close();
