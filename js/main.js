// 主程式：把鏡頭、偵測、計數、遊戲狀態和畫面接起來。

import { GAME } from './config.js';
import { Game, Phase } from './game.js';
import { openCamera, closeCamera } from './camera.js';
import { HandDetector, ModelError } from './detector.js';
import { HandPipeline } from './pipeline.js';
import { parseModel } from './rubnet.js';
import { Scene } from './scene.js';
import { UI } from './ui.js';
import { simScript } from './sim.js';
import { Sound } from './audio.js';

const params = new URLSearchParams(location.search);
const sim = params.get('sim');                 // 模擬模式：good / slow / stop / lost / one
const forceCpu = params.get('delegate') === 'cpu';
const BEST_KEY = sim ? 'hand-made-fire.best.sim' : 'hand-made-fire.best';

const video = document.getElementById('cam');
const ui = new UI();
const sound = new Sound();
const scene = new Scene(document.getElementById('fx'));
const pipeline = new HandPipeline();
const game = new Game(loadBest());

let live = false;          // 鏡頭和偵測都就緒
let detector = null;
let hands = [];            // 最近一格的 landmarks
let landmarksAt = -1e9;
let handsAt = -1e9;        // 最近一次看到手（關節或合掌偵測）
let detectMs = 0, skipped = 0;
let out = null;            // 最近一格的處理結果
let pendingStrokes = 0;
let movingAt = -1e9;
let fresh = null;          // 還沒處理的影格時間
let lastVideoTime = -1;
let fps = 30, lastFrameAt = 0;
let simStart = 0;
let session = 0;           // 每次開／關鏡頭加一，讓過期的非同步工作失效

function loadBest() {
  try {
    const b = JSON.parse(localStorage.getItem(BEST_KEY));
    return b && Number.isFinite(b.seconds) && Number.isFinite(b.rounds) ? b : null;
  } catch { return null; }
}
function saveBest(b) {
  try { localStorage.setItem(BEST_KEY, JSON.stringify(b)); } catch { /* 無痕模式可能不能存，不影響遊玩 */ }
}

async function start() {
  const id = ++session;
  sound.unlock();            // 要在點擊當下，不能等鏡頭開好
  if (sim) { live = true; simStart = performance.now(); newRound(); return; }
  ui.loading('等待鏡頭權限', 0);
  try {
    const stream = await openCamera(video);
    if (id !== session) { stream.getTracks().forEach((t) => t.stop()); return; }
    document.body.classList.add('camera-on');
    sound.wake();            // iOS 開鏡頭時可能會暫停音效
    const track = stream.getVideoTracks()[0];
    track.addEventListener('ended', () => { if (id === session) fail('ended'); });
    if (track.readyState !== 'live') { fail('ended'); return; }     // 掛上監聽之前就斷了
    if (!detector) {
      ui.loading('載入手部模型 0%', 0);
      detector = await HandDetector.create({
        delegate: forceCpu ? 'CPU' : 'GPU',
        onProgress: (r) => {
          if (id === session) ui.loading(r < 1 ? `載入手部模型 ${Math.round(r * 100)}%` : '準備手部偵測', r * .9);
        },
      });
      detector.onFatal = () => { detector = null; fail('model'); };
      if (id !== session) return;
    }
    if (!pipeline.rub) pipeline.use(await loadRubModel());
    if (id !== session) return;
    live = true;
    watchFrames(id);
    newRound();
  } catch (e) {
    if (id !== session) return;
    console.warn('無法開始：', e.kind ?? e, e.cause ?? '');
    fail(e.kind ?? 'camera');
  }
}

/** 搓手判斷模型（約 0.4 MB） */
async function loadRubModel() {
  try {
    const res = await fetch(new URL('../models/rub.bin', import.meta.url));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseModel(await res.arrayBuffer());
  } catch (e) { throw new ModelError('model', e); }
}

function stop() {
  session++;
  live = false; hands = []; out = null; fresh = null;
  closeCamera(video);
  document.body.classList.remove('camera-on');
  scene.clear(); sound.rest();
  ui.notice('');
}
function fail(kind) { stop(); ui.error(kind); }

function newRound() {
  const now = performance.now();
  game.reset(now); pipeline.reset(); scene.clear(); sound.silence();
  hands = []; handsAt = -1e9; out = null; pendingStrokes = 0; movingAt = -1e9;
  if (sim) simStart = now;
  ui.notice(''); ui.show('game');
}

/** 有新影格才推論；優先用瀏覽器提供的影格時間，節奏比較準。 */
function watchFrames(id) {
  if (!video.requestVideoFrameCallback) return;
  const next = (now, meta) => {
    if (id !== session) return;
    const t = meta.captureTime;
    fresh = Number.isFinite(t) && Math.abs(now - t) < 500 ? t : now;
    video.requestVideoFrameCallback(next);
  };
  video.requestVideoFrameCallback(next);
}
function takeFrame(now) {
  if (video.requestVideoFrameCallback) { const t = fresh; fresh = null; return t; }
  if (video.currentTime === lastVideoTime) return null;
  lastVideoTime = video.currentTime;
  return now;
}

