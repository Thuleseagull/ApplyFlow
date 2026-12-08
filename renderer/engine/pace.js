/**
 * 节奏控制：随机间隔 + 每分钟令牌桶 + 连续失败熔断
 * 参数取自原版实战值（T1/T2/T3 及详情频次限制）
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JBPace = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const BASE = {
    listToNext: { min: 1, max: 6 },
    beforeClick: { min: 0.5, max: 2 },
    afterSend: { min: 2, max: 3.5 },
    afterBack: { min: 1, max: 2.5 },
    pageFlip: { min: 3, max: 8 },
    pageFlipShort: { min: 1, max: 2 },
    popupDismiss: { min: 0.8, max: 2 },
    detailPerMinute: 10,
    fuseAfterFails: 3,
    fuseWaitMinutes: [5, 8, 13]
  };

  const LEVEL_FACTOR = { cautious: 1.8, normal: 1, fast: 0.65 };

  const LEVEL_LABEL = {
    cautious: '谨慎（间隔约 2 倍，最安全）',
    normal: '正常（推荐）',
    fast: '激进（间隔约 0.65 倍，风险高）'
  };

  function randomBetween(min, max) {
    const lo = Number(min) || 0;
    const hi = Math.max(lo, Number(max) || lo);
    return lo + Math.random() * (hi - lo);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
  }

  class Pacer {
    constructor(level) {
      this.setLevel(level);
      this.fails = 0;
      this.tokens = BASE.detailPerMinute;
      this.lastRefill = Date.now();
      this.detailCount = 0;
    }

    setLevel(level) {
      this.level = LEVEL_FACTOR[level] ? level : 'normal';
      this.factor = LEVEL_FACTOR[this.level];
      return this;
    }

    /** 取某个动作的随机毫秒数 */
    ms(key) {
      const range = BASE[key] || BASE.listToNext;
      return Math.round(randomBetween(range.min, range.max) * 1000 * this.factor);
    }

    async wait(key) {
      await sleep(this.ms(key));
    }

    async waitMs(ms) {
      await sleep(ms);
    }

    /** 每分钟详情数上限的令牌桶；超出则等到下一个窗口 */
    async takeDetailToken(onWait) {
      const now = Date.now();
      const elapsed = now - this.lastRefill;
      if (elapsed > 60000) {
        const rounds = Math.floor(elapsed / 60000);
        this.tokens = Math.min(BASE.detailPerMinute, this.tokens + rounds * BASE.detailPerMinute);
        this.lastRefill = now;
      }
      if (this.tokens >= 1) {
        this.tokens -= 1;
        this.detailCount += 1;
        return true;
      }
      const waitMs = Math.max(1500, 61000 - elapsed) * this.factor;
      if (typeof onWait === 'function') {
        onWait(Math.round(waitMs));
      }
      await sleep(waitMs);
      this.lastRefill = Date.now();
      this.tokens = BASE.detailPerMinute - 1;
      this.detailCount += 1;
      return true;
    }

    noteSuccess() {
      this.fails = 0;
    }

    noteFail() {
      this.fails += 1;
      return this.fails;
    }

    shouldFuse() {
      return this.fails >= BASE.fuseAfterFails;
    }

    fuseMinutes() {
      const idx = Math.min(this.fails - BASE.fuseAfterFails, BASE.fuseWaitMinutes.length - 1);
      return BASE.fuseWaitMinutes[Math.max(0, idx)];
    }
  }

  return {
    BASE,
    LEVEL_FACTOR,
    LEVEL_LABEL,
    randomBetween,
    sleep,
    Pacer
  };
});
