import test from 'node:test';
import assert from 'node:assert/strict';
import { Game, Phase } from '../js/game.js';
import { GAME } from '../js/config.js';
import { HandTracks, ReadyGate } from '../js/hands.js';
import { RubCounter } from '../js/counter.js';
import { makeHands, makeRandom } from '../js/sim.js';

/** 直接餵單向次數。strokesAt(秒) 回傳累計單向次數。 */
function play(game, strokesAt, { from = 0, fps = 30, until = 10.2 } = {}) {
  let now = from; const step = 1000 / fps;
  game.update(now, { ready: true, handsSeen: true });
  assert.equal(game.phase, Phase.Countdown);
  const zero = now;
  while (game.phase === Phase.Countdown) { now += step; game.update(now, { handsSeen: true }); }
  assert.ok(Math.abs(now - zero - 3000) < 70, '倒數 3 秒');
  let done = 0; const start = now; const temps = [];
  while (now - start < until * 1000 && game.phase === Phase.Playing) {
    now += step;
    const total = Math.floor(strokesAt((now - start) / 1000));
    game.update(now, { handsSeen: true, halfStrokes: total - done });
    done = total; temps.push(game.heat);
  }
  return { now, temps };
}

test('10 秒 30 個來回（60 個單向）會起火', () => {
  const g = new Game(); play(g, (s) => s * 6);
  assert.equal(g.phase, Phase.Success);
  assert.ok(g.result.seconds > 9 && g.result.seconds <= 10, `${g.result.seconds} 秒`);
  assert.ok(Math.abs(g.remainingMs(99999) - (10 - g.result.seconds) * 1000) < 1);
  assert.ok(g.rounds >= 28 && g.rounds <= 30, `${g.rounds} 下`);
});
test('5 Hz 約 6 秒起火', () => {
  const g = new Game(); play(g, (s) => s * 10);
  assert.equal(g.phase, Phase.Success);
  assert.ok(g.result.seconds > 5.5 && g.result.seconds < 6.2);
});
for (const hz of [1, 2, 2.6]) test(`太慢（${hz} Hz）會失敗`, () => {
  const g = new Game(); play(g, (s) => s * hz * 2);
  assert.equal(g.phase, Phase.Fail);
  assert.ok(Math.abs(g.result.rounds - hz * 10) <= 1);
  assert.equal(g.remainingMs(99999), 0);
  const hot = g.result.heat; g.update(g.since + 5000);
  assert.equal(g.heat, 0); assert.equal(g.result.heat, hot);   // 雨澆熄，但結果保留當時的溫度
});
test('完全不動會失敗，次數 0', () => {
  const g = new Game(); play(g, () => 0);
  assert.equal(g.phase, Phase.Fail); assert.equal(g.rounds, 0); assert.equal(g.heat, 0);
});
test('停下來溫度下降，且不會低於 0', () => {
  const g = new Game(); const { temps } = play(g, (s) => Math.min(s, 3) * 7);
  const peak = Math.max(...temps);
  assert.ok(peak > .3); assert.equal(temps.at(-1), 0); assert.equal(g.phase, Phase.Fail);
  const at5 = temps[5 * 30]; assert.ok(at5 < peak - .15, `${peak} → ${at5}`);
});
test('降溫量不受更新頻率影響', () => {
  const end = [15, 60].map((fps) => {
    const g = new Game(); return play(g, (s) => Math.min(s, 3) * 8, { fps, until: 5 }).temps.at(-1);
  });
  assert.ok(Math.abs(end[0] - end[1]) < .03, end.join(' / '));
});
test('倒數時手離開會取消', () => {
  const g = new Game(); g.update(0, { ready: true, handsSeen: true });
  assert.equal(g.update(500, { handsSeen: true }), null);
  assert.equal(g.update(1000), null);
  assert.equal(g.update(1500), 'cancel'); assert.equal(g.phase, Phase.Waiting);
});
test('重試會完整重置，最佳紀錄保留', () => {
  const g = new Game(); const { now } = play(g, (s) => s * 8);
  assert.equal(g.phase, Phase.Success); assert.equal(g.result.record, true);
  const best = g.best;
  g.reset(now + 5000);
  assert.deepEqual([g.phase, g.halfStrokes, g.heat, g.result, g.remainingMs(now + 6000)],
    [Phase.Waiting, 0, 0, null, GAME.roundMs]);
  assert.equal(g.best, best);
  play(g, (s) => s * 6.4, { from: now + 7000 });
  assert.equal(g.phase, Phase.Success); assert.equal(g.result.record, false); assert.equal(g.best, best);
});
test('時間到之後才來的次數不算', () => {
  const g = new Game(); g.update(0, { ready: true }); g.update(3000, { handsSeen: true }); 
  for (let t = 3100; t < 13000; t += 100) g.update(t, { handsSeen: true });
  g.update(13001, { halfStrokes: 99 });
  assert.equal(g.phase, Phase.Fail); assert.equal(g.rounds, 0);
});

// 從 landmarks 到結果，整條線一起測
for (const [hz, fps, want] of [[3.2, 30, 'success'], [3.2, 15, 'success'], [4.5, 30, 'success'], [2, 30, 'fail'], [2.6, 15, 'fail']]) {
  test(`整條線：${hz} Hz、${fps} fps → ${want}`, () => {
    const random = makeRandom(11), tr = new HandTracks(), gate = new ReadyGate(), c = new RubCounter(), g = new Game();
    let start = null;
    for (let i = 0; i < 20 * fps && g.phase !== 'success' && g.phase !== 'fail'; i++) {
      const t = i * 1000 / fps;
      const f = tr.update(t, makeHands(start == null ? null : hz * (t - start) / 1000, { noise: .015, drift: .012, random }), 16 / 9);
      const added = g.phase === 'playing' ? c.update(t, f).added : 0;
      if (g.update(t, { ready: gate.update(t, f), handsSeen: f.seen > 0, halfStrokes: added }) === 'start') { start = t; c.reset(); }
    }
    assert.equal(g.phase, want, `${g.rounds} 下、溫度 ${g.heat.toFixed(2)}`);
  });
}
