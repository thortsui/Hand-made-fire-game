import test from 'node:test';
import assert from 'node:assert/strict';
import { HandTracks, ReadyGate } from '../js/hands.js';
import { RubCounter } from '../js/counter.js';
import { makeHands, makeRandom } from '../js/sim.js';

const ASPECT = 16 / 9;
const rows = [];

/** 跑一段合成影片，回傳算到幾下。edit 可以改每格看到的手。 */
function run({ hz = 3, fps = 30, sec = 10, opts = {}, edit = (h) => h, jitterMs = 4, seed = 7 }) {
  const random = makeRandom(seed);
  const tracks = new HandTracks(), counter = new RubCounter();
  for (let i = 0; i < sec * fps; i++) {
    const t = i * 1000 / fps + (random() - .5) * 2 * jitterMs;
    const s = t / 1000;
    const o = { aspect: ASPECT, noise: .015, drift: .012, random, ...(typeof opts === 'function' ? opts(s) : opts) };
    const hands = edit(makeHands(hz ? hz * s : null, o), s, i, random);
    counter.update(1000 + t, tracks.update(1000 + t, hands, ASPECT));
  }
  return counter.halfStrokes / 2;
}

function check(name, cfg, expected, tol) {
  test(`${name}（預期 ${expected}±${tol}）`, () => {
    const got = run(cfg);
    rows.push({ 情境: name, 預期: expected, 容許: tol, 實際: got });
    assert.ok(Math.abs(got - expected) <= tol, `預期 ${expected}，實際 ${got}`);
  });
}

for (const fps of [15, 30]) for (const hz of [1, 2, 3, 4, 5]) {
  check(`${hz} Hz、${fps} fps、有雜訊`, { hz, fps }, hz * 10, Math.max(1, hz * .5));
}
check('60 fps、3 Hz', { hz: 3, fps: 60 }, 30, 1.5);
check('只有深度變化（正對鏡頭前後搓）', { opts: { dy: 0, depth: .14 } }, 30, 1.5);
check('只有上下位移', { opts: { dy: .16, depth: 0 } }, 30, 1.5);
check('幅度小（位移 0.08 手長）', { opts: { dy: .08, depth: .06 } }, 30, 2);
check('雜訊加倍', { opts: { noise: .03, drift: .024 } }, 30, 2);
check('左右標籤（陣列順序）每格亂換', { edit: (h, s, i, r) => (r() < .5 ? [h[1], h[0]] : h) }, 30, 1.5);
check('整段只看到同一隻手', { edit: (h) => [h[0]] }, 30, 2);
check('3～6 秒掉一隻手', { edit: (h, s) => (s > 3 && s < 6 ? [h[1]] : h) }, 30, 2);
check('隨機 30% 的格掉一隻手', { edit: (h, s, i, r) => (r() < .3 ? [h[i % 2]] : h) }, 30, 3);
check('隨機 20% 的格兩手都不見', { edit: (h, s, i, r) => (r() < .2 ? [] : h) }, 30, 3);
check('5 秒時兩手消失 0.3 秒', { edit: (h, s) => (s > 5 && s < 5.3 ? [] : h) }, 30, 2);
check('邊搓邊整體平移', { opts: (s) => ({ x: .5 + .12 * Math.sin(s * 3) }) }, 30, 2);

check('靜止 10 秒', { hz: 0 }, 0, 0);
check('靜止、雜訊加倍', { hz: 0, opts: { noise: .03, drift: .024 } }, 0, 1);
check('靜止、掉手閃爍', { hz: 0, edit: (h, s, i, r) => (r() < .4 ? [h[i % 2]] : h) }, 0, 1);
check('兩手一起左右平移 2 Hz', { hz: 0, opts: (s) => ({ x: .5 + .1 * Math.sin(s * 4 * Math.PI) }) }, 0, 1);
check('兩手一起上下平移 3 Hz', { hz: 0, opts: (s) => ({ y: .52 + .08 * Math.sin(s * 6 * Math.PI) }) }, 0, 1);
check('兩手一起前後移動 2 Hz', { hz: 0, opts: (s) => ({ size: .34 * (1 + .15 * Math.sin(s * 4 * Math.PI)) }) }, 0, 1);
check('沒有手', { edit: () => [] }, 0, 0);

test('就位：兩手靠近會過；分太開、太遠、沒有手不會過；合掌剩一隻手也會過', () => {
  const go = (make, sec) => {
    const tr = new HandTracks(), gate = new ReadyGate();
    for (let t = 0; t < sec * 1000; t += 33) {
      if (gate.update(t, tr.update(t, make(t), ASPECT))) return t;
    }
    return null;
  };
  const o = { aspect: ASPECT, noise: .01, random: makeRandom(3) };
  const together = go(() => makeHands(null, o), 3);
  assert.ok(together >= 450 && together < 800, `兩手 ${together}`);
  assert.equal(go(() => makeHands(null, { ...o, gap: 2 }), 5), null);
  assert.equal(go(() => makeHands(null, { ...o, size: .06 }), 5), null);
  assert.equal(go(() => [], 5), null);
  const one = go(() => [makeHands(null, o)[0]], 3);
  assert.ok(one > 1000 && one < 1600, `一隻手 ${one}`);
  const flicker = go((t) => (Math.floor(t / 100) % 3 === 0 ? [] : makeHands(null, o)), 3);
  assert.ok(flicker != null && flicker < 1200, `閃爍 ${flicker}`);
});

test.after(() => console.table(rows));
