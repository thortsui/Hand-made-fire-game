// 房間：開房、加入、開始、斷線重連、房主離開後由別人接手。畫面只透過這裡和遊戲溝通。
// 架構取自使用者的 Sheep year game（js/session.js），規則換成這個遊戲的。
//
// 換房主的做法：
// - 每台裝置都有自己的位址，名單裡大家都看得到，所以房主不見時可以直接互連，不必等房號釋放。
// - epoch 是「第幾任房主」，交棒就加一。兩個房主碰到時，epoch 大的留下（一樣大看 id 小的），另一個變成一般玩家。
// - 快照就是完整狀態，每個人手上都有；人選照房主廣播的效能分數排，所以大家算出來一樣。
// - 房號只是別名，新房主在背景接手；權杖由房間密碼 sid 算出，同房的人才能接手。

import { VERSION, RULE, NET } from './config.js';
import { Sim, DT, unpack, packInput, unpackInput, rank, tempAt } from './sim.js';
import { NetError, WHY, Bucket, Timeline, peerTransport, wait, hex, newCode, okCode, okAddr, parse, b64, unb64, hash } from './net.js';
export { WHY, okCode } from './net.js';

const noop = () => {}, clock = () => performance.now();
const num = (v, a, b) => typeof v === 'number' && Number.isFinite(v) && v >= a && v <= b;
const PLAYING = ['countdown', 'play'];

// —— 暱稱與網址 ——

/** 整理暱稱：去掉控制字元、隱形字元、改變文字方向的字元；1～8 個字，不合格回傳 null。顯示一律用 textContent 或畫布，不會變成 HTML。 */
export function cleanName(v) {
  if (typeof v !== 'string' || v.length > 200) return null;
  const s = v.normalize('NFC').replace(/[\p{Cc}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u3164\uffa0\u115f\u1160]/gu, '')
    .replace(/\s+/g, ' ').replace(/\p{M}{3,}/gu, '').trim();
  return [...s].length >= 1 && [...s].length <= 8 ? s : null;
}
/** 網址裡的房號（掃 QR Code 進來）；沒有就是 null */
export const codeFromUrl = (search = location.search) => { const c = new URLSearchParams(search).get('room'); return okCode(c) ? c : null; };
export const linkFor = (code) => (typeof location === 'undefined' ? '' : location.origin + location.pathname) + '?room=' + code;

const tabStore = () => { try { return globalThis.sessionStorage || null; } catch { return null; } };

export class Session {
  constructor({ name, transport, store, version = VERSION } = {}) {
    Object.assign(this, { name: cleanName(name), tr: transport || null, store: store === undefined ? tabStore() : store, ver: String(version), ev: {}, asleep: false, perf: { ms: 16.7, n: 0 }, cam: false });
    this.reset();
  }

  reset() {
    Object.assign(this, {
      st: 'idle', me: null, R: null, V: null, node: null, sid: null, epoch: 0, seats: new Map(), waiters: new Set(), fresh: 0,
      sim: null, prev: null, acc: 0, tl: new Timeline(), snap: null, wire: null, heard: 0, hold: null, M: null, ui: null, alias: null,
      seq: 0, hand: null, total: 0, hands: new Map(), last: Date.now(), t: {}, gen: (this.gen || 0) + 1, phase0: null, round0: 0, probes: [], bytes: { in: 0, out: 0 },
    });
  }

  // —— 對外 ——

  /** 事件：change(房間)、phase(新, 舊)、migrate({state,left,newHostId,why})、error({code,msg})、end({why,msg}) */
  on(t, f) { (this.ev[t] ||= []).push(f); return this; }
  emit(t, ...a) { for (const f of this.ev[t] || []) try { f(...a); } catch (e) { console.error(e); } }
  get isHost() { return this.st === 'host'; }
  get code() { return this.R ? this.R.code : null; }
  get link() { return this.R ? linkFor(this.R.code) : null; }
  get room() { return this.V; }
  get paused() { return !!this.ui; }
  fail(code) { this.emit('error', { code, msg: WHY[code] || code }); return false; }

