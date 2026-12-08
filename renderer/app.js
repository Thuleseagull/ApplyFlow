(function () {
  const $ = (id) => document.getElementById(id);
  const wv = $('wv');
  const BOSS_HOME = 'https://www.zhipin.com/web/geek/job';

  let info = null;
  let store = null;
  let runner = null;
  let running = false;
  let logLines = [];
  let connTimer = null;
  let wvReady = false;
  let fullscreen = false;

  const VALUE_FIELDS = {
    greeting: 'text',
    includeTitle: 'list',
    excludeTitle: 'list',
    cityKeywords: 'list',
    companyBlacklist: 'list',
    salaryMinK: 'num',
    maxPerRound: 'num',
    maxPerDay: 'num',
    maxPages: 'num'
  };

  const FIELD_BOOL = ['sendGreeting', 'autoNextPage', 'skipChated', 'skipSameCompany', 'dryRun'];

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function splitList(value) {
    return String(value || '')
      .split(/[,，;；\n]/)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  function log(msg, level) {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const lv = level || 'info';
    logLines.push('[' + time + '] ' + msg);
    if (logLines.length > 800) logLines = logLines.slice(-800);

    const box = $('log');
    const line = document.createElement('div');
    line.className = 'line ' + lv;
    line.innerHTML = '<span class="t">' + time + '</span><span>' + escapeHtml(msg) + '</span>';
    box.appendChild(line);
    while (box.childElementCount > 400) box.removeChild(box.firstElementChild);
    box.scrollTop = box.scrollHeight;
  }

  function fillForm(cfg) {
    const c = cfg || {};
    for (const [key, kind] of Object.entries(VALUE_FIELDS)) {
      const el = $(key);
      if (!el) continue;
      if (kind === 'list') el.value = Array.isArray(c[key]) ? c[key].join(', ') : String(c[key] || '');
      else if (kind === 'num') el.value = c[key] == null ? '' : c[key];
      else el.value = String(c[key] == null ? '' : c[key]);
    }
    for (const id of FIELD_BOOL) {
      const el = $(id);
      if (el) el.checked = !!c[id];
    }
    const pace = $('paceLevel');
    pace.innerHTML = '';
    for (const key of Object.keys(window.JBPace.LEVEL_LABEL)) {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = window.JBPace.LEVEL_LABEL[key];
      pace.appendChild(opt);
    }
    pace.value = window.JBPace.LEVEL_FACTOR[c.paceLevel] ? c.paceLevel : 'normal';
  }

  function readForm() {
    const cfg = {};
    for (const [key, kind] of Object.entries(VALUE_FIELDS)) {
      const el = $(key);
      if (!el) continue;
      if (kind === 'list') cfg[key] = splitList(el.value);
      else if (kind === 'num') cfg[key] = Number(el.value) || 0;
      else cfg[key] = el.value;
    }
    for (const id of FIELD_BOOL) {
      const el = $(id);
      if (el) cfg[id] = !!el.checked;
    }
    cfg.paceLevel = $('paceLevel').value;
    return cfg;
  }

  function renderHistory(list) {
    const box = $('historyList');
    const rows = (list || []).slice().sort((a, b) => (b.at || 0) - (a.at || 0));
    $('historyCount').textContent = '共 ' + rows.length + ' 条';
    if (!rows.length) {
      box.innerHTML = '<div class="empty">还没有投递记录</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    for (const row of rows.slice(0, 300)) {
      const d = new Date(row.at || Date.now());
      const time = d.getMonth() + 1 + '-' + String(d.getDate()).padStart(2, '0') + ' ' +
        String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      const el = document.createElement('div');
      el.className = 'hrow';
      el.innerHTML =
        '<div class="h1">' + escapeHtml(row.title || '(无标题)') + '</div>' +
        '<div class="h2"><span class="tag">已投</span><span>' + escapeHtml(row.company || '') + '</span>' +
        (row.salary ? '<span>' + escapeHtml(row.salary) + '</span>' : '') +
        '<span>' + time + '</span></div>';
      frag.appendChild(el);
    }
    box.innerHTML = '';
    box.appendChild(frag);
  }

  function renderProgress(p) {
    const max = Number(p.maxPerRound) || 0;
    const done = (p.ok || 0) + (p.planned || 0);
    const pct = max > 0 ? Math.min(100, Math.round((done / max) * 100)) : 0;
    $('barFill').style.width = pct + '%';
    $('cOk').textContent = p.ok || 0;
    $('cSkip').textContent = p.skip || 0;
    $('cFail').textContent = p.fail || 0;
    $('cToday').textContent = p.today || 0;
    $('cPage').textContent = p.pages || 0;
  }

  function setRunning(on) {
    running = on;
    $('btn-start').disabled = on;
    $('btn-one').disabled = on;
    $('btn-stop').disabled = !on;
    $('btn-fullscreen-stop').hidden = !on || !fullscreen;
    $('btn-start').textContent = on ? '投递中…' : '开始投递';
  }

  function setFullscreen(enabled) {
    fullscreen = enabled;
    document.querySelector('.app').classList.toggle('web-fullscreen', enabled);
    $('btn-fullscreen').textContent = enabled ? '退出全屏' : '网页全屏';
    $('btn-fullscreen').setAttribute('aria-pressed', String(enabled));
    $('btn-fullscreen-stop').hidden = !enabled || !running;
  }

  function setConn(text, cls) {
    const el = $('conn');
    el.textContent = text;
    el.className = 'conn' + (cls ? ' ' + cls : '');
  }

  function pageUrl() {
    try {
      if (!wvReady) return '';
      return (wv.getURL && wv.getURL()) || '';
    } catch (_) {
      return '';
    }
  }

  async function probePage() {
    if (!wvReady) return null;
    try {
      const url = pageUrl();
      if (!url || url === 'about:blank') return null;
      return await wv.executeJavaScript(window.JBBoss.buildScript('probe'), true);
    } catch (_) {
      return null;
    }
  }

  async function refreshConn() {
    if (running) return;
    const url = pageUrl();
    if (!url || url === 'about:blank') {
      setConn('页面未打开', '');
      return;
    }
    const p = await probePage();
    if (!p) {
      setConn('页面加载中…', '');
      return;
    }
    if (p.risk) {
      setConn('需要人工处理验证：' + p.risk, 'warn');
      return;
    }
    if (p.needLogin) {
      setConn('未登录，请在左侧扫码登录', 'warn');
      return;
    }
    if (p.onList) {
      setConn(p.cards ? '列表页 · ' + p.cards + ' 个岗位' : '列表页 · 暂未识别到岗位', p.cards ? 'live' : 'warn');
      return;
    }
    if (p.onDetail) {
      setConn('职位详情 · ' + (p.actionLabel || '未识别到投递按钮'), 'live');
      return;
    }
    if (p.onChat) {
      setConn('聊天页（请回到职位列表）', 'warn');
      return;
    }
    setConn('非列表页', '');
  }

  async function onDelivered(row) {
    store.delivered.push(row);
    const res = await window.japi.addDelivered([row]);
    if (res && res.ok) {
      store.runtime.deliveredToday = res.today;
      $('cToday').textContent = res.today;
    }
    renderHistory(store.delivered);
  }

  async function startRun(one) {
    if (running) return;
    const cfg = readForm();
    runner = null;
    setRunning(true);
    let res = null;
    try {
      const saved = await window.japi.saveConfig(cfg);
      if (saved && saved.config) store.config = saved.config;

      log(one && cfg.dryRun ? '— 预览 1 个 —' : one ? '— 试投 1 个 —' : '— 开始投递 —', 'info');

      runner = new window.JBRunner.Runner({
        webview: wv,
        config: one ? { ...cfg, maxPerRound: 1 } : cfg,
        delivered: store.delivered,
        todayCount: store.runtime.deliveredToday || 0,
        onLog: log,
        onProgress: renderProgress,
        onDelivered: onDelivered
      });

      res = await runner.run({ maxOne: !!one });
    } catch (err) {
      log('异常：' + (err && err.message ? err.message : err), 'error');
    } finally {
      setRunning(false);
      refreshConn();
    }
    await window.japi.setRuntime({ lastRunAt: Date.now() });
    return res;
  }

  async function runDiag() {
    const p = await probePage();
    if (!p) {
      log('页面还没打开，没法诊断', 'warn');
      return;
    }
    log('页面状态：' + JSON.stringify(p), 'mute');
    try {
      const d = await wv.executeJavaScript(window.JBBoss.buildScript('diag'), true);
      log('诊断结果：', 'info');
      log('  URL: ' + d.url, 'mute');
      log('  标题: ' + d.title, 'mute');
      log('  识别到的岗位链接: ' + d.cardLinks, 'mute');
      log('  投递和沟通按钮: ' + (d.actionBtns || []).join(' | '), 'mute');
      log('  页面按钮样本: ' + (d.btnSample || []).join(' | '), 'mute');
      log('  正文开头: ' + String(d.bodyHead || '').replace(/\n/g, ' / ').slice(0, 300), 'mute');
      log('  首个卡片 HTML: ' + String(d.cardHtml || '').slice(0, 500), 'mute');
    } catch (err) {
      log('诊断失败：' + err.message, 'error');
    }
  }

  function bindTabs() {
    const tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
    for (const tab of tabs) {
      tab.addEventListener('click', () => {
        for (const t of tabs) t.classList.toggle('active', t === tab);
        const name = tab.getAttribute('data-tab');
        $('pane-config').classList.toggle('hidden', name !== 'config');
        $('pane-history').classList.toggle('hidden', name !== 'history');
      });
    }
  }

  function bindActions() {
    $('btn-open').addEventListener('click', () => {
      $('ph').classList.add('hidden');
      const url = pageUrl();
      if (!url || url === 'about:blank') wv.src = BOSS_HOME;
      else wv.loadURL(BOSS_HOME);
    });

    $('btn-reload').addEventListener('click', () => {
      const url = pageUrl();
      if (url && url !== 'about:blank') wv.reload();
    });

    $('btn-start').addEventListener('click', () => startRun(false));

    const stop = () => {
      if (runner) {
        runner.stop();
        log('已请求停止，等当前这一步走完…', 'warn');
      }
    };
    $('btn-stop').addEventListener('click', stop);
    $('btn-fullscreen-stop').addEventListener('click', stop);
    $('btn-fullscreen').addEventListener('click', () => window.japi.toggleFullscreen());
    window.japi.onFullscreenChanged(setFullscreen);

    $('btn-one').addEventListener('click', () => startRun(true));
    $('btn-diag').addEventListener('click', runDiag);

    $('btn-export').addEventListener('click', async () => {
      const res = await window.japi.exportLog(logLines.join('\n'));
      if (res && res.ok) log('日志已导出：' + res.filePath, 'ok');
    });

    $('btn-clear-history').addEventListener('click', async () => {
      if (!confirm('确定清空所有已投记录？清空后去重会失效，可能重复投同一家公司。')) return;
      await window.japi.clearDelivered();
      store.delivered = [];
      renderHistory(store.delivered);
      log('已清空投递记录', 'warn');
    });

    let saveTimer = null;
    const autoSave = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(async () => {
        const cfg = readForm();
        const res = await window.japi.saveConfig(cfg);
        if (res && res.config) store.config = res.config;
      }, 600);
    };
    for (const id of Object.keys(VALUE_FIELDS)) {
      const el = $(id);
      if (el) el.addEventListener('input', autoSave);
    }
    for (const id of FIELD_BOOL) {
      const el = $(id);
      if (el) el.addEventListener('change', () => {
        autoSave();
        if (id === 'dryRun') log(el.checked ? '已开启干跑模式：只识别不投递' : '已关闭干跑模式：会真实投递', 'warn');
      });
    }
    $('paceLevel').addEventListener('change', autoSave);
  }

  function bindWebview() {
    wv.addEventListener('dom-ready', () => {
      wvReady = true;
      refreshConn();
    });
    const events = ['did-navigate', 'did-navigate-in-page', 'did-finish-load'];
    for (const ev of events) {
      wv.addEventListener(ev, () => {
        $('ph').classList.add('hidden');
        refreshConn();
      });
    }
    wv.addEventListener('did-fail-load', (e) => {
      if (e && e.errorCode === -3) return;
      log('页面加载失败：' + (e && e.errorDescription), 'error');
    });
    wv.addEventListener('render-process-gone', () => {
      log('页面进程崩溃了，点「刷新」重载', 'error');
      setConn('页面崩溃', 'warn');
    });
  }

  async function init() {
    info = await window.japi.appInfo();
    store = await window.japi.getStore();

    wv.setAttribute('useragent', info.ua);
    wv.setAttribute('partition', 'persist:boss');

    fillForm(store.config);
    renderHistory(store.delivered);
    $('cToday').textContent = store.runtime.deliveredToday || 0;

    bindTabs();
    bindActions();
    bindWebview();

    log('就绪。数据目录：' + info.dataDir, 'mute');
    log('版本 ' + info.version + ' · Chromium ' + info.chrome, 'mute');
    log('步骤：打开 Boss 直聘 → 扫码登录 → 选好城市/搜索词 → 停在职位列表页 → 开始投递', 'info');

    window.japi.onWebviewOpenUrl((url) => {
      if (/zhipin\.com/i.test(url)) {
        log('页面想打开新窗口，已就在本窗口继续', 'mute');
        try {
          wv.loadURL(url);
        } catch (_) { /* ignore */ }
      } else {
        window.japi.openExternal(url);
      }
    });

    refreshConn();
    connTimer = setInterval(refreshConn, 6000);
    window.addEventListener('beforeunload', () => {
      if (connTimer) clearInterval(connTimer);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
