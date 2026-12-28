// 遊戲狀態機。純邏輯：只吃時間戳和「新增的單向次數」，不碰畫面。

import { GAME as G } from './config.js';

export const Phase = Object.freeze({
  Waiting: 'waiting', Countdown: 'countdown', Playing: 'playing',
  Success: 'success', Fail: 'fail',
});

export class Game {
  constructor(best = null) { this.best = best; this.reset(0); }

  /** 回到等待就位，回合資料全部清掉（保留最佳紀錄）。 */
  reset(now) {
    this.phase = Phase.Waiting;
    this.since = now;
    this.last = now;
    this.halfStrokes = 0;
    this.heat = 0;
    this.lastStrokeAt = now;
    this.lastHandsAt = now;
    this.result = null;
  }

  get rounds() { return Math.floor(this.halfStrokes / 2); }
  get tempC() { return Math.round(G.minTempC + (G.maxTempC - G.minTempC) * this.heat); }

  remainingMs(now) {
    if (this.phase === Phase.Playing) return Math.max(0, G.roundMs - (now - this.since));
    if (this.phase === Phase.Success) return G.roundMs - this.result.seconds * 1000;
    return this.phase === Phase.Fail ? 0 : G.roundMs;
  }

  countdownNumber(now) {
    return Math.max(1, Math.ceil((G.countdownMs - (now - this.since)) / 1000));
  }

  /**
   * @param input {ready, handsSeen, halfStrokes}
   * @returns {string|null} 這一次更新發生的事件：countdown / cancel / start / success / fail
   */
  update(now, { ready = false, handsSeen = false, halfStrokes = 0 } = {}) {
    const from = this.last;
    this.last = now;
    if (handsSeen) this.lastHandsAt = now;

    if (this.phase === Phase.Waiting) {
      if (!ready) return null;
      this.#enter(Phase.Countdown, now);
      this.lastHandsAt = now;
      return 'countdown';
    }

    if (this.phase === Phase.Countdown) {
      if (now - this.lastHandsAt > G.countdownLostMs) { this.reset(now); return 'cancel'; }
      if (now - this.since < G.countdownMs) return null;
      this.#enter(Phase.Playing, now);
      this.lastStrokeAt = now;
      return 'start';
    }

    // 下雨把餘溫澆熄
    if (this.phase === Phase.Fail) this.heat = Math.max(0, this.heat - G.rainCoolPerSecond * (now - from) / 1000);
    if (this.phase !== Phase.Playing) return null;

    const elapsed = now - this.since;
    const inTime = elapsed <= G.roundMs;
    // 先算停下來的降溫，只算超過寬限的那一段
    const coolFrom = Math.max(from, this.lastStrokeAt + G.idleGraceMs);
    if (now > coolFrom) this.heat = Math.max(0, this.heat - G.coolPerSecond * (now - coolFrom) / 1000);

    if (halfStrokes > 0 && inTime) {
      this.halfStrokes += halfStrokes;
      this.heat = Math.min(1, this.heat + halfStrokes * G.heatPerHalfStroke);
      this.lastStrokeAt = now;
    }
    if (inTime && this.heat >= 1 - 1e-9) {
      const seconds = Math.round(elapsed / 10) / 100;
      const record = !this.best || seconds < this.best.seconds;
      if (record) this.best = { seconds, rounds: this.rounds };
      this.result = { success: true, seconds, rounds: this.rounds, record };
      this.#enter(Phase.Success, now);
      return 'success';
    }
    if (elapsed >= G.roundMs) {
      this.result = { success: false, rounds: this.rounds, heat: this.heat };
      this.#enter(Phase.Fail, now);
      return 'fail';
    }
    return null;
  }

  #enter(phase, now) { this.phase = phase; this.since = now; }
}