  async host() {
    this.#begin(); const gen = this.gen;
    try {
      const node = await this.#openNode(gen); this.sid = hex(8); let code;
      for (let i = 0; ; i++) {      // 撞號就換一個
        code = newCode();
        try { this.alias = await node.claim(NET.prefix + code, this.#aliasToken(), () => this.#canClaim()); break; } catch (e) { if (e.code !== 'taken' || i > 5) throw e; }
      }
      if (gen !== this.gen) { node.close(); throw new NetError('left'); }
      this.token = hex(16); this.me = 1; this.epoch = 1;
      this.R = { rev: 0, sid: this.sid, code, epoch: 1, phase: 'lobby', hostId: 1, players: [], round: 0, nextId: 2, gone: [], ban: [], result: null };
      this.R.players.push(this.#player(1, this.name, hash(this.token), node.addr)); this.p(1).cam = this.cam;
      this.st = 'host'; this.t.alias = Date.now() + 30000; this.#saveSeat(); this.#go(); this.#sync(); return code;
    } catch (e) { this.#abort(gen); throw e; }
  }

  async join(code) {
    if (!okCode(code)) throw new NetError('code');
    this.#begin(); const gen = this.gen, old = this.#readSeat();
    this.token = old && old.code === code && /^[0-9a-f]{32}$/.test(old.token) ? old.token : hex(16);   // 同一個分頁重新整理，回來還是同一個人
    try {
      await this.#openNode(gen); let addr = NET.prefix + code, err = null, refs = 0; const end = Date.now() + 22000;
      for (let i = 0; i < 4 && Date.now() < end; i++) {      // 換房主途中房號可能暫時連不上，所以多試幾次
        const r = await this.#attempt(addr, NET.dial, {});
        if (gen !== this.gen) throw new NetError('left');
        if (r.k === 'ok') { this.#go(); return code; }
        if (r.k === 'no') throw new NetError(WHY[r.why] ? r.why : 'unreachable');
        if (r.k === 'ref' && r.host && refs++ < 3) { addr = r.host; i--; continue; }
        if (err !== 'nobody') err = r.code || 'unreachable'; else break;      // 配對服務說沒有這個房號，再試一次還是連不上就算了
        addr = NET.prefix + code;
        await wait(1300);
        if (gen !== this.gen) throw new NetError('left');
      }
      throw new NetError(err || 'unreachable');
    } catch (e) { this.#abort(gen); throw e; }
  }

  /** 自己離開。房主離開時會先通知大家，由剩下的人接手 */
  leave() {
    if (this.st === 'idle') return;
    if (this.st === 'host') { for (const s of this.seats.values()) this.#put(s.link, { k: 'bye', why: 'left' }); } else this.#put(this.wire, { k: 'bye' });
    this.#finish('left');
  }

  /** 我的鏡頭準備好了沒 */
  setCam(v) {
    this.cam = !!v; if (!this.cam) this.hand = null;
    if (this.isHost) { this.p(this.me).cam = this.cam; this.#sync(); } else this.#put(this.wire, { k: 'cam', v: this.cam });
  }
  /** 房主開始一局（等候室或結算後都可以）。鏡頭準備好的人不到 2 個就不行 */
  start() {
    if (!this.isHost) return this.fail('host');
    if (PLAYING.includes(this.R.phase) || this.hold) return false;
    return this.#play();
  }
  /** 結算後：房主按下立刻再來一局；其他人是「準備好」，再按一次取消。其他人都準備好也會自動開始 */
  again() {
    if (!this.R || this.R.phase !== 'result') return false;
    if (this.isHost) return this.start();
    const p = this.p(this.me); this.#put(this.wire, { k: 'ready', v: !(p && p.ready) }); return true;
  }
  toLobby() {
    if (!this.isHost) return this.fail('host');
    const R = this.R; if (R.phase === 'lobby') return true;
    R.phase = 'lobby'; R.result = null; this.sim = null; this.#sweep(); for (const p of R.players) p.ready = p.play = false;
    this.#sync(); return true;
  }
  kick(id) {
    if (!this.isHost) return this.fail('host');
    const p = this.p(id); if (!p || id === this.me) return false;
    const s = this.seats.get(id); if (s) { this.#put(s.link, { k: 'bye', why: 'kicked' }); this.#shut(s); }
    this.R.ban.push(p.h); if (this.R.ban.length > 20) this.R.ban.shift();
    this.#drop(id, false); return true;
  }

  /** 每處理一格鏡頭影像呼叫：hand 是手的位置 0～1（看不到是 null），strokes 是新增的單向次數 */
  input(hand, strokes) { this.hand = Number.isFinite(hand) ? hand : null; if (strokes > 0) this.total = (this.total + strokes) & 65535; }
  reportPerf(ms) { if (num(ms, .5, 5000)) this.perf.ms += (ms - this.perf.ms) * (this.perf.n++ < 5 ? .5 : .08); }
  /** 效能分數：每秒幀數為主，核心數和記憶體為輔；頁面在背景就是 0。用來挑誰接手當房主 */
  score() {
    if (this.hidden) return 0; if (this.fixedScore != null) return this.fixedScore;
    const n = typeof navigator === 'undefined' ? {} : navigator;
    return Math.round(Math.min(120, 1000 / this.perf.ms) + Math.min(8, n.hardwareConcurrency || 4) + Math.min(8, n.deviceMemory || 4));
  }

  // —— 生命週期 ——

  #begin() { if (this.st !== 'idle') throw new NetError('busy'); if (!this.name) throw new NetError('name'); this.reset(); this.st = 'joining'; }
  async #openNode(gen) { const node = await (this.tr || peerTransport()).open(); if (gen !== this.gen) { node.close(); throw new NetError('left'); } this.node = node; node.onlink = (l) => this.#meet(l); return node; }
  #abort(gen) { if (gen !== this.gen) return; const n = this.node; clearInterval(this.timer); this.unwatch?.(); this.reset(); n?.close(); }
  #go() { this.last = Date.now(); clearInterval(this.timer); this.timer = setInterval(() => this.run(), 16); this.#watch(); }
  #finish(why) {
    const n = this.node, a = this.alias, ui = this.ui; if (this.M) this.M.done = true;
    clearInterval(this.timer); clearTimeout(this.hideT); this.unwatch?.(); if (why === 'kicked' || why === 'left') this.#saveSeat(null);
    this.reset(); setTimeout(() => { a?.close(); n?.close(); }, 350);
    if (ui && why !== 'left') this.emit('migrate', { state: 'failed', left: 0, newHostId: null, why });
    this.emit('end', { why, msg: WHY[why] || why });
  }
  #saveSeat(v = { code: this.R?.code, token: this.token }) { try { v ? this.store.setItem('fireSeat', JSON.stringify(v)) : this.store.removeItem('fireSeat'); } catch { /* 不能存就算了 */ } }
  #readSeat() { try { return JSON.parse(this.store.getItem('fireSeat')); } catch { return null; } }
  #aliasToken() { return hash(this.sid + ':alias'); }
  /** 別名斷線後能不能自動登記回去：睡著過的房主不行，可能已經有新房主 */
  #canClaim() { return this.st === 'host' && Date.now() - this.last < NET.quiet && !this.asleep; }

  /** 頁面切到背景、關掉、回來 */
  #watch() {
    this.unwatch?.(); if (typeof document === 'undefined') return;
    const vis = () => (document.hidden ? this.hide() : this.show()), bye = () => this.pagehide(), back = () => { if (!document.hidden) this.show(); };
    document.addEventListener('visibilitychange', vis); addEventListener('pagehide', bye); addEventListener('pageshow', back);
    this.unwatch = () => { document.removeEventListener('visibilitychange', vis); removeEventListener('pagehide', bye); removeEventListener('pageshow', back); this.unwatch = null; };
    this.hidden = document.hidden;
  }
  hide() {
    this.hidden = true; this.hand = null; if (this.st === 'guest') this.#put(this.wire, { k: 'perf', v: 0 });
    const g = this.gen; clearTimeout(this.hideT);
    this.hideT = setTimeout(() => { if (g === this.gen && this.hidden && this.st === 'host' && this.#mates().length) this.#stepDown(null, 'hidden'); }, NET.hidden);
  }
  show() { this.hidden = false; clearTimeout(this.hideT); this.t.perf = 0; this.run(); }
  pagehide() {
    if (this.st === 'host') { if (this.#mates().length) this.#stepDown(null, 'left'); else this.alias?.close(); } else if (this.st === 'guest') this.#put(this.wire, { k: 'away' });
  }

  /** 主迴圈（每 16 毫秒；frame() 也會呼叫） */
  run() {
    if (this.asleep || this.st === 'idle' || this.st === 'joining') return;
    const t = Date.now(), gap = t - this.last; this.last = t;
    if (gap > 2000) this.#woke(gap);
    if (this.st === 'idle') return;
    if (this.st === 'host') this.#pump(gap); else if (this.st === 'guest') this.#pushInput(t);
    if (t - (this.t.beat || 0) >= NET.tick) { this.t.beat = t; this.#beat(t); }
  }
  /** 計時器停了一陣子（鎖屏、切走）。房主停太久就不能再當房主；訪客先聽聽看房主還在不在 */
  #woke(gap) {
    const t = Date.now(); this.node.wake();
    if (this.st === 'host') { if (gap > NET.quiet - 200 && this.#mates().length) return this.#stepDown(null, 'hidden'); for (const s of this.seats.values()) s.heard = t; if (this.hold) this.hold.until += gap; }
    else if (this.st === 'guest') this.heard = Math.max(this.heard, t - NET.quiet + 1500);
    if (this.ui) { this.ui.t0 += gap; this.ui.until += gap; } if (this.M) this.M.t0 += gap;
  }
  #beat(t) {
    if (this.ui) this.#tickUi(t);
    const ping = t - (this.t.ping || 0) >= NET.ping; if (ping) this.t.ping = t;
    if (t - (this.t.perf || 0) > 3000) {
      this.t.perf = t; const v = this.score();
      if (this.st === 'host') { const p = this.p(this.me); if (Math.abs(p.score - v) >= 8) { p.score = v; this.#sync(); } } else if (this.st === 'guest') this.#put(this.wire, { k: 'perf', v });
    }
    if (this.st === 'host') {
      for (const s of [...this.seats.values()]) if (t - s.heard > NET.quiet) this.#lose(s, true); else if (ping) this.#put(s.link, { k: 'p', t });
      if (this.hold) { if (t >= this.hold.until) this.#resume(); }
      else if (!PLAYING.includes(this.R.phase)) for (const p of [...this.R.players]) if (!p.on && t - p.lostAt > NET.grace) this.#drop(p.id, true);
      if (this.R.phase === 'result' && !this.hold) {
        const l = this.R.players.filter((p) => p.on && p.id !== this.me);
        if (l.length && l.every((p) => p.ready)) { for (const p of l) p.ready = false; if (!this.#play()) this.#sync(); }
      }
      while (this.probes.length && this.probes[0].at <= t) this.#suspect(this.probes.shift().addr);
      if (!this.aliasBusy && t >= (this.t.alias || 0)) this.#keepAlias();
    } else if (this.st === 'guest') {
      if (ping) this.#put(this.wire, { k: 'p', t }); if (t - this.heard < 1000) this.#answer();
      if (t - this.heard > NET.quiet) this.#migrate({ why: 'lost' });
    } else if (this.st === 'migrate' && t - this.M.t0 > NET.giveUp && !this.hidden) this.#finish('timeout');
  }

  // —— 房間資料 ——

  p(id) { return this.R && this.R.players.find((p) => p.id === id); }
  #player(id, name, h, a) { return { id, name, on: true, cam: false, ready: false, play: false, color: this.#freeColor(), score: 60, h, a, wait: false, left: false, lostAt: 0 }; }
  /** 其他還在的人 */
  #mates() { return this.R ? this.R.players.filter((p) => p.id !== this.me && (p.on || p.wait)) : []; }
  #newId() { const R = this.R; for (;;) { const i = R.nextId; R.nextId = i % 250 + 1; if (!this.p(i) && !R.gone.some((g) => g.id === i)) return i; } }
  #unique(n) { const has = (v) => this.R.players.some((p) => p.name === v); if (!has(n)) return n; let i = 2; while (has(n + i)) i++; return n + i; }
  #freeColor() { const L = this.R.players; for (let c = 0; c < RULE.maxPlayers; c++) if (!L.some((p) => p.color === c)) return c; return L.length % RULE.maxPlayers; }

  /** 房主改了資料之後呼叫：廣播、通知畫面 */
  #sync(first) {
    const R = this.R; if (!R || !this.isHost) return;
    R.rev++; R.hostId = this.me; R.epoch = this.epoch;
    const m = { k: 'room', r: R }; if (first) m.snap = b64(this.sim.pack());
    for (const s of this.seats.values()) this.#put(s.link, m);
    this.#changed();
  }
  #changed() {
    const R = this.R;
    this.V = { rev: R.rev, code: R.code, phase: R.phase, hostId: R.hostId, round: R.round, result: R.result, players: R.players.map(({ id, name, on, cam, ready, play, color, score, left }) => ({ id, name, on, cam, ready, play, color, score, left })) };
    const ph = R.phase, old = this.phase0, again = R.round !== this.round0; this.phase0 = ph; this.round0 = R.round;
    this.emit('change', this.V); if (ph !== old || (again && ph !== 'lobby')) this.emit('phase', ph, old);
  }
  /** 從名單移除。keep＝記住他，回來時用同一個 id。局中先只標記離開，木棍留到這局結束 */
  #drop(id, keep) {
    const R = this.R, p = this.p(id); if (!p) return;
    const s = this.seats.get(id); if (s) this.#shut(s);
    if (keep) { R.gone = R.gone.filter((g) => g.h !== p.h); R.gone.push({ id, h: p.h, name: p.name, color: p.color }); if (R.gone.length > 12) R.gone.shift(); }
    if (p.play && PLAYING.includes(R.phase)) { p.on = p.wait = false; p.left = true; p.lostAt = 0; this.sim?.setOnline(id, false); } else R.players = R.players.filter((q) => q !== p);
    this.hands.delete(id); this.#sync();
  }
  #sweep() { this.R.players = this.R.players.filter((p) => !p.left); }

  #play() {
    const R = this.R; this.#sweep(); const on = R.players.filter((p) => p.on);
    if (on.filter((p) => p.cam).length < RULE.minPlayers) return this.fail('few');
    R.round++; R.result = null; R.phase = 'countdown';
    for (const p of R.players) { p.ready = false; p.play = p.on; }
    this.hands.set(this.me, this.hand);
    this.sim = new Sim(on.map((p) => ({ id: p.id, hand: this.hands.get(p.id) ?? null })), R.round);
    this.prev = null; this.acc = 0; this.t.snap = 0; this.#sync(true); return true;
  }

  // —— 房主：模擬 ——

  #pump(gap) {
    const S = this.sim, R = this.R; if (!S || this.hold || R.phase === 'result') return;
    this.acc += Math.min(gap / 1000, .25); let n = 0;
    while (this.acc >= DT) {
      this.acc -= DT; n++;
      this.prev = S.men.map((m) => m.x);
      S.input(this.me, this.hand, this.total);
      S.step();
    }
    if (R.phase === 'countdown' && S.phase !== 'countdown') { R.phase = 'play'; this.#sync(); }
    if (R.phase === 'play' && S.phase === 'end') {
      this.#sendSnap(true); R.phase = 'result';
      R.result = S.ranking().map((m) => { const p = this.p(m.id); return { ...m, name: p?.name || '', color: p?.color ?? 0, on: !!p?.on }; });
      for (const p of R.players) p.ready = false; this.#sync(); return;
    }
    const t = Date.now(); if (n && t - (this.t.snap || 0) >= NET.snap - 8) { this.t.snap = t; this.#sendSnap(); }
  }
  #sendSnap(sure) { if (!this.seats.size) return; const b = this.sim.pack(); for (const s of this.seats.values()) if (sure || s.link.buffered() < 16384) this.#raw(s.link, b, !sure); }
  #tell(o) { for (const s of this.seats.values()) this.#put(s.link, o); }
  #put(l, o) { if (l) this.#raw(l, JSON.stringify(o)); }
  #raw(l, d, fast) { this.bytes.out += d.length ?? d.byteLength; try { l.send(d, fast); } catch { /* 斷了，由心跳處理 */ } }

  // —— 有人連過來 ——

  #meet(l) {
    if (this.fresh >= NET.pending || this.st === 'idle' || this.asleep) return l.close();
    this.fresh++; let off = () => { off = noop; clearTimeout(t); this.fresh--; }; const t = setTimeout(() => { off(); l.close(); }, NET.hello);
    l.onclose = () => off();
    l.onmessage = (d) => {
      off(); l.onmessage = noop; if (this.asleep) return;
      const m = parse(d, 1024), later = () => setTimeout(() => l.close(), 1500); if (!m) return l.close();
      if (m.k === 'who') { this.#put(l, m.sid === this.sid ? { k: 'iam', ...this.#iam() } : { k: 'iam', no: true }); return later(); }
      if (m.k === 'yield') { later(); if (m.sid === this.sid && this.st === 'host' && okAddr(m.host) && this.#worse(m)) this.#stepDown(m.host, 'moved'); return; }
      if (m.k !== 'hi' || typeof m.t !== 'string' || !/^[0-9a-f]{32}$/.test(m.t) || !okAddr(m.a)) return l.close();
      if (m.p !== NET.proto || m.v !== this.ver) { this.#put(l, { k: 'no', why: 'version' }); return later(); }
      if (this.st === 'host') return this.#admit(l, m);
      if (m.sid !== this.sid || (this.hidden && this.st === 'migrate')) { this.#put(l, { k: 'no', why: 'nobody' }); return later(); }
      // 我不是房主：知道房主是誰就轉介；我自己也在懷疑房主不見了，就先請對方等
      if (this.st === 'guest' && Date.now() - this.heard < 1500) { this.#put(l, { k: 'ref', ...this.#iam() }); return later(); }
      const w = { l, m }; if (this.waiters.size >= RULE.maxPlayers) return l.close();
      this.waiters.add(w); l.onclose = () => this.waiters.delete(w); this.#put(l, { k: 'wait' });
      const M = this.M;
      if (this.st === 'migrate' && M && !M.done && m.lost && M.dialing && this.p(M.dialing)?.h === hash(m.t)) {      // 兩個人都以為對方是新房主：名單較新的說了算
        const r = Number.isInteger(m.rev) ? m.rev : 0; if (r > this.R.rev || (r === this.R.rev && this.me < M.dialing)) this.#lead(M);
      }
    };
  }
  #iam() {
    const live = this.st === 'host' || (this.st === 'guest' && Date.now() - this.heard < 1500), h = this.R && live ? this.p(this.R.hostId) : null;
    return { id: this.me, e: this.epoch, isHost: this.st === 'host', alive: live, host: this.st === 'host' ? this.node.addr : h ? h.a : null };
  }
  /** 我這個房主應該讓給對方嗎 */
  #worse(o) { return Number.isInteger(o.e) && (o.e > this.epoch || (o.e === this.epoch && o.id < this.me)); }
  /** 回覆正在等我決定的人 */
  #answer() { for (const w of [...this.waiters]) { this.waiters.delete(w); w.l.onclose = null; if (this.st === 'host') this.#admit(w.l, w.m); else { this.#put(w.l, { k: 'ref', ...this.#iam() }); setTimeout(() => w.l.close(), 1500); } } }

  /** 房主：讓一個人入座（新人、斷線回來、換房主後過來） */
  #admit(l, m) {
    const R = this.R, h = hash(m.t), no = (why) => { this.#put(l, { k: 'no', why }); setTimeout(() => l.close(), 1500); };
    if (R.ban.includes(h)) return no('kicked'); if (m.sid && m.sid !== this.sid) return no('nobody');
    if (m.lost && m.sid === this.sid && Number.isInteger(m.e) && m.e >= this.epoch && m.e < this.epoch + 50 && m.old !== this.me) this.epoch = m.e + 1;
    let p = R.players.find((q) => q.h === h);
    if (!p || p.left) {
      if (R.players.filter((q) => !q.left).length >= RULE.maxPlayers) return no('full');
      if (!p) {
        const g = R.gone.find((q) => q.h === h); R.gone = R.gone.filter((q) => q !== g);
        p = this.#player(g ? g.id : this.#newId(), this.#unique(cleanName(m.name) || '玩家'), h, m.a); R.players.push(p);
      }
    }
    const o = this.seats.get(p.id); if (o) this.#shut(o);
    const G = NET.guest, s = { id: p.id, link: l, heard: Date.now(), msgs: new Bucket(G.rate, G.burst), casts: new Bucket(G.castRate, G.castBurst), strikes: 0, flood: 0, seq: -1 };
    p.on = true; p.wait = p.left = false; p.a = m.a; p.cam = m.cam === true; if (num(m.sc, 0, 200)) p.score = Math.round(m.sc);
    this.sim?.setOnline(p.id, true); this.sim?.resync(p.id);
    R.rev++; R.epoch = this.epoch; R.hostId = this.me;
    l.onmessage = (d) => { if (s.link === l && !this.asleep) this.#take(s, d); }; l.onclose = () => { if (this.seats.get(s.id) === s) this.#lose(s, true); };
    this.#put(l, { k: 'ok', id: p.id, sid: this.sid, e: this.epoch, r: R, hold: this.hold ? Math.max(1, this.hold.until - Date.now()) : 0, snap: this.sim && R.phase !== 'lobby' ? b64(this.sim.pack()) : null });
    this.seats.set(p.id, s); this.#sync();
  }

  /** 房主：訪客的一則訊息。格式不對記一次警告，太多或狂送就請出去 */
  #take(s, d) {
    const G = NET.guest, p = this.p(s.id), bin = typeof d !== 'string'; this.bytes.in += d.length ?? d.byteLength ?? 0; s.heard = Date.now(); if (!p) return;
    if (!(bin ? s.casts : s.msgs).take()) { if (++s.flood > G.flood) this.kick(s.id); return; }
    const bad = () => { if (++s.strikes > G.strikes) this.kick(s.id); };
    if (bin) {
      const v = d instanceof ArrayBuffer && d.byteLength <= G.cast ? unpackInput(d) : null; if (!v) return bad();
      const df = (v.seq - s.seq) & 65535; if (s.seq >= 0 && (df === 0 || df > 32767)) return;      // 重複或晚到的
      s.seq = v.seq; this.hands.set(s.id, v.hand); if (this.sim && !this.hold) this.sim.input(s.id, v.hand, v.strokes); return;
    }
    const m = parse(d, G.msg); if (!m) return bad();
    if (m.k === 'p') { num(m.t, 0, 1e15) ? this.#put(s.link, { k: 'q', t: m.t }) : bad(); }
    else if (m.k === 'q') { if (!num(m.t, 0, 1e15)) bad(); }
    else if (m.k === 'cam' || m.k === 'ready') { if (typeof m.v !== 'boolean') return bad(); if (m.k === 'cam') { if (p.cam === m.v) return; p.cam = m.v; } else if (this.R.phase === 'result') p.ready = m.v; else return; this.#sync(); }
    else if (m.k === 'perf') { if (!num(m.v, 0, 200)) return bad(); const v = Math.round(m.v); if (Math.abs(v - p.score) >= 8 || (!v && p.score)) { p.score = v; this.#sync(); } }
    else if (m.k === 'bye') this.#drop(s.id, false); else if (m.k === 'away') this.#lose(s, false); else bad();
  }
  #shut(s) { const l = s.link; if (this.seats.get(s.id) === s) this.seats.delete(s.id); if (l) { l.onmessage = l.onclose = noop; setTimeout(() => l.close(), 300); } }
  /** 訪客斷線：木棍留在原地，火會慢慢熄。也可能是我自己和大家斷了，所以問問看他是不是已經有別的房主 */
  #lose(s, ask) {
    this.#shut(s); const p = this.p(s.id), t = Date.now(); if (!p || !p.on) return;
    p.on = false; p.lostAt = t; this.sim?.setOnline(p.id, false); this.hands.delete(p.id);
    if (ask && p.a) for (const d of [1500, 5000, 11000, 20000]) this.probes.push({ at: t + d, addr: p.a });
    this.probes.sort((a, b) => a.at - b.at); this.#sync();
  }
  async #who(addr, ms) {
    let l; try { l = await this.node.connect(addr, ms); } catch { return null; }
    try {
      return await new Promise((r) => {
        const t = setTimeout(() => r(null), ms); l.onclose = () => { clearTimeout(t); r(null); };
        l.onmessage = (d) => { clearTimeout(t); const m = parse(d, 1024); r(m && m.k === 'iam' && !m.no && Number.isInteger(m.e) && (m.host === null || okAddr(m.host)) ? m : null); };
        this.#put(l, { k: 'who', sid: this.sid });
      });
    } finally { l.onclose = l.onmessage = null; l.close(); }
  }
  async #suspect(addr) { const g = this.gen, m = await this.#who(addr, 3000); if (g === this.gen && this.st === 'host' && m && m.host && m.e > this.epoch) this.#stepDown(m.host, 'moved'); }

  /** 房號別名：確認它真的指向我；不是就接手，碰到另一個同房的房主就比大小 */
  async #keepAlias() {
    this.aliasBusy = true; const g = this.gen, id = NET.prefix + this.R.code, ok = () => g === this.gen && this.st === 'host' && !this.asleep; let next = 3000;
    try {
      const m = await this.#who(id, 3000); if (!ok()) return;
      if (m && m.host === this.node.addr) { next = Date.now() - (this.t.led || 0) < 180000 ? 10000 : 45000; return; }
      if (m && m.isHost && this.#worse(m)) return this.#stepDown(m.host, 'moved');
      if (m && m.isHost) { try { const l = await this.node.connect(id, 3000); this.#put(l, { k: 'yield', sid: this.sid, e: this.epoch, id: this.me, host: this.node.addr }); setTimeout(() => l.close(), 1500); } catch { /* 對方剛好不見了 */ } await wait(1200); if (!ok()) return; }
      const old = this.alias; this.alias = null; old?.close(); if (old) await wait(400); if (!ok()) return;
      const a = await this.node.claim(id, this.#aliasToken(), () => this.#canClaim()); if (!ok()) return a.close();
      this.alias = a; next = 10000;
    } catch (e) { next = e.code === 'taken' ? 8000 : 3000; } finally { this.aliasBusy = false; this.t.alias = Date.now() + next; }
  }

  // —— 訪客 ——

  /** 連到一個位址並報到。成功就入座；回傳 {k:'ok'|'ref'|'no'|'fail'|'stop'} */
  async #attempt(addr, ms, { M = null, lost = false } = {}) {
    const g = this.gen, dead = () => g !== this.gen || (M && (M.done || this.M !== M)); let l;
    try { l = await this.node.connect(addr, ms); } catch (e) { return { k: dead() ? 'stop' : 'fail', code: e.code }; }
    if (dead()) { l.close(); return { k: 'stop' }; }
    const m = await new Promise((r) => {
      let t = setTimeout(() => r(null), Math.min(ms, NET.hello)); l.onclose = () => { clearTimeout(t); r(null); };
      l.onmessage = (d) => { const m = parse(d, 65536); if (!m) return; clearTimeout(t); if (m.k === 'wait') { t = setTimeout(() => r(null), 8000); return; } l.onmessage = (d) => (l.early ||= []).push(d); r(m); };
      this.#put(l, { k: 'hi', p: NET.proto, v: this.ver, t: this.token, a: this.node.addr, name: this.name, cam: this.cam, sid: this.sid || undefined, e: this.epoch, rev: this.R ? this.R.rev : 0, lost, old: M ? M.old : 0, sc: this.score() });
    });
    const quit = (r) => { l.onclose = l.onmessage = null; l.close(); return r; };
    if (dead()) return quit({ k: 'stop' }); if (!m) return quit({ k: 'fail', code: 'unreachable' });
    if (m.k === 'ref') return quit({ k: 'ref', host: okAddr(m.host) ? m.host : null, e: m.e, alive: !!m.alive }); if (m.k === 'no') return quit({ k: 'no', why: String(m.why) });
    if (m.k !== 'ok' || !Number.isInteger(m.id) || !Number.isInteger(m.e) || typeof m.sid !== 'string' || !okRoom(m.r) || (this.sid && m.sid !== this.sid) || m.e < this.epoch) return quit({ k: 'fail', code: 'nobody' });
    this.#seated(l, m); return { k: 'ok' };
  }
  #seated(l, m) {
    const M = this.M, same = this.R && this.R.hostId === m.r.hostId, cam = this.cam; if (M) M.done = true;
    const o = this.wire; if (o && o !== l) { o.onmessage = o.onclose = null; o.close(); }
    Object.assign(this, { wire: l, sid: m.sid, epoch: m.e, me: m.id, R: m.r, st: 'guest', M: null, heard: Date.now(), sim: null, tl: new Timeline(), snap: null });
    if (m.snap) this.#gotSnap(unb64(m.snap)); this.#saveSeat(); this.#answer();
    const early = l.early || []; l.onmessage = (d) => { if (this.wire === l && !this.asleep) this.#hear(d); }; l.onclose = () => { if (this.wire === l) { this.wire = null; this.#relink(); } };
    if (m.hold > 0) { this.#openUi('left'); this.ui.until = Date.now() + Math.min(m.hold, NET.giveUp); this.ui.newHost = m.r.hostId; } else if (this.ui) { if (!same) this.ui.newHost = m.r.hostId; this.#closeUi(); }
    if (this.p(this.me)?.cam !== cam) this.#put(l, { k: 'cam', v: cam });      // 報到途中鏡頭剛好開好
    this.#changed(); for (const d of early) this.#hear(d);
  }
  /** 線斷了但還沒到 4 秒：先試著接回同一個房主 */
  async #relink() {
    const g = this.gen; await wait(250);
    while (g === this.gen && this.st === 'guest' && !this.wire && !this.asleep) {
      const a = this.p(this.R.hostId)?.a, r = a ? await this.#attempt(a, 2500, {}) : { k: 'fail' };
      if (r.k === 'ok') return; if (r.k === 'no' && r.why === 'kicked') return g === this.gen && this.#finish('kicked');
      if (r.k === 'fail' && r.code === 'nobody' && this.st === 'guest' && !this.wire && g === this.gen) return this.#migrate({ why: 'lost' });
      await wait(400);
    }
  }
  #gotSnap(b) { const s = b && unpack(b); if (!s || s.round !== (this.R.round & 255)) return; this.tl.push(s, clock()); if (!this.snap || s.t > this.snap.t) this.snap = s; }
  #hear(d) {
    this.heard = Date.now(); this.bytes.in += d.length ?? d.byteLength ?? 0;
    if (typeof d !== 'string') { if (d instanceof ArrayBuffer) this.#gotSnap(d); return; }
    const m = parse(d, 65536); if (!m) return;
    if (m.k === 'p') this.#put(this.wire, { k: 'q', t: m.t }); else if (m.k === 'q') this.rtt = Math.max(0, Date.now() - m.t);
    else if (m.k === 'room') {
      if (!okRoom(m.r) || m.r.rev < this.R.rev) return;
      const fresh = m.r.round !== this.R.round; this.R = m.r; this.epoch = m.r.epoch;
      if (fresh) { this.tl = new Timeline(); this.snap = null; if (typeof m.snap === 'string') this.#gotSnap(unb64(m.snap)); }
      this.#changed();
    }
    else if (m.k === 'go') { this.tl = new Timeline(); if (this.snap) this.tl.push(this.snap, clock()); if (this.ui) this.#closeUi(); }
    else if (m.k === 'bye') { if (m.why === 'kicked') return this.#finish('kicked'); this.#migrate({ sure: true, why: ['left', 'hidden'].includes(m.why) ? m.why : 'moved', follow: okAddr(m.host) ? m.host : null }); }
  }
  /** 等候室也送：房主要知道大家的手在哪裡，開始時才能依手的左右排位置 */
  #pushInput(t) {
    if (this.ui || this.R.phase === 'result' || t - (this.t.input || 0) < (PLAYING.includes(this.R.phase) ? NET.input : 400)) return;
    this.t.input = t; this.seq = (this.seq + 1) & 65535; if (this.wire && this.wire.buffered() < 8192) this.#raw(this.wire, packInput(this.seq, this.hand, this.total), true);
  }

  // —— 換房主 ——

  #openUi(why) { const t = Date.now(); this.ui ||= { t0: t, until: t + NET.hold, why, newHost: null, chosen: false, shown: null }; this.#tickUi(t); }
  #tickUi(t) {
    const u = this.ui, left = Math.max(0, Math.ceil((u.until - t) / 1000)), late = t > u.until + 500; if (!u.chosen && u.newHost && t >= u.t0 + NET.choose) { u.chosen = true; u.shown = null; }
    const key = left + (late ? 'late' : ''); if (u.shown === key) return; u.shown = key;
    this.emit('migrate', { state: u.chosen ? 'chosen' : 'waiting', left, newHostId: u.chosen ? u.newHost : null, why: u.why, late });
  }
  #closeUi() { const u = this.ui; this.ui = null; this.emit('migrate', { state: 'resumed', left: 0, newHostId: this.R.hostId, why: u.why, late: false }); }

  /** 房主不見了。sure＝他自己說要離開；不確定時會先試著連回去，並問問別人 */
  #migrate({ sure = false, why = 'lost', follow = null, stepped = false } = {}) {
    const l = this.wire; this.wire = null; if (l) { l.onmessage = l.onclose = null; l.close(); }
    this.ui = null;      // 新房主又離開時重新倒數
    const old = this.R.hostId; this.st = 'migrate'; const M = this.M = { sure, why, follow, stepped, old, e0: this.epoch, t0: Date.now(), done: false, dialing: 0 };
    this.#openUi(why); if (!sure && !stepped) this.#backToOld(M); this.#search(M).catch((e) => console.error(e));
  }
  async #backToOld(M) { const a = this.p(M.old)?.a; while (a && !M.done && this.M === M) { const r = await this.#attempt(a, 2500, { M }); if (r.k === 'ok' || r.k === 'stop') return; if (r.k === 'no' && r.why === 'kicked') return this.#finish('kicked'); await wait(600); } }
  async #search(M) {
    const R = this.R, live = () => !M.done && this.M === M;
    const go = async (a, id = 0) => {
      M.dialing = id; const r = await this.#attempt(a, NET.candDial, { M, lost: true }); M.dialing = 0;
      if (r.k === 'no' && r.why === 'kicked' && live()) { this.#finish('kicked'); return true; }
      if (r.k === 'ref' && r.host === this.node.addr && live() && !this.hidden && !M.stepped) { this.#lead(M); return true; }
      return r.k === 'ok' || r.k === 'stop' ? true : r;
    };
    // 照效能排；我自己如果是退下來的房主就排最後
    const cands = R.players.filter((p) => p.id !== M.old && p.id !== this.me && (p.on || p.wait) && p.a), self = this.p(this.me);
    if (!M.stepped && self) cands.push(self); cands.sort((a, b) => b.score - a.score || a.id - b.id); if (M.stepped) cands.push({ id: this.me });
    if (M.follow && await go(M.follow) === true) return;
    for (let pass = 0; live(); pass++) {
      for (let i = 0; i < cands.length && live(); i++) {
        const c = cands[i];
        if (c.id !== this.me) { let r = await go(c.a, c.id); if (r === true) return; if (r.k === 'ref' && r.host && r.host !== c.a && r.e > M.e0) r = await go(r.host); if (r === true) return; continue; }
        const v = await this.#mayLead(M, i === 0 && pass === 0); if (!live()) return; if (v === true) return this.#lead(M); if (v && await go(v) === true) return;
      }
      if (live() && await go(NET.prefix + R.code) === true) return; await wait(700);
    }
  }
  /** 我可以當房主嗎：true、false，或另一個房主的位址。避免只有我自己斷線時，變成兩個房主 */
  async #mayLead(M, top) {
    if (this.hidden) return false; if (M.sure && !M.stepped && M.why !== 'moved' && top) return true;
    const min = M.stepped ? 12000 : M.sure ? 0 : 2500, l = this.R.players.filter((p) => p.id !== this.me && !p.left && p.a).map((p) => p.a), live = () => !M.done && this.M === M;
    let left = l.length, host = null, alive = false, net = null; const lost = () => [...this.waiters].some((w) => w.m.lost);
    if (!lost() && !await this.node.ping()) return false; if (!live()) return false;      // 自己的網路不通，不能說是房主不見了
    for (const a of l) this.#who(a, 3000).then((m) => { left--; if (!m) return; if (m.host && m.e > this.epoch) host = m.host; else if (m.alive && m.e === this.epoch && !M.sure) alive = true; });
    for (;;) {
      if (!live()) return false; if (host) return host; if (alive) return false;
      if (Date.now() - M.t0 >= min) { if (lost()) return true; if (!left && net === null) { net = 0; this.node.ping().then((v) => { net = v; }); } if (net) return true; if (net === false) return false; }
      await wait(40);
    }
  }
  /** 接手當房主：拿最後一份快照接著跑，倒數完再繼續 */
  #lead(M) {
    if (M.done || this.M !== M) return; M.done = true; this.M = null; const R = this.R, t = Date.now();
    this.st = 'host'; this.epoch++; this.seats = new Map(); this.probes = []; this.t.led = this.t.alias = t; this.acc = 0; this.prev = null; this.hands.clear();
    this.hold = { until: Math.max(this.ui.t0 + NET.hold, t + 1000) }; this.ui.until = this.hold.until; this.ui.newHost = this.me;
    this.sim = R.phase === 'lobby' ? null : this.snap ? Sim.load(this.snap) : this.sim;
    for (const p of R.players) {
      if (p.id === this.me) { p.on = true; p.wait = false; p.a = this.node.addr; p.cam = this.cam; }
      else if (p.on) { p.on = false; p.lostAt = t; p.wait = p.id !== M.old; p.gone = p.id === M.old && M.why === 'left'; }
    }
    if (!this.sim && PLAYING.includes(R.phase)) R.phase = 'lobby';
    // 最後一刻換房主：舊房主可能已經算完但來不及公布
    if (this.sim) for (const m of this.sim.men) this.sim.setOnline(m.id, !!this.p(m.id)?.on);
    this.#tickUi(t); this.#answer(); this.#sync();
  }
  /** 倒數完：繼續。還沒連上的人從現在開始算保留時間；說要離開的原房主直接移除 */
  #resume() { const t = Date.now(); this.hold = null; for (const p of [...this.R.players]) if (!p.on && !p.left) { p.wait = false; p.lostAt = t; if (p.gone) this.#drop(p.id, true); } this.#tell({ k: 'go' }); this.#closeUi(); this.#sync(); }
  /** 不再當房主：切到背景太久、關頁，或發現已經有新房主。之後變成一般玩家回到房間 */
  #stepDown(follow, why) {
    if (this.st !== 'host') return;
    for (const s of [...this.seats.values()]) { this.#put(s.link, { k: 'bye', why, host: follow || undefined }); this.#shut(s); }
    this.alias?.close(); this.alias = null; this.hold = null; this.probes = [];
    if (this.sim) { this.snap = unpack(this.sim.pack()); this.tl = new Timeline(); this.tl.push(this.snap, clock()); }
    this.#migrate({ stepped: true, why, follow });
  }

  // —— 畫面 ——

  /** 每個畫面幀呼叫。回傳這一刻的樣子；沒有在玩時是 null。men 由左到右 */
  frame() {
    this.run(); const R = this.R; if (!R || R.phase === 'lobby') return null;
    let s, x = null, rise, late = 0, b = null, k = 0;
    if (this.isHost) {
      if (!this.sim) return null;
      s = this.sim; rise = s.rise; k = this.hold || s.phase === 'end' ? 1 : Math.min(1, this.acc / DT);
      if (this.prev?.length === s.men.length) x = s.men.map((m, i) => this.prev[i] + (m.x - this.prev[i]) * k);
    } else {
      const T = this.tl.at(clock()); if (!T) return null;
      s = T.a; b = T.b; k = Math.min(1, T.k);
      if (b && b.men.length === s.men.length) { x = s.men.map((m, i) => m.x + (b.men[i].x - m.x) * k); rise = s.rise.map((v, i) => v + (b.rise[i] - v) * k); } else { b = null; rise = s.rise; }
      late = this.ui || !b ? 0 : (b.t - s.t) / 1000 * k;
    }
    const mix = (i, key) => { const v = s.men[i][key]; return b ? v + (b.men[i][key] - v) * k : v; };
    return {
      phase: R.phase, rise, pre: Math.max(0, s.pre - (s.phase === 'countdown' ? late : 0)), left: R.phase === 'result' ? 0 : Math.max(0, s.left - (s.phase === 'play' ? late : 0)),
      men: s.men.map((m, i) => ({ id: m.id, x: x ? x[i] : m.x, hz: mix(i, 'hz'), fire: mix(i, 'fire'), avg: m.avg, strokes: m.strokes, on: m.on, seen: m.seen, pushed: (b && k > .5 ? b.men[i] : m).pushed, temp: tempAt(rise, x ? x[i] : m.x) })),
    };
  }
}

/** 局中即時名次（用目前的火，不是最後平均） */
export const liveRank = (men) => rank(men.map((m) => ({ id: m.id, fire: m.fire })));

/** 房主送來的房間資料，形狀和範圍都要對，否則不收 */
function okRoom(r) {
  const int = Number.isInteger, bool = (v) => typeof v === 'boolean', name = (v) => typeof v === 'string' && v.length <= 40;
  return !!r && typeof r === 'object' && [r.rev, r.epoch, r.hostId, r.round, r.nextId].every(int) && okCode(r.code) && ['lobby', 'countdown', 'play', 'result'].includes(r.phase)
    && Array.isArray(r.gone) && Array.isArray(r.ban) && Array.isArray(r.players) && r.players.length <= RULE.maxPlayers * 3
    && r.players.every((p) => p && int(p.id) && name(p.name) && [p.on, p.cam, p.ready, p.play, p.left].every(bool) && int(p.color) && p.color >= 0 && p.color < RULE.maxPlayers && num(p.score, 0, 200) && typeof p.h === 'string' && okAddr(p.a))
    && (r.result === null || (Array.isArray(r.result) && r.result.length <= RULE.maxPlayers && r.result.every((m) => m && int(m.id) && name(m.name) && int(m.color) && m.color >= 0 && m.color < RULE.maxPlayers && num(m.fire, 0, 1000) && int(m.rank) && num(m.strokes, 0, 65535) && bool(m.on))));
}
