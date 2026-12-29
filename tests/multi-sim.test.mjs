// 多人規則：溫度場、火力、推擠、計時、勝負、快照。純邏輯，不連網。
import test from 'node:test';
import assert from 'node:assert/strict';
import { RULE as R } from '../js/multi/config.js';
import { Sim, DT, falloff, heatAt, cool, riseAt, tempAt, firePower, separate, follow, rank, unpack, packInput, unpackInput } from '../js/multi/sim.js';
import { makeRandom } from '../js/sim.js';

const near = (a, b, e = 1e-6, m = '') => assert.ok(Math.abs(a - b) <= e, `${m} ${a} 應該是 ${b}`);
const field = () => new Float64Array(R.cells + 1);
/** 跑 seconds 秒。who：{id: {hand, hz}}，hand、hz 可以是時間的函式 */
function run(s, seconds, who, each) {
  const total = (s.total ??= {}), val = (v, t) => (typeof v === 'function' ? v(t) : v);
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    for (const [id, w] of Object.entries(who)) { total[id] = (total[id] ?? 0) + (val(w.hz, s.t / 1000) ?? 0) * 2 * DT; s.input(+id, val(w.hand, s.t / 1000) ?? null, Math.floor(total[id] + 1e-9) & 65535); }
    s.step(); each?.(s);
  }
  return s;
}
const start = (hands, who = {}) => { const s = new Sim(hands.map((hand, i) => ({ id: i + 1, hand })), 1, makeRandom(3)); run(s, R.countdown + DT, Object.keys(who).length ? who : Object.fromEntries(hands.map((hand, i) => [i + 1, { hand, hz: 0 }]))); assert.equal(s.phase, 'play'); return s; };
const spaced = (s) => { for (let i = 1; i < s.men.length; i++) assert.ok(s.men[i].x - s.men[i - 1].x >= R.width - 1e-9, '重疊或穿過'); assert.ok(s.men[0].x >= R.width / 2 - 1e-9 && s.men.at(-1).x <= 1 - R.width / 2 + 1e-9, '超出樹幹'); };

