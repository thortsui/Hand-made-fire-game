// 重播 run.mjs 存下的逐格紀錄，只重跑追蹤與計數（不用瀏覽器）。調參數用。
// OUT=<紀錄資料夾> node tests/hands3d/replay.mjs tune [-v]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HandTracks } from '../../js/hands.js';
import { RubCounter } from '../../js/counter.js';
import { FlowTracker } from '../../js/flow.js';

const set = process.argv[2] ?? 'tune', verbose = process.argv.includes('-v'), rows = [];
for (const f of readdirSync(process.env.OUT).filter((n) => n.startsWith(set + '-') && n.endsWith('.json')).sort()) {
  const r = JSON.parse(readFileSync(join(process.env.OUT, f)));
  const tr = new HandTracks(), c = new RubCounter(), fl = new FlowTracker();
  const use = {}, log = [];
  for (const q of r.frames) {
    const hands = q.h.map((a) => Array.from({ length: 21 }, (_, i) => ({ x: a[i * 2], y: a[i * 2 + 1], z: 0 })));
    const frame = tr.update(q.t, hands, 1280 / 720);
    if (q.rb) fl.rebase();
    if (!q.c) continue;
    const flow = q.g ? fl.update(q.t, new Float32Array(Buffer.from(q.g, 'base64'))) : null;
    const s = c.update(q.t, frame, flow);
    use[s.source] = (use[s.source] ?? 0) + 1;
    log.push({ res: fl.residual, one: c.one.amplitude, two: c.two.amplitude, flow: c.flow.amplitude, single: !!frame.single });
  }
  const med = (k) => { const a = log.map((l) => l[k]).sort((x, y) => x - y); return +a[a.length >> 1].toFixed(4); };
  rows.push({ 情境: r.name, 實際: +r.truth.toFixed(1), 算到: c.halfStrokes / 2, 誤差: +(c.halfStrokes / 2 - r.truth).toFixed(1), 來源: JSON.stringify(use),
    ...(verbose ? { 殘差: med('res'), 單手: med('one'), 單手9成: +log.map((l) => l.one).sort((a, b) => a - b)[Math.floor(log.length * 0.9)].toFixed(2), 單手1成: +log.map((l) => l.one).sort((a, b) => a - b)[Math.floor(log.length * 0.1)].toFixed(2), 振幅: med('flow'), 最大: +Math.max(...log.map((l) => l.flow)).toFixed(3), evOne: c.one.events.length, evFlow: c.flow.events.length } : {}) });
}
console.table(rows);
