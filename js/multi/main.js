// 多人模式主程式：把鏡頭、房間、畫面和聲音接起來。規則在 sim.js，連線在 session.js。

import { RULE } from './config.js';
import { Session, WHY, cleanName, codeFromUrl, liveRank } from './session.js';
import { TrunkView, COLORS } from './view.js';
import { Eyes } from './eyes.js';
import { drawQR } from './qr.js';
import { Sound } from '../audio.js';
import { ERRORS } from '../ui.js';

const params = new URLSearchParams(location.search), $ = (id) => document.getElementById(id);
// 測試用：?sim=速度,左右位置　例如 ?sim=4,0.3
const simWord = params.get('sim'), sim = simWord == null ? null : (([hz, x]) => ({ hz: Number.isFinite(hz) ? hz : 3.6, x: Number.isFinite(x) ? x : .5 }))(simWord.split(',').map(parseFloat));
const NAME_KEY = 'hand-made-fire.name';

const view = new TrunkView($('fx')), sound = new Sound(), eyes = new Eyes($('cam'), { sim, cpu: params.get('delegate') === 'cpu' });
let session = null, joining = false, camText = '', camBad = null, who = new Map(), look = null, handAt = -1e9, moveAt = -1e9, count = null, overAt = null, bumpAt = 0, ranksAt = 0, wake = null, first = [];

// —— 文字：全部用 textContent，暱稱不可能變成 HTML ——

const cache = new Map();
const text = (id, v) => { if (cache.get(id) !== v) { cache.set(id, v); $(id).textContent = v; } };
const el = (tag, cls, content) => { const e = document.createElement(tag); if (cls) e.className = cls; if (content != null) e.textContent = content; return e; };
const chip = (color) => { const e = el('span', 'chip'); e.style.setProperty('--c', COLORS[color]); return e; };
const hide = (id, on) => { if ($(id).hidden !== on) $(id).hidden = on; };
let noticeT; const notice = (v) => { text('notice', v); hide('notice', !v); clearTimeout(noticeT); if (v) noticeT = setTimeout(() => notice(''), 4500); };

function show(panel) {
  if (document.body.dataset.panel === panel && !$(panel === 'game' ? 'hud' : panel).hidden) return;
  for (const k of ['join', 'wait', 'result']) $(k).hidden = k !== panel;
  $('hud').hidden = panel !== 'game'; $('quit').hidden = panel === 'join'; document.body.dataset.panel = panel;
}

// —— 加入和離開 ——

async function enter(code) {
  if (joining || session) return; const name = cleanName($('name').value); $('joinError').textContent = '';
  if (!name) { $('joinError').textContent = WHY.name; $('name').focus(); return; }
  if (code != null && !/^\d{6}$/.test(code)) { $('joinError').textContent = WHY.code; $('code').focus(); return; }
  try { localStorage.setItem(NAME_KEY, name); } catch { /* 不能存就下次再打 */ }
  sound.unlock(); joining = true; for (const id of ['create', 'enter']) $(id).disabled = true; text('create', code == null ? '建立中' : '建立房間'); text('enter', code == null ? '加入' : '連線中');
  const s = new Session({ name }); listen(s); s.cam = eyes.live;
  openEyes(s);      // 鏡頭和連線同時進行，等的時間比較短
  try { await (code == null ? s.host() : s.join(code)); session = s; if (s.cam !== eyes.live) s.setCam(eyes.live); setUrl(s.code); refresh(); keepAwake(); }
  catch (e) { console.warn('無法加入：', e); eyes.close(); sound.rest(); $('joinError').textContent = WHY[e.code] || WHY.signal; }
  finally { joining = false; for (const id of ['create', 'enter']) $(id).disabled = false; text('create', '建立房間'); text('enter', '加入'); }
}

async function openEyes(s = session) {
  camBad = null; camText = '準備鏡頭'; refresh();
  try { await eyes.open((v) => { camText = v; refresh(); }); sound.wake(); camText = ''; if (eyes.live && s && s.st !== 'idle' && s.st !== 'joining') s.setCam(true); else if (eyes.live && s) s.cam = true; }
  catch (e) { console.warn('鏡頭無法使用：', e.kind ?? e, e.cause ?? ''); eyes.close(); camBad = ERRORS[e.kind] ?? ERRORS.camera; }
  refresh();
}
eyes.onEnd = () => { camBad = ERRORS.ended; session?.setCam(false); refresh(); };

