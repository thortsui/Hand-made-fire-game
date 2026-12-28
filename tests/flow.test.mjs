import test from 'node:test';
import assert from 'node:assert/strict';
import { FlowTracker, FLOW_SIZE as N } from '../js/flow.js';
import { HandTracks } from '../js/hands.js';
import { RubCounter } from '../js/counter.js';
import { makeRandom, makeHands } from '../js/sim.js';

const rows = [];

/** 畫兩半有紋理的「手」：各自平移、縮放。 */
function image({ dyL = 0, dyR = 0, sL = 1, sR = 1, dx = 0 }, random, noise = 2) {
  const tex = (u, v, k) => 120 + 45 * Math.sin(u * 7 + k) * Math.cos(v * 9 + k * 2) + 30 * Math.sin(v * 17 + u * 3 + k);
  const g = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const X = x / N - .5 - dx, Y = y / N - .5;
    const left = X < 0, s = left ? sL : sR, d = left ? dyL : dyR, ox = left ? -.25 : .25;
    const u = (X - ox) / s, v = (Y - d) / s;
    g[y * N + x] = (Math.abs(u) < .26 && Math.abs(v) < .42 ? tex(u, v, left ? 0 : 2) : 40) + (random() - .5) * noise * 2;
  }
  return g;
}

function run(make, { fps = 30, sec = 10, hands = () => [] } = {}) {
  const random = makeRandom(5), flow = new FlowTracker(), tr = new HandTracks(), c = new RubCounter();
  let last;
  for (let i = 0; i < fps * sec; i++) {
    const t = i * 1000 / fps, s = t / 1000;
    last = c.update(t, tr.update(t, hands(s, random), 16 / 9), flow.update(t, image(make(s), random)));
  }
  return { n: c.halfStrokes / 2, source: last.source };
}
const wave = (s, hz) => Math.sin(2 * Math.PI * hz * s);

const cases = [
  ['3 Hz 一大一小（深度）', (s) => ({ sL: 1 + .1 * wave(s, 3), sR: 1 - .1 * wave(s, 3) }), {}, 30, 3],
  ['3 Hz 一上一下', (s) => ({ dyL: .05 * wave(s, 3), dyR: -.05 * wave(s, 3) }), {}, 30, 3],
  ['4 Hz 一上一下', (s) => ({ dyL: .05 * wave(s, 4), dyR: -.05 * wave(s, 4) }), {}, 40, 4],
  ['靜止', () => ({}), {}, 0, 0],
  ['整體左右平移', (s) => ({ dx: .05 * wave(s, 2) }), {}, 0, 2],
  ['整體上下平移', (s) => ({ dyL: .05 * wave(s, 3), dyR: .05 * wave(s, 3) }), {}, 0, 2],
  ['整體前後移動', (s) => ({ sL: 1 + .1 * wave(s, 2), sR: 1 + .1 * wave(s, 2) }), {}, 0, 2],
  ['4 秒後手糊掉，由畫面流動接手', (s) => ({ dyL: .05 * wave(s, 3), dyR: -.05 * wave(s, 3) }),
    { hands: (s, random) => (s < 4 ? makeHands(3 * s, { random, noise: .01 }) : []) }, 30, 3],
];
for (const [name, make, o, want, tol] of cases) {
  test(`畫面流動：${name}（預期 ${want}±${tol}）`, () => {
    const { n } = run(make, o);
    rows.push({ 情境: name, 預期: want, 容許: tol, 實際: n });
    assert.ok(Math.abs(n - want) <= tol, `預期 ${want}，實際 ${n}`);
  });
}
test.after(() => console.table(rows));