test('熱的分布：2/3 處是一半、邊緣是 0、離越遠越少', () => {
  assert.equal(falloff(0), 1); near(falloff(2 / 3), .5); assert.equal(falloff(1), 0); assert.equal(falloff(1.5), 0);
  for (let r = 0; r < 1; r += .05) assert.ok(falloff(r + .05) < falloff(r));
});
test('在正中央一直鑽：2/3 的位置升溫是中心的一半，兩端還是 25°C', () => {
  const s = start([.5]); run(s, 20, { 1: { hand: .5, hz: 4 } });
  const c = riseAt(s.rise, .5); assert.ok(c > 100);
  for (const side of [-1, 1]) near(riseAt(s.rise, .5 + side * R.heatRadius * 2 / 3) / c, .5, .004);
  near(tempAt(s.rise, 0), 25, 1e-9); near(tempAt(s.rise, 1), 25, 1e-9);
});
test('最左邊鑽到 200°C，移到最右邊還是 25°C；溫度留在原地', () => {
  const s = start([0]); assert.ok(s.men[0].x < .06);
  let n = 0; while (tempAt(s.rise, s.men[0].x) < 200 && n++ < 40) run(s, .5, { 1: { hand: 0, hz: 4 } });
  const left = tempAt(s.rise, s.men[0].x); assert.ok(left >= 200 && left < 215);
  run(s, 2.2, { 1: { hand: 1, hz: 0 } });
  assert.ok(s.men[0].x > .94); near(tempAt(s.rise, s.men[0].x), 25, 1e-9); assert.equal(s.men[0].fire, 0);
  assert.ok(tempAt(s.rise, .05) > 160, '原本的位置還是熱的');
});
test('多人的熱會疊加；同一點兩個人是兩倍', () => {
  const a = field(), b = field(), both = field();
  heatAt(a, .3, 10); heatAt(b, .6, 20); heatAt(both, .3, 10); heatAt(both, .6, 20);
  for (let i = 0; i < a.length; i++) near(both[i], a[i] + b[i]);
});
test('沒人鑽會慢慢降溫，不會低於室溫；溫度有上限', () => {
  const f = field(); for (let i = 0; i < 1000; i++) heatAt(f, .5, 10);
  assert.equal(tempAt(f, .5), R.maxTemp); assert.ok(f.every((v) => v <= R.maxTemp - R.ambient));
  const was = riseAt(f, .5); for (let i = 0; i < 600; i++) cool(f, DT);
  near(riseAt(f, .5), was * Math.exp(-R.cool * 10), 1e-6); for (let i = 0; i < 60000; i++) cool(f, DT);
  assert.ok(tempAt(f, .5) >= 25 && tempAt(f, .5) < 25.01);
});
test('火力：熱和速度缺一不可；同樣條件搓得快的人火大', () => {
  assert.equal(firePower(300, 0), 0); assert.equal(firePower(0, 5), 0); near(firePower(R.refRise, R.refHz), 100);
  const s = start([.3, .7]); let ahead = 0, n = 0;       // 左右對稱，只有速度不同
  run(s, 20, { 1: { hand: .3, hz: 3 }, 2: { hand: .7, hz: 4 } }, () => { if (s.t > 6000) { n++; if (s.men[1].fire > s.men[0].fire) ahead++; } });
  assert.ok(ahead / n > .99, `${ahead}/${n}`); assert.ok(s.men[1].fire > s.men[0].fire * 1.3);
});
test('速度比位置重要：八人一排，最邊邊快三成就贏；一樣快時熱的地方仍有優勢', () => {
  const play = (edge) => { const x = Array.from({ length: 8 }, (_, i) => .06 + i * .88 / 7), who = Object.fromEntries(x.map((hand, i) => [i + 1, { hand, hz: i ? 3 : edge }])); const s = start(x, who); run(s, R.time + 1, who); assert.equal(s.phase, 'end'); return s.ranking(); };
  assert.equal(play(3.9)[0].id, 1);
  const same = play(3); assert.ok(same[0].id === 4 || same[0].id === 5, '中間的人'); assert.ok(same.find((m) => m.id === 1).fire > same[0].fire * .6);
});
test('站在別人的熱點上不搓，火是 0', () => {
  const s = start([.45, .55]); run(s, 15, { 1: { hand: .45, hz: 5 }, 2: { hand: .55, hz: 0 } });
  assert.ok(tempAt(s.rise, s.men[1].x) > 150); assert.equal(s.men[1].fire, 0);
});
test('停手後火很快變小，溫度留著', () => {
  const s = start([.5]); run(s, 15, { 1: { hand: .5, hz: 4 } }); const f = s.men[0].fire, t = tempAt(s.rise, .5);
  run(s, 1.5, { 1: { hand: .5, hz: 0 } }); assert.ok(s.men[0].fire < f * .2, `${f} → ${s.men[0].fire}`); assert.ok(tempAt(s.rise, .5) > t * .85);
});
test('人手做不到的速度會被限制', () => {
  const s = start([.5]); run(s, 10, { 1: { hand: .5, hz: 200 } }); assert.ok(s.men[0].hz <= R.maxHz * 1.1, String(s.men[0].hz)); assert.ok(s.men[0].strokes <= R.maxHz * 2 * 10 + R.burst);
});