function setUrl(code) { const u = new URL(location.href); code ? u.searchParams.set('room', code) : u.searchParams.delete('room'); history.replaceState(null, '', u); }
async function keepAwake() { try { wake = await navigator.wakeLock?.request('screen'); } catch { /* 沒有這個功能就算了 */ } }

function listen(s) {
  s.on('change', () => { if (session === s) refresh(); });
  s.on('error', ({ msg }) => notice(msg));
  s.on('phase', (p) => {
    if (session !== s && !joining) return;
    if (p === 'countdown') { view.clear(); sound.silence(); eyes.steer.part = 0; count = null; overAt = null; first = []; }
    if (p === 'play') { eyes.start(); moveAt = performance.now(); }
    if (p === 'result') finish(s);
    if (p === 'lobby') { view.clear(); sound.silence(); overAt = null; }
  });
  s.on('migrate', ({ state, left, newHostId, late }) => {
    const on = state === 'waiting' || state === 'chosen'; hide('hold', !on); if (!on) { if (state === 'resumed') { const p = s.room?.players.find((q) => q.id === newHostId); notice(newHostId === s.me ? '現在你是房主' : `現在的房主是 ${p?.name ?? ''}`); } return; }
    sound.stopRub(); sound.blaze(0); const p = s.room?.players.find((q) => q.id === newHostId);
    text('holdLeft', late ? '…' : String(left)); text('holdText', late ? '還在連線，請稍等' : state === 'chosen' ? (newHostId === s.me ? '房主離開了，由你接手，馬上繼續' : `房主離開了，由 ${p?.name ?? '別人'} 接手，馬上繼續`) : '和房主的連線中斷，先暫停');
  });
  s.on('end', ({ why, msg }) => { if (session === s || joining) goHome(why === 'left' ? '' : msg); });
}

function goHome(msg = '') {
  session = null; eyes.close(); view.clear(); sound.rest(); overAt = null; count = null; hide('hold', true); notice(''); wake?.release?.().catch(() => {}); wake = null;
  if (msg !== '') $('joinError').textContent = msg; setUrl(null); show('join');
}

// —— 面板 ——

let drawnCode = null, asking = null, askT;
/** 被請離開的人不能再進同一個房間，所以要按兩次 */
function ask(id) { asking = id; clearTimeout(askT); askT = setTimeout(() => { asking = null; refresh(); }, 3000); refresh(); }
function refresh() {
  const s = session, R = s?.room; if (!R) return;
  who = new Map(R.players.map((p) => [p.id, p])); const me = who.get(s.me), host = s.isHost, busy = R.phase === 'countdown' || R.phase === 'play';
  if (R.phase === 'lobby' || (busy && !me?.play)) show('wait'); else if (busy) show('game');
  text('waitTitle', busy ? '這局先看' : '等候室'); hide('invite', busy);
  if (drawnCode !== s.code) { drawnCode = s.code; text('roomCode', s.code); drawQR($('qr'), s.link, { size: 444 }); }
  $('people').replaceChildren(...R.players.filter((p) => !p.left).map((p) => {
    const li = el('li', p.on ? '' : 'off'); const box = el('div', 'who'); li.append(chip(p.color), box); box.append(el('span', 'nick', p.name), el('small', '', [p.id === s.me && '你', p.id === R.hostId && '房主', !p.on ? '斷線' : !p.cam && '鏡頭準備中'].filter(Boolean).join('、')));
    if (host && p.id !== s.me) { const sure = asking === p.id, b = el('button', sure ? 'sure' : '', sure ? '確定請離開' : '×'); b.type = 'button'; b.setAttribute('aria-label', `${sure ? '確定' : ''}請 ${p.name} 離開`); b.onclick = () => { if (sure) { asking = null; s.kick(p.id); } else ask(p.id); }; li.append(b); }
    return li;
  }));
  text('camState', camBad ? `${camBad[0]}。${camBad[1]}` : camText); hide('retryCam', !camBad);
  const on = R.players.filter((p) => p.on), ready = on.filter((p) => p.cam).length, more = on.length - ready; hide('begin', !host || busy); $('begin').disabled = ready < RULE.minPlayers; text('begin', '開始');
  text('waitNote', busy ? '下一局就會一起上場' : on.length < RULE.minPlayers ? '等朋友加入，至少要 2 個人' : ready < RULE.minPlayers ? '等大家的鏡頭準備好' : host ? (more ? `還有 ${more} 個人的鏡頭沒準備好，也可以先開始` : `${on.length} 個人都準備好了`) : '等房主按開始');
  if (R.phase === 'result') { const mine = who.get(s.me)?.ready, n = on.filter((p) => p.id !== R.hostId && p.ready).length; text('again', host ? '再來一局' : mine ? '取消準備' : '準備再來一局'); hide('toLobby', !host); text('resNote', host ? (n ? `${n} 個人準備好了` : '') : mine ? '等房主或其他人準備好' : ''); }
}

