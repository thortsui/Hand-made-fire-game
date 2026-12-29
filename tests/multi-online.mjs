// 多人整合測試：無頭 Chromium 開好幾個獨立環境，走真的 PeerJS 公共服務，模擬的手。只用自己開的房間。
//   TOOLS=<有 playwright 的資料夾> node tests/multi-online.mjs <two|four|host|full|errors|lag> [截圖資料夾]
// 同時開很多瀏覽器比較吃資源，建議在 DGX 的容器裡跑。
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const what = process.argv[2] ?? 'two', OUT = process.argv[3], port = 8200 + ['two', 'four', 'host', 'full', 'errors', 'lag'].indexOf(what), base = `http://localhost:${port}/multi.html`;
const { chromium } = createRequire(join(resolve(process.env.TOOLS ?? '.'), 'x.js'))('playwright');
const server = spawn(process.execPath, [fileURLToPath(new URL('../tools/serve.mjs', import.meta.url)), String(port)]); await new Promise((r) => server.stdout.once('data', r));
const browser = await chromium.launch({ channel: 'chromium', headless: true, args: process.platform === 'linux' ? ['--no-sandbox'] : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
let bad = 0; const ok = (name, pass, more = '') => { if (!pass) bad++; console.log(`${pass ? '✔' : '✖'} [${what}] ${name}${more !== '' ? `（${more}）` : ''}`); }, wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pages = [], outside = new Set(), errors = [];

async function open(name, hz, x, { init, view } = {}) {
  const ctx = await browser.newContext({ viewport: view ?? { width: 480, height: 270 }, locale: 'zh-TW' }), page = await ctx.newPage(); page.n = name;
  page.on('pageerror', (e) => errors.push(`${name} ${e.message}`)); page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name} ${m.text()}`); });
  page.on('request', (r) => { const u = new URL(r.url()); if (u.hostname !== 'localhost') outside.add(u.host); }); page.on('websocket', (w) => outside.add(new URL(w.url()).host));
  if (init) await init(page); await page.goto(`${base}?debug&sim=${hz},${x}`); await page.fill('#name', name); return page;
}
const create = async (p) => { await p.click('#create'); await p.waitForSelector('#wait:not([hidden])', { timeout: 30000 }); pages.push(p); return p.innerText('#roomCode'); };
const enter = async (p, code) => { await p.fill('#code', code); await p.click('#enter'); await p.waitForSelector('#wait:not([hidden])', { timeout: 40000 }); pages.push(p); return p; };
const refused = async (p, code) => { await p.fill('#code', code); await p.click('#enter'); await p.waitForFunction(() => document.getElementById('joinError').textContent, null, { timeout: 40000 }); return p.innerText('#joinError'); };
const phase = (list, ph, ms = 60000) => Promise.all(list.map((p) => p.waitForFunction((q) => window.__multi.session?.room?.phase === q, ph, { timeout: ms, polling: 50 })));
const look = (p) => p.evaluate(() => { const s = window.__multi.session, f = s.frame(); return { st: s.st, me: s.me, host: s.room.hostId, round: s.room.round, phase: s.room.phase, paused: s.paused, left: f?.left, rtt: s.rtt, bytes: { ...s.bytes }, at: Date.now(), result: s.room.result, men: f?.men.map((m) => ({ id: m.id, x: m.x, temp: m.temp, fire: m.fire, on: m.on })), rise: f && Array.from(f.rise), screen: document.getElementById('ranks').innerText.replace(/\s+/g, ' ') }; });
const hand = (p, hz, x) => p.evaluate(([a, b]) => Object.assign(window.__multi.sim, { hz: a, x: b }), [hz, x]);
const shot = async (p, name) => { if (OUT) await p.screenshot({ path: join(OUT, `${what}-${name}.png`) }); };

/** 每台看到的位置、溫度、名次差多少（同一瞬間取樣；訪客晚約 0.1～0.2 秒是正常的） */
async function same(list, label, tol = 1) {
  const L = await Promise.all(list.map(look)), h = L.find((q) => q.st === 'host'); let dx = 0, dt = 0, lag = 0, order = true; const by = (q) => [...q.men].sort((a, b) => b.fire - a.fire);
  for (const q of L) { q.men.forEach((m, i) => { order &&= m.id === h.men[i].id; dx = Math.max(dx, Math.abs(m.x - h.men[i].x)); }); q.rise.forEach((v, i) => { dt = Math.max(dt, Math.abs(v - h.rise[i])); }); lag = Math.max(lag, Math.abs(q.left - h.left)); const a = by(h), b = by(q); if (a[0].fire > a[1]?.fire * 1.15) order &&= a[0].id === b[0].id; }
  ok(`${label}：每台看到的位置、溫度、領先者一致`, order && dx < .04 * tol && dt < 25 * tol && lag < .7 * tol, `位置差 ${dx.toFixed(3)}、溫度差 ${dt.toFixed(1)}°C、時間差 ${lag.toFixed(2)} 秒`); return L;
}
async function finished(list, label) {
  await phase(list, 'result'); await wait(400); const L = await Promise.all(list.map(look)); ok(`${label}：結果排名每台一樣`, L.every((q) => JSON.stringify(q.result) === JSON.stringify(L[0].result)), L[0].result.map((m) => `${m.rank}.${m.name} ${m.fire}`).join('、'));
  await Promise.all(list.map((p) => p.waitForSelector('#result:not([hidden])', { timeout: 15000 }))); return L[0].result;
}
async function speed(list) {
  const a = await Promise.all(list.map(look)); await wait(4000); const b = await Promise.all(list.map(look)), k = (i, d) => ((b[i].bytes[d] - a[i].bytes[d]) / (b[i].at - a[i].at)).toFixed(1), h = b.findIndex((q) => q.st === 'host'), g = b.findIndex((q) => q.st !== 'host');
  console.log(`    ${list.length} 人每秒流量（內容）：房主送 ${k(h, 'out')} KB、收 ${k(h, 'in')} KB；一位玩家收 ${k(g, 'in')} KB、送 ${k(g, 'out')} KB；來回 ${b.filter((q) => q.rtt != null).map((q) => q.rtt).join('、')} 毫秒`);
}

const T = {
  async two() {
    const a = await open('甲', 4.5, .35), b = await open('乙', 3, .65), code = await create(a); await enter(b, code); ok('建立房間、用房號加入', /^\d{6}$/.test(code)); await wait(700);
    const t = Date.now(); await a.click('#begin'); await phase([a, b], 'play'); await wait(8000); await same([a, b], '第 8 秒'); await speed([a, b]); await hand(b, 5, .3); await wait(2500); const L = await same([a, b], '推擠後'); ok('乙從右邊把甲往左推', L[0].men[0].x < .33, L[0].men.map((m) => m.x.toFixed(2)).join('、')); await shot(a, 'push');
    await hand(b, 0, .3); const r = await finished([a, b], '第一局'); ok('一局是 3 秒倒數加 45 秒', Math.abs(Date.now() - t - 48000) < 3500, `${((Date.now() - t) / 1000).toFixed(1)} 秒，含結果面板 2 秒`); ok('最後在搓的甲獲勝，停手的乙火熄了', r[0].name === '甲' && r[1].fire < 3); await shot(b, 'result');
    await b.click('#again'); await phase([a, b], 'countdown', 8000); const q = await Promise.all([a, b].map(look)); ok('再來一局：另一人按準備就開始，溫度歸零', q.every((v) => v.round === 2 && v.rise.every((z) => z < 1))); await phase([a, b], 'play'); await wait(3000); await same([a, b], '第二局');
    await b.click('#quit'); ok('離開後回到加入畫面', await b.isVisible('#join') && !b.url().includes('room=')); await wait(500); ok('剩下的人繼續玩', (await look(a)).phase === 'play');
  },
  async four() {
    const P = [await open('甲', 3, .2), await open('乙', 4.5, .45), await open('丙', 3.5, .6), await open('丁', 5, .9)], code = await create(P[0]); await Promise.all(P.slice(1).map((p) => enter(p, code))); await wait(700); await P[0].click('#begin'); await phase(P, 'play'); await wait(10000); await same(P, '第 10 秒'); await speed(P); await shot(P[0], 'play');
    await P[3].context().close(); const rest = P.slice(0, 3); await P[0].waitForFunction(() => window.__multi.session.frame().men.some((m) => !m.on && m.fire < 3), null, { timeout: 12000 }); ok('有人中途關掉：他的火熄了，遊戲繼續', (await look(P[0])).phase === 'play'); await wait(2000); await same(rest, '少一個人之後');
    await P[0].evaluate(() => { const e = performance.now() + 2500; while (performance.now() < e); }); await wait(2500); await same(rest, '房主的裝置卡住 2.5 秒之後');
    const late = await open('戊', 4, .5); await late.fill('#code', code); await late.click('#enter'); await late.waitForSelector('#wait:not([hidden])', { timeout: 40000 }); ok('局中加入的人先看', (await late.innerText('#waitTitle')) === '這局先看');
    const r = await finished(rest, '4 人整局'); ok('離線的人還在名次裡', r.length === 4 && r.find((m) => m.name === '丁').on === false && r.at(-1).name === '丁'); await phase([late], 'result'); await wait(2500); await P[0].click('#again'); await phase([...rest, late], 'play', 15000); await wait(1500); const q = await look(P[0]); ok('再來一局：新來的人上場，離開的人不在', q.men.length === 4 && q.men.every((m) => m.on)); await same([...rest, late], '第二局');
  },
  async host() {
    const P = [await open('甲', 3, .2), await open('乙', 5, .45), await open('丙', 3.5, .7), await open('丁', 2, .9)], code = await create(P[0]); await Promise.all(P.slice(1).map((p) => enter(p, code))); await wait(700); await P[0].click('#begin'); await phase(P, 'play'); await wait(9000); const q0 = await look(P[1]); await P[0].context().close(); const L = P.slice(1), t = Date.now();
    await L[0].waitForFunction(() => !document.getElementById('hold').hidden, null, { timeout: 10000 }); await wait(700); ok('房主離開：畫面說明', true, await L[0].innerText('#holdText')); await shot(L[0], 'hold');
    await Promise.all(L.map((p) => p.waitForFunction(() => window.__multi.session && !window.__multi.session.paused && window.__multi.session.room.players.filter((q) => q.on).length === 3, null, { timeout: 30000 }))); const q = await Promise.all(L.map(look)); ok('由一個人接手，大家都接上', q.filter((v) => v.st === 'host').length === 1 && q.every((v) => v.host === q[0].host), `${((Date.now() - t) / 1000).toFixed(1)} 秒`);
    ok('從原本的進度繼續', q0.left - q[0].left > -.5 && q0.left - q[0].left < 4 &&      /* 關分頁前後和取樣之間，時間本來就在走 */ Math.max(...q[0].rise) > Math.max(...q0.rise) * .75, `剩 ${q0.left.toFixed(1)} → ${q[0].left.toFixed(1)} 秒`); await wait(4000); await same(L, '換房主後'); const late = await open('戊', 4, .5); await enter(late, code); ok('換房主後，原本的房號還能加入', true); await finished(L, '換過房主的一局');
  },
  async full() {
    const P = []; for (let i = 0; i < 8; i++) P.push(await open(`玩家${i + 1}`, (2 + i * .4).toFixed(1), (i / 7).toFixed(2), i ? {} : { view: { width: 844, height: 390 } })); const code = await create(P[0]); await Promise.all(P.slice(1, 4).map((p) => enter(p, code))); await Promise.all(P.slice(4).map((p) => enter(p, code))); const x = await open('第九人', 3, .5), why = await refused(x, code); ok('第 9 個人：說明房間滿了', why.includes('滿'), why); await x.context().close();
    await shot(P[0], 'wait'); await P[0].click('#begin'); await phase(P, 'play'); await wait(12000); await same(P, '8 人第 12 秒', 1.6); await speed(P); await shot(P[0], 'play'); await finished(P, '8 人整局'); await shot(P[0], 'result');
    await P[0].click('#toLobby'); await phase(P, 'lobby', 8000); ok('回等候室', await P[7].isVisible('#wait')); await P[0].click('button[aria-label="請 玩家8 離開"]'); await P[0].click('button[aria-label="確定請 玩家8 離開"]'); await P[7].waitForSelector('#join:not([hidden])', { timeout: 8000 }); ok('請人離開：對方看到說明', (await P[7].innerText('#joinError')).includes('請你離開'), await P[7].innerText('#joinError'));
  },
  async errors() {
    const t0 = Date.now();
    const a = await open('甲', 3, .5), code = await create(a), none = code === '999999' ? '999998' : '999999'; const text = async (label, p, c, word) => { const t = await refused(p, c); ok(label, t.includes(word), `${t}　${((Date.now() - t0) / 1000).toFixed(0)} 秒`); await p.context().close(); };
    const block = (page) => page.route(/0\.peerjs\.com/, (r) => r.abort()), old = async (page) => page.route('**/js/multi/config.js', async (r) => { const f = await r.fetch(); await r.fulfill({ response: f, body: (await f.text()).replace("VERSION = 'fire-1'", "VERSION = 'fire-0'") }); });
    const bad1 = await open('乙', 3, .5); await Promise.all([text('房號不存在', await open('丙', 3, .5), none, '找不到'), text('版本不同', await open('丁', 3, .5, { init: old }), code, '版本不同'), text('房號格式不對', bad1, '12', '6 位'), (async () => { const p = await open('戊', 3, .5, { init: async (g) => { await block(g); await g.addInitScript(() => { window.WebSocket = class { constructor() { setTimeout(() => { this.onerror?.({}); this.onclose?.({}); }, 50); } send() {} close() {} }; }); } }); await text('連不上配對服務', p, code, '配對服務'); })(), (async () => { const p = await open('己', 3, .5, { init: (g) => g.addInitScript(() => { delete window.RTCPeerConnection; }) }); await text('瀏覽器不支援', p, code, '不支援'); })(), (async () => { const p = await open('  ', 3, .5); await text('沒有暱稱', p, code, '暱稱'); })()]);
    const h = await open('<img src=x onerror=alert(1)>', 3, .5); await h.fill('#name', '<i>x</i>'); await enter(h, code); await wait(500); ok('暱稱裡的 HTML 只當文字', await a.evaluate(() => !document.querySelector('#people i') && document.getElementById('people').innerText.includes('<i>x</i>'))); ok('連結帶房號', (await a.evaluate(() => window.__multi.session.link)).endsWith(`multi.html?room=${code}`)); errors.length = 0;
  },
  async lag() {
    const P = [await open('甲', 3, .2), await open('乙', 5, .5), await open('丙', 4, .8)]; for (const p of P) { const c = await p.context().newCDPSession(p); await c.send('Network.enable'); await c.send('Network.emulateNetworkConditions', { offline: false, latency: 100, downloadThroughput: -1, uploadThroughput: -1, packetLoss: 10, packetQueueLength: 0, packetReordering: true }); }
    const code = await create(P[0]); await Promise.all(P.slice(1).map((p) => enter(p, code))); await wait(900); await P[0].click('#begin'); await phase(P, 'play'); await wait(8000); await speed(P); await same(P, '延遲 100 毫秒、掉 10%', 2.5); await hand(P[2], 5, .3); await wait(3000); await same(P, '推擠後', 2.5); const r = await finished(P, '延遲和掉封包的一局'); ok('沒有人被誤判離線', r.every((m) => m.on));
  },
};
try { await T[what](); ok('只連到本站和 PeerJS 配對服務', [...outside].every((h) => h === '0.peerjs.com'), [...outside].join('、')); ok('沒有程式錯誤', !errors.length, errors.slice(0, 5).join(' | ')); } catch (e) { bad++; console.error(`✖ [${what}] 測試中斷`, e.message); } finally { await browser.close(); server.kill(); }
process.exit(bad ? 1 : 0);