test('推擠：往右、往左都推得動，沒有重疊', () => {
  for (const dir of [1, -1]) {
    const a = dir > 0 ? .3 : .7, b = .5, s = start([a, b].sort()), me = dir > 0 ? 1 : 2, other = 3 - me, x0 = s.man(other).x;
    run(s, 1.5, { [me]: { hand: .5 + dir * .1, hz: 4 }, [other]: { hand: .5, hz: 0 } }, spaced);
    assert.ok((s.man(other).x - x0) * dir > .1, `推了 ${s.man(other).x - x0}`); near(s.man(me).x, .5 + dir * .1, .02);
  }
});
test('推擠：搓得快的人推力大；一樣快就僵持', () => {
  const push = (h1, h2) => { const s = start([.4, .6], { 1: { hand: .4, hz: 0 }, 2: { hand: .6, hz: 0 } }); run(s, 2, { 1: { hand: .4, hz: h1 }, 2: { hand: .6, hz: h2 } }); run(s, 1.5, { 1: { hand: .8, hz: h1 }, 2: { hand: .2, hz: h2 } }, spaced); return (s.men[0].x + s.men[1].x) / 2; };
  assert.ok(push(5, 1) > .56); assert.ok(push(1, 5) < .44); near(push(3, 3), .5, .02);
});
test('推擠：三人連鎖，推第一個會帶動後面兩個', () => {
  const s = start([.3, .45, .57]), x = s.men.map((m) => m.x); run(s, 2.5, { 1: { hand: .6, hz: 5 }, 2: { hand: .45, hz: 0 }, 3: { hand: .57, hz: 0 } }, spaced);
  near(s.men[0].x, .6, .02); assert.ok(s.men[1].x > x[1] + .15 && s.men[2].x > x[2] + .15);
});
test('推擠：靠在邊邊的人不會被推出去，推的人停在旁邊', () => {
  const s = start([.6, 1]); run(s, 3, { 1: { hand: 1, hz: 5 }, 2: { hand: 1, hz: 0 } }, spaced); near(s.men[1].x, .95, .001); near(s.men[0].x, .85, .001);
  const q = start([0, .4]); run(q, 3, { 1: { hand: 0, hz: 0 }, 2: { hand: 0, hz: 5 } }, spaced); near(q.men[0].x, .05, .001); near(q.men[1].x, .15, .001);
});
test('被推開後手沒動：不會彈回去；之後手一動就跟著走，兩端都到得了', () => {
  const s = start([.3, .5]); run(s, 1.5, { 1: { hand: .55, hz: 4 }, 2: { hand: .5, hz: 0 } }); const x = s.men[1].x; assert.ok(x > .62);
  run(s, 1.5, { 1: { hand: .1, hz: 0 }, 2: { hand: .5, hz: 0 } }); near(s.men[1].x, x, .02, '推的人走掉之後');
  run(s, .5, { 1: { hand: .1, hz: 0 }, 2: { hand: .56, hz: 0 } }); assert.ok(s.men[1].x > x + .02, '手往右就往右');
  run(s, 2, { 1: { hand: .1, hz: 0 }, 2: { hand: 1, hz: 0 } }); near(s.men[1].x, .95, .001);
  run(s, 2.5, { 1: { hand: 0, hz: 0 }, 2: { hand: .1, hz: 0 } }); near(s.men[1].x, .15, .01, '手回到左邊也到得了');
});
test('換算手的移動：到底就到底、沒動就不動、方向一致', () => {
  for (const [t, h] of [[.8, .3], [.2, .7], [.5, .5]]) { near(follow(t, h, 1), 1); near(follow(t, h, 0), 0); assert.equal(follow(t, h, h), t); assert.ok(follow(t, h, h + .05) > t && follow(t, h, h - .05) < t); }
  assert.equal(follow(.4, 1, 1), .4);
});
test('推擠：八個人亂推一分鐘，順序不變、不重疊、不瞬移', () => {
  const rnd = makeRandom(11), hands = Array.from({ length: 8 }, () => rnd()), s = start(hands), order = s.men.map((m) => m.id).join(), aim = {}; let last = s.men.map((m) => m.x), most = 0;
  for (let k = 0; k < 40; k++) {
    for (let i = 1; i <= 8; i++) aim[i] = { hand: rnd() < .1 ? null : rnd() < .2 ? Math.round(rnd()) : rnd(), hz: rnd() * 6 };
    run(s, 1, aim, () => { spaced(s); s.men.forEach((m, i) => { most = Math.max(most, Math.abs(m.x - last[i])); }); last = s.men.map((m) => m.x); });
  }
  assert.equal(s.men.map((m) => m.id).join(), order); assert.ok(most <= R.speed * DT + 1e-9, `一格最多 ${most}`); assert.ok(s.men.every((m) => Number.isFinite(m.x + m.fire + m.hz)));
});
test('separate：全部擠在同一點、推力差很多，總寬度剛好塞滿都沒問題', () => {
  const at = separate(Array(8).fill(.5), [1, 5, 1, 1, 1, 1, 1, .35]); for (let i = 1; i < 8; i++) near(at[i] - at[i - 1], .1); assert.ok(at[0] >= .05 - 1e-9 && at[7] <= .95 + 1e-9);
  near(separate(Array(10).fill(1), Array(10).fill(1))[0], .05);
});