function sense(now) {
  let t = now, w = video.videoWidth, h = video.videoHeight, source = video, found;
  if (sim) {
    if (now - lastFrameAt < 30) return;
    w = innerWidth; h = innerHeight; source = null;
    found = simScript(sim, now - simStart, game.phase === Phase.Playing ? now - game.since : null, w / h);
  } else {
    t = takeFrame(now);
    if (t == null || !w) return;
    // MediaPipe 在這台裝置上偏慢時，遊戲中隔幾格才跑一次，把影格速度留給搓手判斷
    const playing = game.phase === Phase.Playing;
    if (!playing || detectMs < 12 || ++skipped >= 3) {
      const s = performance.now(); skipped = 0;
      found = detector.detect(video, t);
      detectMs += (performance.now() - s - detectMs) * .1;
    } else found = null;
  }
  if (lastFrameAt) fps += (1000 / Math.max(8, now - lastFrameAt) - fps) * .05;
  lastFrameAt = now;
  const playing = game.phase === Phase.Playing;
  out = pipeline.process(t, found, source, w, h, playing, playing || game.phase === Phase.Countdown);
  if (found?.length) { hands = found; landmarksAt = now; }
  else if (now - landmarksAt > 250) hands = [];
  if (out.seen) handsAt = now;
  if (out.stroke) {
    pendingStrokes += out.stroke.added;
    if (out.stroke.added) movingAt = now;
    scene.spin(out.stroke.spin);
    sound.rub(out.stroke, t, game.heat);
  }
}

let last = performance.now();
function loop(now) {
  requestAnimationFrame(loop);
  now = performance.now();
  const dt = Math.min(.25, (now - last) / 1000);
  last = now;
  const wide = innerWidth > innerHeight;

  if (!live) {
    scene.render(dt, { mode: 'demo', heat: .55, since: 0, moving: true, home: wide ? { x: .73, y: .46, s: .42 } : { x: .5, y: .25, s: .36 } });
    return;
  }

  const active = game.phase !== Phase.Success && game.phase !== Phase.Fail;
  if (active || hands.length) sense(now);
  const handsSeen = now - handsAt < 200;
  const event = game.update(now, { ready: !!out?.ready, handsSeen, halfStrokes: pendingStrokes });
  pendingStrokes = 0;
  sound.follow(game, now, event);
  if (event === 'start') { pipeline.startCounting(); movingAt = now; }
  if (event === 'cancel') pipeline.gate.reset();
  if (event === 'success' && game.result.record) saveBest(game.best);

  const since = (now - game.since) / 1000;
  if (!active || event === 'success' || event === 'fail') {
    if (since > (game.phase === Phase.Success ? 1.5 : 1.2) && game.result) ui.result(game.result, game.best);
  }
  ui.hud(game, now, {
    hint: out?.frame ? pipeline.gate.hint : 'none',
    handsLost: now - handsAt > 900 && now - movingAt > 900,
    cooling: now - Math.max(movingAt, game.since) > GAME.idleGraceMs + 150,
  });
  if (game.phase === Phase.Waiting) {
    if (now - game.since > 5000) ui.notice(fps < 18 && !sim ? '鏡頭畫面有點慢，光線亮一點會更準' : '');
  }
  scene.render(dt, {
    mode: game.phase, heat: game.heat, since, hands, spot: out?.spot, moving: now - movingAt < 400,
    aspect: sim ? innerWidth / innerHeight : video.videoWidth / video.videoHeight || 16 / 9,
    home: { x: .5, y: .5, s: .34 },
  });
}

document.getElementById('open').addEventListener('click', start);
document.getElementById('retryCam').addEventListener('click', start);
document.getElementById('again').addEventListener('click', newRound);
document.getElementById('close').addEventListener('click', () => { stop(); ui.best(game.best); ui.show('start'); });
addEventListener('resize', () => scene.resize());

ui.muted(sound.muted);
ui.el.mute.addEventListener('click', () => { sound.setMuted(!sound.muted); ui.muted(sound.muted); });
// 音效被系統暫停後，不一定能自己恢復，所以每次點擊都再試一次
addEventListener('click', () => sound.wake());

// 切到背景時計時會失準，所以回合作廢，回來重新就位
document.addEventListener('visibilitychange', async () => {
  sound.background(document.hidden);
  if (!live) return;
  if (document.hidden) {
    if (game.phase === Phase.Countdown || game.phase === Phase.Playing) { newRound(); ui.notice('剛才離開了畫面，這回合重新開始'); }
    return;
  }
  last = performance.now(); lastFrameAt = 0;
  if (sim) return;
  if (video.srcObject?.getVideoTracks()[0]?.readyState !== 'live') { fail('ended'); return; }
  try { if (video.paused) await video.play(); } catch { fail('camera'); }
});

if (sim) { document.body.classList.add('sim'); scene.realHands = false; }
// 網址加 ?debug 才提供，給自動測試讀狀態
if (params.has('debug')) window.__fire = { game, pipeline, sound, get detector() { return detector; }, get fps() { return fps; }, get hands() { return hands; } };
ui.best(game.best);
ui.show('start');
requestAnimationFrame(loop);
