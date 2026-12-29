// 房間測試：假網路加延遲和掉封包，情境同時跑，約 40 秒。一局縮短成 8 秒；真的 45 秒由 tests/multi-online.mjs 測。
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { RULE } from '../js/multi/config.js';
RULE.time = 8;
const { Session, cleanName, codeFromUrl, liveRank } = await import('../js/multi/session.js');
const { FakeNet, Timeline, wait, hash } = await import('../js/multi/net.js');
const { packInput } = await import('../js/multi/sim.js');
const { makeQR } = await import('../js/multi/qr.js');

const rooms = new Set();      // 測試失敗時也要收掉，不然程式不會結束
const until = async (f, ms, what) => { const e = Date.now() + ms; while (Date.now() < e) { if (f()) return; await wait(20); } throw new Error('等不到：' + what); };
/** 一間房：第一個是房主。分數依序遞減，所以第二個人是預期的下一任 */
async function room(n, o = {}) {
  const net = new FakeNet({ delay: 50, jitter: 40, loss: .05, seed: 5, ...o }), P = [];
  const add = async (name = '玩家', { score = 100 - P.length * 5, store = null, version, cam = true } = {}) => {
    const tr = net.transport(), s = new Session({ name, transport: tr, store, version }); Object.assign(s, { fixedScore: score, tr0: tr, log: [], cam });
    for (const t of ['migrate', 'phase', 'error', 'end']) s.on(t, (e) => s.log.push({ t, e }));
    if (!P.length) await s.host(); else await s.join(P.find((p) => p.isHost).code);
    P.push(s); return s;
  };
  await add('房主'); for (let i = 1; i < n; i++) await add('玩家' + i);
  // 模擬大家在搓：每 33 毫秒送一次手的位置和次數
  const play = new Map(), acc = new Map();
  const timer = setInterval(() => { for (const [s, { hand, hz }] of play) { const a = (acc.get(s) ?? 0) + hz * 2 * .033, k = Math.floor(a); acc.set(s, a - k); s.input(hand, k); s.frame(); } }, 33);
  const close = () => { rooms.delete(close); clearInterval(timer); P.forEach((p) => p.leave()); }; rooms.add(close);
  return { net, P, add, close, hands: (l) => l.forEach(([hand, hz], i) => play.set(P[i], { hand, hz })), stop: (s) => play.delete(s) };
}
const kill = (s) => { s.asleep = true; s.tr0.crash(); };                                    // 突然消失
const freeze = (s) => { s.asleep = true; s.tr0.down = true; }, thaw = (s) => { s.tr0.down = false; s.asleep = false; };   // 手機凍結：沒有任何通知
const phase = (P, ph, ms = 14000) => until(() => P.every((p) => p.room?.phase === ph), ms, `${ph}（${P.map((p) => p.room?.phase)}）`);
const settled = (P, ms = 16000) => until(() => P.filter((p) => p.isHost).length === 1 && P.every((p) => !p.paused && p.room && p.room.hostId === P.find((q) => q.isHost).me && p.room.players.find((q) => q.id === p.me)?.on), ms, '接上同一個房主 ' + P.map((p) => p.st + p.me).join());

test('暱稱：去掉隱形和控制字元，太長或空白不收；HTML 只是普通文字', () => {
  assert.equal(cleanName('  小  明 '), '小 明'); assert.equal(cleanName('a\u202eb\u200bc\n'), 'abc'); assert.equal(cleanName('<b>x</b>'), '<b>x</b>');
  for (const v of ['', '   ', '一二三四五六七八九', '\u3164', null, 5, 'x'.repeat(300)]) assert.equal(cleanName(v), null);
  assert.equal(codeFromUrl('?room=012345'), '012345'); for (const v of ['', '?room=12345', '?room=<script>', '?room=1234567']) assert.equal(codeFromUrl(v), null);
});
test('QR Code：尺寸正確，定位圖案在三個角', () => {
  const m = makeQR('https://thortsui.github.io/Hand-made-fire-game/multi.html?room=123456'), n = m.length; assert.equal((n - 17) % 4, 0);
  for (const [x, y] of [[0, 0], [n - 7, 0], [0, n - 7]]) { assert.deepEqual(m[y].slice(x, x + 7), [1, 1, 1, 1, 1, 1, 1]); assert.equal(m[y + 3][x + 3], 1); assert.equal(m[y + 1][x + 1], 0); }
});

