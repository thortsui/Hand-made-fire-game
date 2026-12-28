// 搓手模型：JavaScript 的前處理、網路、計數，要和 Python（tools/rub/common.py）算出來的一樣。
// 標準答案由 tools/rub/export.py 產生，輸入是程式畫的圖樣，沒有任何照片。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { parseModel, HandsFinder, RubModel, PhaseCounter, toGray, FIND_SIZE } from '../js/rubnet.js';

const file = new URL('../models/rub.bin', import.meta.url), gold = JSON.parse(readFileSync(new URL('./rubnet.gold.json', import.meta.url)));
const raw = readFileSync(file), nets = parseModel(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
const small = Buffer.from(gold.small, 'base64');

/** 32×32×3 的圖樣放大 4 倍成 128×128 RGBA */
function frame(t) {
  const out = new Uint8ClampedArray(128 * 128 * 4);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const s = (t * 1024 + (y >> 2) * 32 + (x >> 2)) * 3, d = (y * 128 + x) * 4;
    out[d] = small[s]; out[d + 1] = small[s + 1]; out[d + 2] = small[s + 2]; out[d + 3] = 255;
  }
  return out;
}
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}：JS ${a}、Python ${b}`);

test('模型檔小於 1 MB', () => assert.ok(statSync(file).size < 1e6, `${statSync(file).size}`));

test('前處理、網路輸出、計數和 Python 一致', () => {
  const m = new RubModel(nets.rub), c = new PhaseCounter(); let at = 0, worst = 0;
  for (let t = 0; t < gold.T; t++) {
    if (t) at += gold.dt[t] * 1000;
    const g = toGray(frame(t));
    if (t === 0) for (let i = 0; i < 128; i++) near(g[i], gold.gray0[i], .01, '灰階');
    const o = m.step(at, g.slice(), gold.cut.includes(t));
    if (t === 5) for (let ch = 0; ch < 2; ch++) for (let i = 0; i < 8; i++) near(m.input[(30 * 64 + i) * 2 + ch], gold.input5[ch * 8 + i], .002, '輸入');
    for (const [a, b] of [[o.p, gold.p[t]], [o.sin, gold.phase[t * 2]], [o.cos, gold.phase[t * 2 + 1]], [o.rate, gold.rate[t]]]) { worst = Math.max(worst, Math.abs(a - b)); near(a, b, .003, `第 ${t} 格輸出`); }
    c.push(o); near(c.total, gold.total[t], .003, `第 ${t} 格累計`);
  }
  console.log(`最大差距 ${worst.toExponential(1)}`);
});

test('找手網路和 Python 一致', () => {
  const [r] = new HandsFinder(nets.find).find(frame(0).subarray(0, FIND_SIZE * 96 * 4), FIND_SIZE, 96);
  for (const k of ['score', 'x', 'y', 'size']) near(r[k], gold.find[k], .003, k);
});

/** 用假的網路輸出測計數規則 */
function count({ hz = 3, fps = 30, sec = 10, p = () => .95, noise = 0, size = () => 1, resume = false }) {
  const c = new PhaseCounter(); let s = 1; const r = () => (s = (s * 16807) % 2147483647) / 2147483647 - .5;
  for (let i = 0; i < sec * fps; i++) {
    const k = size(i / fps), q = 2 * Math.PI * (hz * i / fps + .2 + noise * r()), o = { p: p(i / fps), sin: k * Math.sin(q), cos: k * Math.cos(q), rate: hz * (1 + 2 * noise * r()), dt: 1 / fps };
    if (resume && i === fps) c.zero();
    c.push(o);
  }
  return c.total;
}
for (const fps of [15, 30, 60]) for (const hz of [1, 3, 5]) test(`計數：${hz} Hz、${fps} fps、有雜訊`, () => near(count({ hz, fps, noise: .1 }), hz * 10, .8, '次數'));
test('計數：沒有在搓就是 0', () => assert.equal(count({ p: () => .02, size: () => .25 }), 0));
test('計數：中間停 3 秒不算', () => near(count({ p: (t) => (t > 4 && t < 7 ? .05 : .95), size: (t) => (t > 4 && t < 7 ? .1 : 1) }), 21, 1.2, '次數'));
test('計數：機率在門檻之間抖動不會中斷', () => near(count({ p: (t) => (Math.sin(t * 40) > 0 ? .9 : .3) }), 30, 1, '次數'));
test('計數：機率很低但相位很穩（真人影像常見），照樣算', () => near(count({ p: () => .03 }), 30, 2.2, '次數'));
test('計數：開始前就在搓，不多算', () => near(count({ resume: true }), 27, .3, '次數'));
