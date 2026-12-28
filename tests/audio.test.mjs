import test from 'node:test';
import assert from 'node:assert/strict';
import { Sound, MUTE_KEY, rubLevel, limitCurve } from '../js/audio.js';
import { Game } from '../js/game.js';

/** 假的 AudioContext：只記錄節點有沒有接上、開始、結束 */
function fakeContext(state = 'running') {
  const param = () => ({ value: 0, setValueAtTime(v) { this.value = v; }, linearRampToValueAtTime(v) { this.value = v; },
    exponentialRampToValueAtTime(v) { this.value = v; }, setTargetAtTime(v) { this.target ??= []; this.target.push(v); }, cancelScheduledValues() { this.target = []; } });
  const c = {
    state, currentTime: 0, sampleRate: 8000, destination: {}, nodes: [],
    resume() { c.set('running'); return Promise.resolve(); }, suspend() { c.set('suspended'); return Promise.resolve(); }, close() { c.state = 'closed'; return Promise.resolve(); },
    set(s) { if (c.state !== s) { c.state = s; c.onstatechange?.(); } },
    createBuffer: (_, n) => { const d = new Float32Array(n); return { getChannelData: () => d }; },
  };
  const node = (kind) => () => {
    const n = { kind, live: true, gain: param(), frequency: param(), Q: param(), playbackRate: param(),
      connect(to) { return to; }, disconnect() { n.live = false; }, start() { n.started = true; }, stop(t) { n.stopAt = t ?? c.currentTime; } };
    c.nodes.push(n); return n;
  };
  for (const k of ['Gain', 'BiquadFilter', 'Oscillator', 'BufferSource', 'WaveShaper']) c[`create${k}`] = node(k);
  c.finish = () => { for (const n of c.nodes) if (n.started && n.stopAt != null) n.onended?.(); };
  return c;
}
const memory = (init = {}) => ({ data: { ...init }, getItem(k) { return this.data[k] ?? null; }, setItem(k, v) { this.data[k] = v; } });
function setup({ state, store = memory() } = {}) {
  const ctx = fakeContext(state);
  const sound = new Sound({ createContext: () => ctx, storage: () => store });
  sound.unlock();
  return { ctx, sound, store };
}
const spy = (sound, names) => { const log = []; for (const n of names) sound[n] = (...a) => log.push([n, ...a].join(' ')); return log; };

