// 畫面文字與面板。只負責 DOM，不管規則。

import { GAME } from './config.js';

const $ = (id) => document.getElementById(id);

export const ERRORS = {
  denied: ['沒有鏡頭權限', '請點網址列的鏡頭或鎖頭圖示，把鏡頭改成「允許」，再按下面的按鈕。手機也要在系統設定裡允許瀏覽器使用相機。'],
  missing: ['找不到鏡頭', '這台裝置沒有可用的鏡頭。請接上鏡頭，或改用手機開啟。'],
  busy: ['鏡頭被其他程式用掉了', '請關掉視訊會議、相機或其他用到鏡頭的分頁，再試一次。'],
  insecure: ['這個網址不能使用鏡頭', '瀏覽器只允許 https 網址或 localhost 使用鏡頭。請改用 https 開頭的網址。'],
  unsupported: ['這個瀏覽器不能使用鏡頭', '如果是從 LINE、Facebook 等 App 裡打開的，請改用 Safari 或 Chrome 開啟。'],
  camera: ['鏡頭沒有畫面', '鏡頭已連線，但沒有傳來影像。請重新接上鏡頭或重開瀏覽器，再試一次。'],
  ended: ['鏡頭中斷了', '可能是鏡頭被拔掉，或被系統收回。確認後再開啟一次。'],
  model: ['手部偵測載入失敗', '請檢查網路後再試一次。第一次開啟要下載約 19 MB。'],
  old: ['瀏覽器版本太舊', '手部偵測需要較新的瀏覽器。請更新 Chrome、Edge、Firefox，或 iOS 16.4 以上的 Safari。'],
};

const READY_HINT = {
  none: '雙手合掌，指尖朝鏡頭',
  apart: '兩手再靠近，掌心相貼',
  far: '手離鏡頭近一點',
  one: '看到手了，合掌、指尖朝鏡頭',
  hold: '很好，保持住',
};

export class UI {
  constructor() {
    this.el = Object.fromEntries(['start', 'loading', 'error', 'result', 'hud', 'time', 'count', 'temp', 'tempFill',
      'gauge', 'hint', 'big', 'loadText', 'loadBar', 'errTitle', 'errText', 'resTitle', 'resMain', 'resUnit', 'resRounds',
      'resBest', 'resNote', 'again', 'open', 'retryCam', 'close', 'startBest', 'notice', 'mute'].map((k) => [k, $(k)]));
    this.cache = {};
  }

  #text(key, value) {
    if (this.cache[key] === value) return;
    this.cache[key] = value;
    this.el[key].textContent = value;
  }

  /** start / loading / error / result / game */
  show(panel) {
    if (this.panel === panel) return;
    this.panel = panel;
    for (const k of ['start', 'loading', 'error', 'result']) this.el[k].hidden = k !== panel;
    this.el.hud.hidden = panel !== 'game' && panel !== 'result';
    document.body.dataset.panel = panel;
    ({ error: this.el.retryCam, result: this.el.again })[panel]?.focus({ preventScroll: true });
  }

  loading(text, ratio) { this.show('loading'); this.#text('loadText', text); this.el.loadBar.style.transform = `scaleX(${ratio})`; }

  error(kind) {
    const [title, text] = ERRORS[kind] ?? ERRORS.camera;
    this.#text('errTitle', title); this.#text('errText', text);
    this.show('error');
  }

  notice(text) { this.#text('notice', text); this.el.notice.hidden = !text; }

  muted(on) { this.el.mute.setAttribute('aria-pressed', String(on)); }

  best(best) {
    this.#text('startBest', best ? `個人最佳 ${best.seconds.toFixed(2)} 秒，鑽了 ${best.rounds} 下` : '');
  }

  /** 每格更新 HUD；內容沒變就不碰 DOM */
  hud(game, now, { hint, handsLost, cooling }) {
    const ms = game.remainingMs(now);
    this.#text('time', (Math.ceil(ms / 100) / 10).toFixed(1));
    this.#text('count', String(game.rounds));
    this.#text('temp', `${game.tempC}°C`);
    const heat = Math.round(game.heat * 200) / 200;
    if (this.cache.heat !== heat) {
      this.cache.heat = heat;
      this.el.tempFill.style.setProperty('--heat', heat);
      this.el.gauge.setAttribute('aria-valuenow', game.tempC);
    }
    this.el.hud.classList.toggle('urgent', game.phase === 'playing' && ms < 3000);

    let line = '', big = '';
    if (game.phase === 'waiting') line = READY_HINT[hint] ?? READY_HINT.none;
    else if (game.phase === 'countdown') { line = '指尖朝鏡頭，數到開始就前後搓'; big = String(game.countdownNumber(now)); }
    else if (game.phase === 'playing') {
      if (now - game.since < 700) big = '開始！';
      line = handsLost ? '看不到手，快回到鏡頭前' : cooling ? '別停，溫度在下降' : game.heat > .75 ? '快起火了，再快一點' : '前後搓，越快越好';
    }
    this.#text('hint', line);
    if (this.cache.big !== big) {
      this.#text('big', big);
      this.el.big.classList.remove('pop'); void this.el.big.offsetWidth; this.el.big.classList.add('pop');
    }
  }

  result(r, best) {
    const { el } = this;
    el.result.dataset.kind = r.success ? 'success' : 'fail';
    if (r.success) {
      this.#text('resTitle', '起火了！');
      this.#text('resMain', r.seconds.toFixed(2)); this.#text('resUnit', '秒');
      this.#text('resRounds', `鑽了 ${r.rounds} 下`);
      this.#text('resBest', r.record ? '新紀錄！這是你的個人最佳' : `個人最佳 ${best.seconds.toFixed(2)} 秒，鑽了 ${best.rounds} 下`);
      this.#text('resNote', '');
      this.#text('again', '再玩一次');
    } else {
      this.#text('resTitle', '下雨了');
      this.#text('resMain', String(r.rounds)); this.#text('resUnit', '下');
      this.#text('resRounds', '10 秒內沒有起火');
      this.#text('resBest', best ? `個人最佳 ${best.seconds.toFixed(2)} 秒，鑽了 ${best.rounds} 下` : '');
      this.#text('resNote', r.heat > .7 ? '就差一點，煙都冒出來了' : `大約要 ${Math.ceil(1 / GAME.heatPerHalfStroke / 2)} 下才會起火，中間別停`);
      this.#text('again', '重試');
    }
    this.show('result');
  }
}
