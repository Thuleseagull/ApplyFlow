/**
 * 投递主循环：跑在渲染进程里，直接操作 webview
 * 依赖 window.JBFilters / JBPace / JBBoss（同一页面中先加载）
 */
(function (root) {
  class StopSignal extends Error {
    constructor(reason) {
      super(reason || '已停止');
      this.name = 'StopSignal';
      this.code = 'STOPPED';
    }
  }

  class RiskSignal extends Error {
    constructor(word) {
      super('检测到风控提示：' + word);
      this.name = 'RiskSignal';
      this.code = 'RISK';
      this.word = word;
    }
  }

  class Runner {
    constructor(opts) {
      const o = opts || {};
      this.webview = o.webview || null;
      this.cfg = o.config || {};
      this.pacer = new root.JBPace.Pacer(this.cfg.paceLevel);
      this.onLog = o.onLog || function () {};
      this.onProgress = o.onProgress || function () {};
      this.onDelivered = o.onDelivered || function () {};
      this.delivered = o.delivered || [];
      this.todayCount = Number(o.todayCount) || 0;
      this.running = false;
      this.shouldStop = false;
      this.listUrl = '';
      this.startedOnDetail = false;
      this.ctx = root.JBFilters.buildContext(this.delivered);
      this.stats = { ok: 0, fail: 0, skip: 0, planned: 0, pages: 0 };
    }

    log(msg, level) {
      this.onLog(msg, level || 'info');
    }

    progress() {
      this.onProgress({
        ...this.stats,
        today: this.todayCount + this.stats.ok,
        maxPerDay: Number(this.cfg.maxPerDay) || 0,
        maxPerRound: Number(this.cfg.maxPerRound) || 0
      });
    }

    async exec(method, arg) {
      if (!this.webview) throw new Error('页面还没准备好');
      const code = root.JBBoss.buildScript(method, arg);
      return this.webview.executeJavaScript(code, true);
    }

    async sleep(ms) {
      const step = 200;
      let left = ms;
      while (left > 0) {
        if (this.shouldStop) throw new StopSignal();
        await root.JBPace.sleep(Math.min(step, left));
        left -= step;
      }
    }

    stop() {
      this.shouldStop = true;
    }

    async poll(fn, timeoutMs, intervalMs, label) {
      const deadline = Date.now() + timeoutMs;
      let lastErr = null;
      while (Date.now() < deadline) {
        if (this.shouldStop) throw new StopSignal();
        try {
          const v = await fn();
          if (v) return v;
        } catch (err) {
          lastErr = err;
        }
        await this.sleep(intervalMs || 400);
      }
      if (lastErr) throw lastErr;
      throw new Error(label || '等待超时');
    }

    async preflight() {
      let p = null;
      try {
        p = await this.exec('probe');
      } catch (err) {
        throw new Error('读不到页面状态，请确认左侧页面已打开（' + (err && err.message) + '）');
      }
      if (!p) throw new Error('页面无响应');
      if (p.needLogin) throw new Error('还没登录 Boss 直聘，请先在左侧页面扫码登录');
      if (p.risk) throw new RiskSignal(p.risk);
      if (!p.onList && !p.onDetail) {
        const page = p.pageAddress ? '（当前页 ' + p.pageAddress + '）' : '';
        throw new Error('未识别为 BOSS 职位列表或详情页' + page);
      }
      this.listUrl = p.url;
      this.startedOnDetail = !!p.onDetail;
      return p;
    }

    /** 回到列表页并确认列表真的渲染出来了 */
    async ensureBackToList() {
      const onListNow = async () => {
        try {
          const p = await this.exec('probe');
          return p && p.onList;
        } catch (e) {
          return false;
        }
      };
      if (await onListNow()) return true;
      try {
        await this.exec('back');
      } catch (e) {}
      try {
        await this.poll(onListNow, 8000, 500, '');
        return true;
      } catch (e) {}
      if (this.listUrl && this.webview) {
        try {
          this.log('列表没回来，重新载入原列表页', 'warn');
          this.webview.loadURL(this.listUrl);
          await this.poll(onListNow, 15000, 800, '');
          return true;
        } catch (err) {}
      }
      return false;
    }

    async deliverOne(card) {
      await this.pacer.takeDetailToken((ms) => {
        this.log(`达到每分钟上限，等 ${Math.round(ms / 1000)} 秒`, 'warn');
      });
      await this.sleep(this.pacer.ms('beforeClick'));

      const c = await this.exec('click', card.jobId);
      if (c && c.risk) throw new RiskSignal(c.risk);
      if (!c || !c.ok) {
        const skipReasons = {
          'no-action-button': '未识别到投递或沟通按钮，可打开目标岗位详情页查看',
          'already-applied': '网页显示已投递',
          'disabled-action': '网页按钮暂不可用'
        };
        if (c && skipReasons[c.reason]) {
          this.stats.skip += 1;
          this.log(`跳过：${card.title} —— ${skipReasons[c.reason]}`, 'warn');
          this.pacer.noteSuccess();
          return 'skip';
        }
        throw new Error('没能操作投递或沟通按钮');
      }

      if (c.action === 'apply') {
        return this.confirmApplication(card);
      }

      await this.sleep(900);

      // 关掉「发送自定义招呼语」时只用站点默认招呼，不再清空输入框发空消息
      let sent = { ok: true, via: 'click-only' };
      if (this.cfg.sendGreeting !== false) {
        sent = { ok: false, reason: 'timeout' };
        for (let attempt = 0; attempt < 3; attempt += 1) {
          sent = await this.exec('send', this.cfg.greeting || '');
          if (sent && sent.risk) throw new RiskSignal(sent.risk);
          if (sent && (sent.ok || sent.reason !== 'no-input')) break;
          await this.sleep(800);
        }
      }

      if (!sent || !sent.ok) {
        if (sent && sent.reason === 'no-input') {
          const p = await this.exec('probe').catch(() => null);
          if (p && p.onList) {
            this.stats.skip += 1;
            this.log(`跳过：点开没进聊天（${card.title}）`, 'warn');
            return 'skip';
          }
          throw new Error('聊天框没找到（可能弹出了别的窗口）');
        }
        throw new Error('招呼语没发出去（' + (sent && sent.reason) + '）');
      }

      await this.sleep(this.pacer.ms('afterSend'));
      return this.recordDelivered(card, sent.via);
    }

    async confirmApplication(card) {
      try {
        const status = await this.poll(async () => {
          const result = await this.exec('applyStatus', card.jobId);
          return result && (result.applied || result.risk) ? result : null;
        }, 5000, 400, '等待投递结果超时');
        if (status.risk) throw new RiskSignal(status.risk);
      } catch (err) {
        if (err && err.code === 'RISK') throw err;
        const pending = new Error(`${card.title} 已点「立即投递」，请在网页上核对结果或完成确认`);
        pending.code = 'APPLICATION_PENDING';
        throw pending;
      }
      return this.recordDelivered(card, 'apply-confirmed');
    }

    async recordDelivered(card, via) {
      const row = {
        jobId: card.jobId,
        title: card.title,
        company: card.company,
        salary: card.salaryText || '',
        city: card.city || '',
        url: card.url || '',
        at: Date.now(),
        platform: 'boss',
        via: via || ''
      };
      this.stats.ok += 1;
      this.pacer.noteSuccess();
      this.ctx.deliveredIds.add(String(card.jobId));
      if (card.company) this.ctx.deliveredCompanies.add(root.JBFilters.companyKey(card.company));
      this.onDelivered(row);
      this.log(`已投递 ${card.title} · ${card.company} ${card.salaryText || ''}`, 'ok');
      this.progress();

      // 投完必须回到列表，否则下一轮抓不到岗位
      if (!this.startedOnDetail) {
        const backOk = await this.ensureBackToList();
        if (!backOk) this.log('没回到列表页，下一步会再试', 'warn');
      }
      return 'ok';
    }

    async flipPage() {
      const res = await this.exec('nextPage');
      if (!res || !res.ok) {
        this.log('没有下一页了', 'info');
        return false;
      }
      await this.sleep(this.pacer.ms('pageFlip'));
      await this.poll(async () => {
        const cards = await this.exec('collect').catch(() => []);
        return cards && cards.length > 0;
      }, 12000, 600, '翻页后列表没加载出来');
      return true;
    }

    async run(options) {
      const opts = options || {};
      let maxOne = !!opts.maxOne;
      if (this.running) return { ok: false, reason: 'already-running' };
      this.running = true;
      this.shouldStop = false;
      this.stats = { ok: 0, fail: 0, skip: 0, planned: 0, pages: 0 };
      this.pacer.setLevel(this.cfg.paceLevel);

      const maxPerRound = Number(this.cfg.maxPerRound) || 40;
      const maxPerDay = Number(this.cfg.maxPerDay) || 80;
      const dryRun = !!this.cfg.dryRun;

      try {
        const p = await this.preflight();
        maxOne = maxOne || this.startedOnDetail;
        const autoNextPage = this.cfg.autoNextPage && !this.startedOnDetail;
        this.log(this.startedOnDetail ? '已连接当前职位详情页' : `已连接列表页，识别到 ${p.cards} 个岗位卡片`, 'info');
        if (dryRun) this.log('干跑模式：只识别和过滤岗位', 'warn');
        this.progress();

        let page = 1;
        let deliveredThisRun = 0;
        const handled = new Set();
        const counted = new Set();
        const advancePage = async () => {
          if (!(await this.flipPage())) return false;
          page += 1;
          handled.clear();
          counted.clear();
          await this.sleep(this.pacer.ms('pageFlipShort'));
          return true;
        };
        let lastLoggedPage = 0;
        const maxPages = Number(this.cfg.maxPages) || 8;

        while (true) {
          if (this.shouldStop) break;
          if (deliveredThisRun >= maxPerRound) {
            this.log(`本轮已达上限 ${maxPerRound} 个，收工`, 'warn');
            break;
          }
          if (this.todayCount + this.stats.ok >= maxPerDay) {
            this.log(`今天已达上限 ${maxPerDay} 个，收工`, 'warn');
            break;
          }

          this.stats.pages = page;
          const cards = await this.exec('collect');

          if (!cards || !cards.length) {
            this.log(`第 ${page} 页没识别到岗位卡片`, 'warn');
            if (!autoNextPage || page >= maxPages) break;
            if (!(await advancePage())) break;
            continue;
          }

          const { pending, skipped } = root.JBFilters.pickPending(cards, this.cfg, this.ctx);

          const reasonCount = {};
          let newSkips = 0;
          for (const s of skipped) {
            const id = s.card && s.card.jobId;
            if (!id) {
              newSkips += 1;
              reasonCount[s.reason] = (reasonCount[s.reason] || 0) + 1;
              continue;
            }
            if (counted.has(id) || handled.has(id)) continue;
            // 自己刚投过的也会被过滤掉，那不是「跳过」，不要计入统计
            if (s.reason === '本地已投过') continue;
            counted.add(id);
            newSkips += 1;
            reasonCount[s.reason] = (reasonCount[s.reason] || 0) + 1;
          }
          this.stats.skip += newSkips;

          if (lastLoggedPage !== page) {
            this.log(`第 ${page} 页：${cards.length} 个岗位，本次可投 ${pending.length}，累计跳过 ${newSkips}`, 'info');
            const detail = Object.keys(reasonCount).map((k) => `${k}×${reasonCount[k]}`).join('，');
            if (detail) this.log('跳过原因：' + detail, 'mute');
            lastLoggedPage = page;
          }
          this.progress();

          // 每次只取下一个没处理过的岗位，投完重新抓列表——这样能吃到大列表的滚动加载，也不怕列表重排
          const card = pending.find((c) => !handled.has(c.jobId));

          if (!card) {
            if (!autoNextPage) break;
            if (page >= maxPages) {
              this.log(`已翻 ${page} 页，到达设定页数上限`, 'info');
              break;
            }
            this.log(`第 ${page} 页可投的都处理完了，翻下一页`, 'info');
            if (!(await advancePage())) break;
            continue;
          }

          if (dryRun) {
            handled.add(card.jobId);
            this.stats.planned += 1;
            deliveredThisRun += 1;
            this.log(`[干跑] ${card.actionLabel || '未识别到投递或沟通按钮'} · ${card.title} · ${card.company} · ${card.salaryText || '薪资未识别'}`, 'plan');
            this.progress();
            if (maxOne) return this.finish();
            continue;
          }

          try {
            const r = await this.deliverOne(card);
            handled.add(card.jobId);
            if (r === 'ok') deliveredThisRun += 1;
          } catch (err) {
            handled.add(card.jobId);
            if (err && ['RISK', 'STOPPED', 'APPLICATION_PENDING'].includes(err.code)) throw err;
            this.stats.fail += 1;
            this.log(`失败：${card.title} —— ${err.message}`, 'error');
            const fails = this.pacer.noteFail();
            if (this.pacer.shouldFuse()) {
              const mins = this.pacer.fuseMinutes();
              this.log(`连续失败 ${fails} 次，暂停 ${mins} 分钟（防封），期间请勿手动操作页面`, 'error');
              await this.ensureBackToList().catch(() => {});
              await this.sleep(mins * 60000);
              this.pacer.fails = 0;
            } else if (!this.startedOnDetail) {
              await this.ensureBackToList().catch(() => {});
            }
          }

          if (maxOne) return this.finish();

          if (!this.shouldStop) {
            await this.sleep(this.pacer.ms('afterBack'));
          }
        }

        return this.finish();
      } catch (err) {
        if (err && err.code === 'STOPPED') return this.finish();
        if (err && err.code === 'RISK') {
          this.log('⛔ ' + err.message + '，已自动停止。请手动处理验证后再继续', 'error');
          return this.finish(err);
        }
        this.log('运行中断：' + (err && err.message ? err.message : err), 'error');
        return this.finish(err);
      } finally {
        this.running = false;
        this.shouldStop = false;
        this.progress();
      }
    }

    finish(err) {
      const head = err ? '已中断' : '本轮结束';
      const text = `${head}。成功 ${this.stats.ok}，跳过 ${this.stats.skip}，失败 ${this.stats.fail}` +
        (this.cfg.dryRun ? `，干跑预演 ${this.stats.planned}` : '');
      this.log(text, 'info');
      return { ok: !err, stats: { ...this.stats }, error: err ? err.message : '' };
    }
  }

  root.JBRunner = { Runner, StopSignal, RiskSignal };
})(typeof window !== 'undefined' ? window : globalThis);