function finish(s) {
  const r = s.room.result ?? []; first = r.filter((m) => m.rank === 1).map((m) => m.id); overAt = performance.now(); count = null;
  sound.stopRub(); if (first.length) sound.win(); sound.blaze(first.length ? .5 : 0);
  text('resTitle', !first.length ? '沒有人起火' : first.length > 1 ? '平手' : first[0] === s.me ? '你贏了' : `${r[0].name} 贏了`);
  $('resList').replaceChildren(...r.map((m) => { const li = el('li', m.id === s.me ? 'me' : ''), n = el('span', 'nick', m.name); if (!m.on) n.append(el('small', '', ' 離線')); li.append(el('b', '', m.rank ? `${m.rank}` : '－'), chip(m.color), n, el('span', '', m.fire.toFixed(1))); return li; }));
}

function ranks(f) {
  const l = liveRank(f.men), on = new Map(f.men.map((m) => [m.id, m.on])), box = $('ranks'); while (box.children.length < l.length) { const li = el('li'); li.append(el('b'), el('span', 'nick'), el('span')); box.append(li); } while (box.children.length > l.length) box.lastChild.remove();
  l.forEach((m, i) => { const li = box.children[i], p = who.get(m.id), far = l.length > 4 && i > 2 && m.id !== session.me, k = `${m.id} ${far} ${m.rank} ${Math.round(m.fire)} ${on.get(m.id)} ${p?.name}`; if (li.dataset.k === k) return; li.dataset.k = k; li.className = `${m.id === session.me ? 'me' : ''} ${on.get(m.id) ? '' : 'off'} ${far ? 'far' : ''}`; li.style.setProperty('--c', COLORS[p?.color ?? 0]); li.children[0].textContent = m.rank || '－'; li.children[1].textContent = p?.name ?? ''; li.children[2].textContent = Math.round(m.fire); });
}

// —— 每個畫面幀 ——

/** 開始畫面後面的示範 */
function demo(now) {
  const rise = new Float32Array(RULE.cells + 1), t = now / 1000, men = [[1, .2, 3], [2, .5, 4.4], [3, .8, 3.6]].map(([id, x, hz]) => ({ id, x: x + .03 * Math.sin(t * .7 + id), hz, fire: 18 + 14 * id % 40 + 10 * Math.sin(t + id), temp: 260, on: true, pushed: 0, avg: 0 }));
  for (let i = 0; i < rise.length; i++) for (const m of men) rise[i] += 210 * Math.max(0, 1 - Math.abs(i / 64 - m.x) * 3); return { phase: 'play', left: 34, rise, men };
}
const demoWho = new Map([[1, { color: 0 }], [2, { color: 5 }], [3, { color: 1 }]]);

let last = performance.now();
function loop() {
  requestAnimationFrame(loop); const now = performance.now(), dt = Math.min(.25, (now - last) / 1000); last = now;
  if (!session) { view.render(dt, demo(now), { who: demoWho, labels: false, y: innerHeight > innerWidth ? .3 : null }); return; }
  session.reportPerf(dt * 1000); const s = session, ph = s.room?.phase, playing = ph === 'play' && !s.paused, warm = ph === 'countdown';
  const q = eyes.look(now, playing, warm);
  if (q) { look = q; s.input(q.hand, playing ? q.strokes : 0); if (q.seen) handAt = now; if (q.stroke?.added) moveAt = now; if (q.stroke && playing) view.spin(s.me, q.stroke.spin); } else if (!eyes.live) s.input(null, 0);
  const f = s.frame(); if (!session) return; const over = overAt == null ? null : (now - overAt) / 1000;
  view.render(dt, f, { me: s.me, who, over, first });
  if (!f) return;
  const mine = f.men.find((m) => m.id === s.me);
  if (f.phase === 'result') { if (over > 1.7 && $('result').hidden) { show('result'); refresh(); } if (over > 9) sound.blaze(0); return; }
  hud(f, mine, s, now, q);
}