describe('連線', { concurrency: true }, () => {
  after(() => rooms.forEach((f) => f()));
  test('滿房、錯房號、版本不同、同名、沒有暱稱、踢人', async () => {
    const { net, P, add, close } = await room(8); assert.match(P[0].code, /^\d{6}$/); assert.equal(new Set(P[0].room.players.map((p) => p.color)).size, 8);
    await assert.rejects(add('多的'), (e) => e.code === 'full'); await assert.rejects(add('舊版', { version: 'old' }), (e) => e.code === 'version');
    const s = new Session({ name: 'a', transport: net.transport(), store: null }); await assert.rejects(s.join('12'), (e) => e.code === 'code'); await assert.rejects(s.join(P[0].code === '000000' ? '000001' : '000000'), (e) => e.code === 'nobody');
    await assert.rejects(new Session({ name: ' ', transport: net.transport(), store: null }).host(), (e) => e.code === 'name');
    P[7].leave(); await until(() => P[0].room.players.length === 7, 2000, '離開'); P.pop(); const x = await add('房主'); assert.equal(P[0].room.players.find((p) => p.id === x.me).name, '房主2');
    assert.equal(P[1].kick(1), false); P[0].kick(x.me); await until(() => x.st === 'idle', 2000, '被請走'); assert.equal(x.log.at(-1).e.why, 'kicked'); close();
  });
  test('鏡頭沒好不能開始；開始後所有人看到的位置、溫度、名次一致；再來一局會重置', async () => {
    const { net, P, close, hands } = await room(4, { loss: .1 }), h = P[0]; P.slice(1).forEach((p) => p.setCam(false)); await until(() => h.room.players.filter((p) => p.cam).length === 1, 2000, '鏡頭狀態');
    assert.equal(h.start(), false); assert.equal(h.log.at(-1).e.code, 'few'); assert.equal(P[1].start(), false); P.slice(1).forEach((p) => p.setCam(true)); await until(() => h.room.players.every((p) => p.cam), 2000, '鏡頭');
    hands([[.9, 2], [.1, 5], [.35, 3], [.6, 1]]); await wait(900); assert.equal(h.start(), true); await phase(P, 'play'); const b0 = net.bytes, t0 = Date.now(); await wait(4500);
    assert.deepEqual(h.sim.men.map((m) => m.id), [2, 3, 4, 1].map((i) => P[i - 1].me), '開始時依手的左右排');
    const F = P.map((p) => p.frame()); for (const f of F.slice(1)) { f.men.forEach((m, i) => { assert.equal(m.id, F[0].men[i].id); assert.ok(Math.abs(m.x - F[0].men[i].x) < .03); assert.ok(Math.abs(m.temp - F[0].men[i].temp) < 14, `${m.temp} ${F[0].men[i].temp}`); }); assert.equal(liveRank(f.men)[0].id, P[1].me); assert.ok(Math.abs(f.left - F[0].left) < .4); }
    console.log(`    4 人總流量 ${((net.bytes - b0) / (Date.now() - t0)).toFixed(1)} KB/s`);
    await phase(P, 'result'); for (const p of P) assert.deepEqual(p.room.result, h.room.result); const r = h.room.result; assert.deepEqual(r.map((m) => m.id), [P[1].me, P[2].me, P[0].me, P[3].me]); assert.ok(r[0].fire > r[1].fire && r[0].rank === 1);
    for (const p of P.slice(1, 3)) p.again(); await wait(400); assert.equal(h.room.phase, 'result', '還有人沒準備好'); P[3].again(); await until(() => P.every((p) => p.room.round === 2), 3000, '都準備好就再來一局');
    assert.ok(h.sim.rise.every((v) => v === 0)); await phase(P, 'play'); await phase(P, 'result'); assert.equal(h.again(), true); await until(() => P.every((p) => p.room.round === 3), 2000, '房主按再來一局'); close();
  });
  test('8 人、延遲 150 毫秒、掉 15%：不會誤判斷線，名次一致', async () => {
    const { P, close, hands } = await room(8, { delay: 75, jitter: 60, loss: .15 }), h = P[0]; hands(P.map((_, i) => [i / 7, 1 + i * .6])); await wait(600); h.start(); await phase(P, 'result', 16000);
    for (const p of P) { assert.deepEqual(p.room.result, h.room.result); assert.ok(!p.log.some((l) => l.t === 'migrate')); } assert.equal(h.room.result.length, 8); close();
  });
  test('有人中途離線：火熄掉、遊戲繼續、名次還在；重新連線接著玩', async () => {
    const { P, close, hands, stop } = await room(3), h = P[0]; hands([[.2, 3], [.5, 4], [.8, 5]]); await wait(500); h.start(); await phase(P, 'play'); await wait(1500); const g = P[2]; freeze(g); stop(g);
    await until(() => !h.room.players.find((p) => p.id === g.me).on, 6000, '判定離線'); await wait(900); assert.ok(h.sim.man(g.me).fire < 2); assert.equal(h.room.phase, 'play'); thaw(g);
    await phase(P, 'result'); assert.equal(h.room.result.length, 3); assert.equal(h.room.result[0].id, P[1].me); await until(() => h.room.players.find((p) => p.id === g.me)?.on, 6000, '接回來'); close();
  });
  test('自己按離開：這局的名次還在，下一局就沒有他', async () => {
    const { P, close, hands } = await room(3), h = P[0]; hands([[.2, 3], [.5, 4], [.8, 5]]); await wait(500); h.start(); await phase(P, 'play'); await wait(800); P[2].leave(); await phase(P.slice(0, 2), 'result'); assert.equal(h.room.result.length, 3); assert.equal(h.room.result.find((m) => m.name === '玩家2').on, false);
    h.again(); await phase(P.slice(0, 2), 'play'); assert.equal(h.sim.men.length, 2); assert.equal(h.room.players.length, 2); close();
  });
  test('局中才加入的人先旁觀，下一局才上場', async () => {
    const { P, add, close, hands } = await room(2), h = P[0]; hands([[.3, 3], [.7, 4]]); await wait(400); h.start(); await phase(P, 'play'); const x = await add('晚到'); await until(() => x.frame()?.men.length === 2, 2000, '看得到比賽'); assert.equal(x.room.players.find((p) => p.id === x.me).play, false);
    await phase(P, 'result'); h.again(); await phase(P, 'play'); assert.equal(h.sim.men.length, 3); close();
  });
  for (const [name, gone] of [['直接關掉', kill], ['手機凍結、沒有通知', freeze], ['按離開', (s) => s.leave()]]) test(`房主${name}：暫停後由別人接手，從原本的進度繼續`, async () => {
    const { P, close, hands, stop } = await room(4), [h, ...L] = P; hands([[.2, 3], [.4, 5], [.6, 4], [.8, 2]]); await wait(500); h.start(); await phase(P, 'play'); await wait(2500);
    const left = h.sim.left, hot = Math.max(...h.sim.rise), code = h.code; stop(h); gone(h); await until(() => L.every((p) => p.paused), 9000, '暫停'); await settled(L, 20000); const n = L.find((p) => p.isHost); assert.equal(n, L[0], '效能最好的接手'); assert.equal(n.code, code);
    assert.ok(Math.abs(n.sim.left - left) < 1.5, `${left} → ${n.sim.left}`); assert.ok(Math.max(...n.sim.rise) > hot * .8); assert.deepEqual([...new Set(L.flatMap((p) => p.log.filter((l) => l.t === 'migrate').map((l) => l.e.state)))].sort(), ['chosen', 'resumed', 'waiting']);
    await phase(L, 'result'); for (const p of L) assert.deepEqual(p.room.result, n.room.result); assert.equal(n.room.result[0].id, L[0].me);
    if (gone === freeze) { thaw(h); await until(() => h.st === 'guest' && h.room.hostId === n.me, 12000, '舊房主回來變成一般玩家'); assert.equal(P.filter((p) => p.isHost).length, 1); }
    close();
  });
  test('只有我的網路斷了：我不會變成第二個房主，恢復後接回去', async () => {
    const { P, close, hands } = await room(3), h = P[0]; hands([[.2, 3], [.5, 4], [.8, 5]]); await wait(400); h.start(); await phase(P, 'play'); P[2].tr0.down = true; await wait(5500); assert.equal(P[2].isHost, false); assert.equal(P[2].paused, true); P[2].tr0.down = false; await settled(P); assert.equal(h.isHost, true); close();
  });
  test('只剩房主一個人：斷線的人清掉，房間還在', async () => {
    const { P, close } = await room(2); kill(P[1]); await until(() => P[0].room.players.length === 1, 18000, '清掉'); assert.equal(P[0].isHost, true); assert.equal(P[0].start(), false); close();
  });
  test('亂送資料：不影響房主和別人，太多就請出去', async () => {
    const { P, close, hands } = await room(3), [h, g] = P; hands([[.2, 3], [.5, 0], [.8, 3]]); await wait(400); h.start(); await phase(P, 'play'); const w = g.wire;
    for (const m of [{ k: 'cam', v: 'x' }, { k: 'room', r: {} }, { k: 'perf', v: -5 }, { k: 'p', t: 'a' }, { k: '__proto__' }, [], 5]) w.send(JSON.stringify(m)); w.send('{{{'); w.send(new ArrayBuffer(7), true); w.send(new ArrayBuffer(9000), true); w.send('x'.repeat(5000));
    await wait(300); assert.equal(h.room.players.length, 3); assert.equal(h.sim.man(g.me).hand, .5);
    for (let i = 1; i < 40; i++) { w.send(packInput(i * 100 & 32767, .5, i * 5000), true); await wait(12); } await wait(500); assert.ok(h.sim.man(g.me).hz <= RULE.maxHz * 1.1, '灌水的次數被限制 ' + h.sim.man(g.me).hz);
    for (let i = 0; i < 60; i++) { w.send('{"k":"zzz"}'); await wait(15); } await until(() => g.st === 'idle', 3000, '請出去'); assert.ok(P[2].st === 'guest' && h.isHost); close();
  });
  test('房主送來的壞資料不收', async () => {
    const { P, close } = await room(2), [h, g] = P, s = [...h.seats.values()][0].link; for (const r of [{}, null, { ...h.R, rev: 99, players: [{ id: 1 }] }, { ...h.R, rev: 99, code: '<b>' }, { ...h.R, rev: 99, players: h.R.players.map((p) => ({ ...p, color: 77 })) }]) s.send(JSON.stringify({ k: 'room', r })); s.send(new ArrayBuffer(3)); await wait(400); assert.ok(g.R.rev < 99); assert.deepEqual(g.R.players.map((p) => p.color), [0, 1]); assert.equal(g.st, 'guest'); close();
  });
});
test('雜湊和標準 SHA-256 一致', () => assert.equal(hash('abc'), 'ba7816bf8f01cfea414140de5dae2223'));

test('房主卡頓或跑得慢：別人的畫面要跟得上，不能停住', () => {
  for (const [what, simAt, silent] of [['卡 2 秒', (t) => (t < 5000 ? t : Math.max(5000, t - 2000)), (t) => t >= 5000 && t < 7000], ['慢 25%', (t) => t * .75, () => false], ['正常', (t) => t, () => false]]) {
    const tl = new Timeline(); let back = 0, last = -1;
    for (let t = 0; t < 30000; t += 66) {
      if (!silent(t)) tl.push({ t: simAt(t) + 1 }, t + 20);
      const a = tl.at(t + 20), seen = a.b ? a.a.t + (a.b.t - a.a.t) * Math.min(1, a.k) : a.a.t; back = Math.max(back, last - seen); last = seen;
      if (t > 8000) assert.ok(simAt(t) - seen < 700, `${what}：第 ${t} 毫秒落後 ${Math.round(simAt(t) - seen)} 毫秒`);
    }
    assert.ok(back < 450, `${what}：畫面倒退 ${Math.round(back)} 毫秒`);
  }
});