test('遊戲事件對應到正確的聲音，倒數每個數字只響一次', () => {
  const { sound } = setup(), g = new Game();
  const log = spy(sound, ['tick', 'go', 'startRub', 'stopRub', 'ignite', 'rain']);
  const run = (until, input, from = 0) => { for (let t = from; t <= until; t += 20) sound.follow(g, t, g.update(t, input)); };
  run(3000, { ready: true, handsSeen: true });
  assert.deepEqual(log, ['tick 3', 'tick 2', 'tick 1', 'go', 'startRub']);
  log.length = 0; run(9000, { handsSeen: true, halfStrokes: 1 }, 3020);
  assert.deepEqual(log, ['stopRub', 'ignite']);
  log.length = 0; g.reset(0); run(13100, { ready: true, handsSeen: true });
  assert.deepEqual(log.slice(-2), ['stopRub', 'rain 0']);
});
test('倒數取消後重來，會再從 3 開始響', () => {
  const { sound } = setup(), g = new Game(), log = spy(sound, ['tick']);
  sound.follow(g, 0, g.update(0, { ready: true, handsSeen: true }));
  sound.follow(g, 1000, g.update(1000, {}));     // 手離開超過 0.9 秒
  sound.follow(g, 1020, g.update(1020, { ready: true, handsSeen: true }));
  assert.deepEqual(log, ['tick 3', 'tick 3']);
});
test('搓木聲大小跟速度，與影格率無關；慢到幾乎不動就沒聲音', () => {
  assert.equal(rubLevel(0, 33), 0); assert.equal(rubLevel(.01, 33), 0);
  assert.ok(rubLevel(.12, 33) > rubLevel(.06, 33) && rubLevel(.06, 33) > 0);
  assert.equal(rubLevel(-.12, 33), rubLevel(.12, 33));
  assert.ok(Math.abs(rubLevel(.08, 33) - rubLevel(.16, 66)) < 1e-9);
  assert.equal(rubLevel(9, 33), 1);
});
test('沒有採計到搓動就不出聲；停手後很快停', () => {
  const { sound } = setup(); sound.startRub();
  const loud = () => sound.rubbing.gain.gain.target[0];
  sound.rub({ added: 0, spin: .12 }, 1000, 0); assert.equal(loud(), 0);
  sound.rub({ added: 1, spin: .12 }, 1033, 0); assert.ok(loud() > .3);
  for (let t = 1066; t < 1170; t += 33) sound.rub({ added: 0, spin: -.12 }, t, 0);
  sound.rub({ added: 1, spin: .12 }, 1172, 0); assert.ok(loud() > .3);
  for (let t = 1205; t < 1440; t += 33) sound.rub({ added: 0, spin: .12 }, t, 0);
  sound.rub({ added: 0, spin: .12 }, 1470, 0); assert.equal(loud(), 0);
  assert.equal(sound.rubbing.gain.gain.target.at(-1), 0, '影像停住時會自己收掉');
});
test('換方向時音色不同，溫度高時更亮', () => {
  const { sound } = setup(); sound.startRub(); sound.rub({ added: 0, spin: 0 }, 0, 0);
  const tone = (spin, heat) => { sound.rub({ added: 1, spin }, sound.rubT + 33, heat); return sound.rubbing.tone.frequency.target[0]; };
  assert.notEqual(tone(.12, 0), tone(-.12, 0)); assert.ok(tone(.12, .9) > tone(.12, 0));
});
test('靜音：音量到 0、設定存起來、下次開啟仍然靜音', () => {
  const { sound, store } = setup();
  assert.equal(sound.muted, false); assert.equal(sound.master.gain.value, 1);
  sound.setMuted(true); assert.equal(sound.master.gain.value, 0); assert.equal(store.data[MUTE_KEY], '1');
  assert.equal(setup({ store }).sound.master.gain.value, 0);
  sound.setMuted(false); assert.equal(sound.master.gain.value, 1); assert.equal(setup({ store }).sound.muted, false);
});
test('localStorage 不能用時，靜音照常切換', () => {
  for (const storage of [() => { throw new Error('擋住'); }, () => ({ getItem() { throw new Error(); }, setItem() { throw new Error(); } })]) {
    const s = new Sound({ createContext: () => fakeContext(), storage }); s.unlock();
    s.setMuted(true); assert.equal(s.muted, true); assert.equal(s.master.gain.value, 0);
  }
});
test('短音結束後節點全部釋放；silence 會停掉循環音', () => {
  const { sound, ctx } = setup(), fixed = 2;     // bus、master 一直都在
  const alive = () => ctx.nodes.filter((n) => n.live).length;
  sound.tick(3); sound.go(); sound.crackle(.2); assert.ok(alive() > fixed);
  for (const n of ctx.nodes) if (n.kind === 'BufferSource' && n.started) n.stopAt ??= 0;   // 不循環的素材播完會自己結束
  ctx.finish(); assert.equal(sound.voices.size, 0); assert.equal(alive(), fixed);
  sound.startRub(); sound.ignite(); sound.rain(.5); assert.equal(sound.voices.size, 5);
  sound.silence(); ctx.finish(); assert.equal(sound.voices.size, 0); assert.equal(alive(), fixed); assert.equal(sound.rubbing, null);
});
test('切到背景：暫停並切掉短音，回來只繼續營火', () => {
  const { sound, ctx } = setup(); sound.ignite(); assert.equal(sound.voices.size, 2);
  sound.background(true); assert.equal(ctx.state, 'suspended');
  assert.deepEqual([...sound.voices].map((v) => v.loop), [true]);
  sound.tick(3); assert.equal(sound.voices.size, 1, '背景中不排新的短音');
  sound.wake(); assert.equal(ctx.state, 'suspended');
  sound.background(false); assert.equal(ctx.state, 'running'); assert.equal(sound.voices.size, 1);
});
test('背景中作廢回合，回來不會有殘音', () => {
  const { sound } = setup(); sound.tick(3); sound.startRub();
  sound.background(true); sound.silence(); assert.equal(sound.voices.size, 0);
});
test('iOS：suspended 在點擊時恢復，interrupted 結束後自己恢復', () => {
  const { sound, ctx } = setup({ state: 'suspended' }); assert.equal(ctx.state, 'running');
  ctx.set('interrupted'); assert.equal(ctx.state, 'running');
});
test('關閉鏡頭後休息，再開啟會恢復', async () => {
  const { sound, ctx } = setup(); sound.ignite(); sound.rest(); ctx.finish(); assert.equal(sound.voices.size, 0);
  await new Promise((r) => setTimeout(r, 350)); assert.equal(ctx.state, 'suspended');
  sound.wake(); assert.equal(ctx.state, 'suspended', '沒在玩就不用恢復');
  sound.unlock(); assert.equal(ctx.state, 'running');
});
test('沒有 Web Audio、建立失敗或中途出錯，都不會丟出例外', (t) => {
  t.mock.method(console, 'warn', () => {});
  const all = (s) => { s.unlock(); s.wake(); s.tick(3); s.go(); s.startRub(); s.rub({ added: 1, spin: .1 }, 100, .9); s.ignite(); s.rain(1); s.stopRub(); s.setMuted(true); s.background(true); s.background(false); s.silence(); s.rest(); };
  all(new Sound({ storage: memory }));           // Node 裡本來就沒有 AudioContext
  all(new Sound({ createContext: () => { throw new Error('太多了'); }, storage: memory }));
  const { sound, ctx } = setup(); ctx.createGain = () => { throw new Error('壞了'); };
  all(sound); assert.equal(sound.broken, true); assert.equal(console.warn.mock.callCount(), 3);
});
test('音量上限：小聲不變、遞增、永遠不到 1', () => {
  const c = limitCurve(); assert.equal(c[512], 0);
  assert.ok(Math.abs(c[640] - .25) < 1e-6);
  for (let i = 1; i < c.length; i++) assert.ok(c[i] > c[i - 1]);
  assert.ok(c.at(-1) < .9 && c[0] > -.9);
});
