// 量「左右橫移會被誤算幾下」和「木棍跟手的準確度」。環境變數同 tests/rub3d（GAME、HANDS、TOOLS）。約 2 分鐘。
//   GAME=. HANDS=… TOOLS=… node tests/multi-slide/run.mjs
import { host } from '../../tools/rub/host.mjs';
const h = await host({ split: 'tune' }), page = await h.browser.newPage({ viewport: { width: 640, height: 360 } }); page.on('pageerror', (e) => console.error('頁面錯誤', e.message));
await page.goto(`${h.base}/tests/multi-slide/page.html`); await page.waitForFunction(() => window.ready, null, { timeout: 90000 });
const L = [], still = { kind: 'still' }; let seed = 7_700_000;
const add = (name, over, amp, hz, hold = false) => L.push({ name, seed: seed++, over, amp, hz, hold });
add('合掌不動', still, 0, 0);
for (const hz of [.15, .3, .6, 1]) add(`只橫移 ±20 cm、每秒 ${hz} 個來回`, still, .2, hz);
for (const hz of [.6, 1.2, 2]) add(`只橫移 ±8 cm、每秒 ${hz} 個來回`, still, .08, hz);
for (const [hz, k] of [[.25, 1], [.25, 2], [.4, 3]]) add(`移過去停住 ${k}`, still, .17, hz, true);
for (const hz of [2.5, 4]) add(`原地搓 ${hz} Hz`, { kind: 'rub', hz }, 0, 0);
for (const hz of [3, 4]) add(`邊搓 ${hz} Hz 邊慢慢移`, { kind: 'rub', hz }, .17, .1);
add('邊搓 3.5 Hz 邊快移', { kind: 'rub', hz: 3.5 }, .17, .4, true);
add('直式手機：只橫移', { kind: 'still', aspect: 9 / 16 }, .08, .4); add('直式手機：邊搓邊慢移', { kind: 'rub', hz: 3.5, aspect: 9 / 16 }, .06, .12);
const out = []; try { for (const s of L) out.push(await page.evaluate((q) => window.run(q), s)); } finally { console.table(out); await h.close(); }