function hud(f, mine, s, now, q) {
  text('time', String(Math.ceil(f.left))); $('hud').classList.toggle('urgent', f.phase === 'play' && f.left < 10);
  if (now - ranksAt > 200) { ranksAt = now; ranks(f); if (mine) { text('fire', String(Math.round(mine.fire))); text('here', `${Math.round(mine.temp)}°C`); } sound.blaze(s.paused || f.phase !== 'play' ? 0 : Math.min(1, Math.max(0, ...f.men.map((m) => m.fire)) / 120)); }
  const n = f.phase === 'countdown' ? Math.max(1, Math.ceil(f.pre)) : null, left = Math.ceil(f.left);
  if (n && n !== count && !s.paused) { count = n; sound.tick(n); } else if (!n && typeof count === 'number' && count <= 3 && count > 0 && f.left > RULE.time - 2) { count = 'go'; sound.go(); if (mine) sound.startRub(); }
  if (f.phase === 'play' && left <= 3 && left > 0 && count !== `end${left}`) { count = `end${left}`; sound.tick(left); }
  if (mine && f.phase === 'play' && !s.paused) { sound.startRub(); if (q?.stroke) sound.rub(q.stroke, q.t, Math.min(1, (mine.temp - 25) / 500)); if (mine.pushed && now - bumpAt > 450) { bumpAt = now; sound.bump(); } }
  const big = n ? String(n) : f.left > RULE.time - .8 ? '開始' : left <= 3 && left > 0 ? String(left) : '';
  if (cache.get('big') !== big) { text('big', big); const b = $('big'); b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }
  text('hint', !mine ? '這局先看，下一局一起玩' : camBad ? camBad[0] : now - handAt > 900 ? '看不到手，回到鏡頭前' : n ? '手往左右移，先選好位置' : now - moveAt > 900 ? '別停，火會熄掉' : mine.pushed ? '被擠開了，手移回去搶' : mine.temp < 120 && f.left < RULE.time - 12 ? '這裡還不夠熱，換個位置或繼續鑽' : '前後搓，左右移可以換位置');
}

// —— 按鈕 ——

$('joinForm').addEventListener('submit', (e) => { e.preventDefault(); enter($('code').value.trim()); });
$('name').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if ($('code').value) enter($('code').value.trim()); else e.target.blur(); } });
$('create').addEventListener('click', () => enter(null));
$('retryCam').addEventListener('click', () => { sound.unlock(); openEyes(); });
$('begin').addEventListener('click', () => session?.start());
$('again').addEventListener('click', () => session?.again());
$('toLobby').addEventListener('click', () => session?.toLobby());
$('quit').addEventListener('click', () => session?.leave());
$('share').addEventListener('click', async () => {
  const url = session?.link; if (!url) return; const phone = matchMedia('(pointer: coarse)').matches;
  try { if (phone && navigator.share) { await navigator.share({ title: '多人鑽木取火', url }); return; } await navigator.clipboard.writeText(url); notice('連結已複製，傳給朋友就能加入'); } catch (e) { if (e.name !== 'AbortError') notice(`複製不了，請告訴朋友房號 ${session.code}`); }
});
$('mute').addEventListener('click', () => { sound.setMuted(!sound.muted); $('mute').setAttribute('aria-pressed', String(sound.muted)); });
$('mute').setAttribute('aria-pressed', String(sound.muted));
addEventListener('click', () => sound.wake()); addEventListener('resize', () => view.resize());
document.addEventListener('visibilitychange', async () => {
  sound.background(document.hidden); if (document.hidden || !session) return; last = performance.now(); keepAwake();
  if (!sim && eyes.live) { if (eyes.video.srcObject?.getVideoTracks()[0]?.readyState !== 'live') { eyes.close(); eyes.onEnd(); } else if (eyes.video.paused) eyes.video.play().catch(() => {}); }
});

if (sim) document.body.classList.add('sim');
try { $('name').value = cleanName(localStorage.getItem(NAME_KEY)) ?? ''; } catch { /* 沒有就空白 */ }
const invited = codeFromUrl(); if (invited) $('code').value = invited;
if (params.has('debug')) window.__multi = { get session() { return session; }, view, sound, eyes, sim, get look() { return look; } };
requestAnimationFrame(loop);
