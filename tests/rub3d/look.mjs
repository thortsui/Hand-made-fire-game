// 看單一情境的逐格輸出和手部區域截圖：node tests/rub3d/look.mjs <tune> <輸出資料夾> <情境名稱…>
import { mkdirSync, writeFileSync } from 'node:fs';
import { host } from '../../tools/rub/host.mjs';
import { build } from './scenarios.mjs';
const [set, out, ...names] = process.argv.slice(2), h = await host({ split: 'tune' }), model = process.env.MODEL ? `&model=${process.env.MODEL}` : ''; mkdirSync(out, { recursive: true });
try {
  const page = await h.browser.newPage({ viewport: { width: 640, height: 360 } }); await page.goto(`${h.base}/tests/rub3d/page.html?x${model}`); await page.waitForFunction(() => window.stageReady, null, { timeout: 90000 });
  for (const s of build(set).filter((x) => names.includes(x.name))) {
    const r = await page.evaluate((q) => window.runScenario({ ...q, over: { ...q.over, keep: true } }), s); console.log(s.name, '真', r.truth, '算', r.count);
    for (const l of r.log.filter((_, i) => i % 12 === 0).slice(0, 24)) console.log(l.join(' '));
    writeFileSync(`${out}/${s.seed}.png`, Buffer.from(r.strip.split(',')[1], 'base64'));
  }
} finally { await h.close(); }