test('倒數 3 秒，接著剛好 45 秒，結束後不再變動', () => {
  const s = new Sim([{ id: 1, hand: .3 }, { id: 2, hand: .7 }]); let n = 0; while (s.phase === 'countdown') { s.input(1, .3, n); s.step(); n++; }
  near(n * DT, 3, .02); assert.equal(s.man(1).strokes, 0, '倒數時搓的不算'); let k = 0; while (s.phase === 'play') { s.step(); k++; } near(k * DT, 45, .02);
  const b = s.pack(); s.step(); assert.deepEqual(s.pack(), b); assert.equal(s.left, 0);
});
test('勝負：看最後一秒的平均，最後一格抖一下不影響；前面領先不算', () => {
  const s = start([.3, .7]); run(s, 43.5, { 1: { hand: .3, hz: 5 }, 2: { hand: .7, hz: 3 } }); assert.ok(s.men[0].fire > s.men[1].fire);
  run(s, 2, { 1: { hand: .3, hz: 0 }, 2: { hand: .7, hz: 3 } }); assert.equal(s.phase, 'end');
  const r = s.ranking(); assert.equal(r[0].id, 2); assert.equal(r[0].rank, 1); assert.equal(r[1].rank, 2); assert.ok(s.men[0].avg > s.men[0].fire, '平均包含停手前的火');
});
test('並列：四捨五入後一樣就同名次，下一名跳過；都沒有火就沒有人贏', () => {
  assert.deepEqual(rank([{ id: 1, fire: 10.04 }, { id: 2, fire: 50 }, { id: 3, fire: 10.01 }, { id: 4, fire: 1 }]).map((m) => [m.id, m.rank]), [[2, 1], [1, 2], [3, 2], [4, 4]]);
  assert.deepEqual(rank([{ id: 1, fire: 0 }, { id: 2, fire: .04 }]).map((m) => m.rank), [0, 0]); assert.deepEqual(rank([]), []);
  const s = start([.3, .7]); run(s, 45, { 1: { hand: .3, hz: 4 }, 2: { hand: .7, hz: 4 } }); assert.deepEqual(s.ranking().map((m) => m.rank), [1, 1], '完全對稱的兩個人並列');
});
test('離線：火熄掉、木棍留著但一推就開，遊戲繼續；名次還在', () => {
  const s = start([.3, .5]); run(s, 10, { 1: { hand: .3, hz: 4 }, 2: { hand: .5, hz: 4 } }); s.setOnline(2, false); run(s, 3, { 1: { hand: .55, hz: 4 } }, spaced);
  assert.ok(s.man(2).fire < 1); near(s.man(1).x, .55, .03); assert.equal(s.ranking().length, 2);
  s.setOnline(2, true); s.input(2, .9, 5000); const n = s.man(2).strokes; s.step(); assert.equal(s.man(2).strokes, n, '重新連線不會把累計值一次算進來');
});
test('累計次數：掉封包、亂序、超過 65535 循環都算對', () => {
  const s = start([.5]); s.input(1, .5, 65534); s.man(1).due = 0; s.step(); const n = s.man(1).strokes; s.input(1, .5, 2); s.step(); assert.equal(s.man(1).strokes - n, 4);
});

test('快照：打包再解開，數值幾乎一樣；接著算不會跳', () => {
  const s = start([.2, .5, .8]); run(s, 20, { 1: { hand: .25, hz: 3 }, 2: { hand: .6, hz: 5 }, 3: { hand: .7, hz: 2 } }); s.setOnline(3, false);
  const u = unpack(s.pack()), q = Sim.load(u); assert.ok(s.pack().byteLength < 200, String(s.pack().byteLength));
  near(u.left, s.left, .001); s.men.forEach((m, i) => { near(u.men[i].x, m.x, 1e-4); near(u.men[i].fire, m.fire, .01); assert.equal(u.men[i].on, m.on); }); s.rise.forEach((v, i) => near(u.rise[i], v, .01));
  for (let i = 0; i < 6; i++) { s.step(); q.step(); } s.men.forEach((m, i) => near(q.men[i].fire, m.fire, 6)); while (q.phase === 'play') q.step(); assert.equal(q.ranking().length, 3);
});
test('壞資料：長度、數值不對的快照和輸入都拒絕', () => {
  const good = start([.2, .8]).pack(); for (const b of [null, 'x', new ArrayBuffer(0), new ArrayBuffer(9), good.slice(0, -1), new Uint8Array(good)]) assert.equal(unpack(b), null);
  const bad = good.slice(0); new DataView(bad).setUint8(3, 200); assert.equal(unpack(bad), null); const p = good.slice(0); new DataView(p).setUint8(2, 9); assert.equal(unpack(p), null);
  assert.deepEqual(unpackInput(packInput(70000, .25, 65537)), { seq: 4464, hand: .25, strokes: 1 }); assert.equal(unpackInput(packInput(1, null, 0)).hand, null); assert.equal(unpackInput(packInput(1, 9, 0)).hand, 1);
  const h = packInput(1, .5, 1); new DataView(h).setUint16(3, 20000); assert.equal(unpackInput(h), null); assert.equal(unpackInput(new ArrayBuffer(6)), null); assert.equal(unpackInput('abc'), null);
  const s = start([.5]); s.input(99, .5, 3); s.step();
});
