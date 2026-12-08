/**
 * Boss 直聘页面操作层
 * 思路：不在页面里用固定 class 选择器，而是靠「/job_detail/ 链接 + 按钮文案」定位，
 * 站方改样式也不至于全废。整套逻辑包在一个自包含函数里，注入 webview 时用 toString() 序列化，
 * 避免模板字符串把正则里的 \d \s 吃掉。
 */
(function (root, factory) {
  const filters = typeof module === 'object' && module.exports ? require('./filters') : root.JBFilters;
  const api = factory(filters.matchSalary);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JBBoss = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (matchSalary) {
  function pageApi(findSalary = matchSalary) {
    var RISK_WORDS = [
      '访问受限',
      '账户存在异常',
      '存在异常行为',
      '异常行为',
      '请勿频繁',
      '行为异常',
      '账号异常',
      '人机验证',
      '安全验证'
    ];

    function vis(el) {
      if (!el || !el.getBoundingClientRect) return false;
      var r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      var s = window.getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) return false;
      return true;
    }

    function txt(el) {
      return String((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
    }

    function clean(s) {
      return String(s || '').replace(/\s+/g, '');
    }

    function lines(el) {
      var t = String((el && el.innerText) || '');
      return t.split('\n').map(function (x) { return x.trim(); }).filter(Boolean);
    }

    function all(sel) {
      return Array.prototype.slice.call(document.querySelectorAll(sel));
    }

    function sleep(ms) {
      return new Promise(function (r) { setTimeout(r, ms); });
    }

    function jobLinks() {
      return all('a[href*="/job_detail/"]').filter(function (a) { return vis(a) && jobIdOf(a.href); });
    }

    var ACTION_LABELS = {
      '立即投递': 'apply',
      '立即沟通': 'chat',
      '继续沟通': 'chated',
      '已沟通': 'chated',
      '沟通中': 'chated',
      '已投递': 'applied',
      '投递成功': 'applied'
    };

    function isBossUrl(url) {
      return url.protocol === 'https:' && /(^|\.)zhipin\.com$/i.test(url.hostname);
    }

    function isJobListPage() {
      return isBossUrl(location) && /^\/web\/geek\/(?:job|jobs|job-recommend)(?:\/|$)/.test(location.pathname);
    }

    function jobIdOf(href) {
      try {
        var url = new URL(href, location.href);
        if (!isBossUrl(url)) return '';
        var match = url.pathname.match(/^\/job_detail\/([^/]+?)(?:\.html)?\/?$/);
        return match ? match[1] : '';
      } catch (e) {
        return '';
      }
    }

    function actionsIn(scope) {
      var selector = 'button,a,[role="button"],input[type="button"],input[type="submit"]';
      var nodes = scope.querySelectorAll(selector + ',span');
      var actions = [];
      var seen = new Set();
      for (var i = 0; i < nodes.length; i++) {
        var node = nodes[i];
        if (!vis(node)) continue;
        var label = [txt(node), node.getAttribute('aria-label'), node.value].map(clean).find(function (value) {
          return Object.prototype.hasOwnProperty.call(ACTION_LABELS, value);
        });
        if (!label) continue;
        var button = node.closest(selector) || node;
        if (!scope.contains(button) || !vis(button) || seen.has(button)) continue;
        seen.add(button);
        actions.push({ button: button, label: label, kind: ACTION_LABELS[label] });
      }
      return actions;
    }

    function actionFor(scope) {
      var actions = actionsIn(scope);
      return actions.find(function (action) { return action.kind === 'applied'; }) ||
        actions.find(function (action) { return action.kind === 'apply'; }) ||
        actions[0] || null;
    }

    function cardAction(card, jobId) {
      var links = Array.from(card.querySelectorAll('a[href*="/job_detail/"]'));
      return links.some(function (a) { return jobIdOf(a.href) !== jobId; }) ? null : actionFor(card);
    }

    function cardOf(link) {
      var jobId = jobIdOf(link.href);
      var boundary = link.closest('li,[class*="job-card"],[class*="jobCard"]');
      var fallback = boundary || link.parentElement || link;
      var el = link.parentElement;
      for (var i = 0; i < 8 && el; i++) {
        if (el === document.body || el.matches('main,[role="main"]')) break;
        var otherJob = Array.from(el.querySelectorAll('a[href*="/job_detail/"]')).some(function (a) {
          return jobIdOf(a.href) !== jobId;
        });
        if (otherJob) break;
        if (el === boundary || actionFor(el)) return el;
        el = el.parentElement;
      }
      return fallback;
    }

    function titleOf(card, link) {
      var el = card.querySelector('[class*="job-name"],[class*="jobName"],[class*="jobTitle"],[class*="job-title"]');
      var t = el ? txt(el) : '';
      if (t) return t;
      var ls = lines(link);
      if (ls.length) return ls[0];
      ls = lines(card);
      return ls[0] || '';
    }

    function companyOf(card) {
      var a = card.querySelector('a[href*="/gongsi/"],a[href*="gongsi"]');
      if (a && txt(a)) return txt(a);
      var el = card.querySelector('[class*="company-name"],[class*="companyName"],[class*="company"]');
      if (el) {
        var t = txt(el);
        if (t) return t.split(' ')[0];
      }
      var ls = lines(card);
      for (var i = 0; i < ls.length; i++) {
        if (/公司$|集团$|研究所$|事务所$/.test(ls[i])) return ls[i];
      }
      return ls.length > 2 ? ls[2] : '';
    }

    function cityOf(card) {
      var el = card.querySelector('[class*="job-area"],[class*="jobArea"],[class*="area"]');
      if (el && txt(el)) return txt(el);
      var ls = lines(card);
      for (var i = 0; i < ls.length; i++) {
        if (/市|区|县|北京|上海|广州|深圳|杭州|成都|武汉|南京|西安|长沙|郑州|苏州|天津|重庆|合肥|厦门|青岛|济南|大连|福州|东莞|佛山|宁波|无锡/.test(ls[i]) && ls[i].length <= 12) {
          return ls[i];
        }
      }
      return '';
    }

    function detailAction(jobId) {
      var actions = actionsIn(document).filter(function (action) {
        var card = action.button.closest('li,[class*="job-card"],[class*="jobCard"]');
        if (action.button.closest('aside,[role="complementary"]')) return false;
        if (!card) return true;
        return Array.from(card.querySelectorAll('a[href*="/job_detail/"]')).some(function (a) {
          return jobIdOf(a.href) === jobId;
        });
      });
      if (actions.length === 1) return actions[0];
      var applyActions = actions.filter(function (action) {
        return action.kind === 'apply' || action.kind === 'applied';
      });
      return applyActions.length === 1 ? applyActions[0] : null;
    }

    function isDisabled(button) {
      return button.matches(':disabled,[disabled],[aria-disabled="true"]');
    }

    function riskNow() {
      var body = String((document.body && document.body.innerText) || '');
      for (var i = 0; i < RISK_WORDS.length; i++) {
        if (body.indexOf(RISK_WORDS[i]) >= 0) return RISK_WORDS[i];
      }
      var cap = document.querySelector('[class*="captcha"],#captcha,img[src*="captcha"],img[src*="verify"]');
      if (cap && vis(cap)) return '图形验证码';
      return '';
    }

    function probe() {
      var href = location.href;
      var detailId = jobIdOf(href);
      var action = detailId ? detailAction(detailId) : null;
      return {
        url: href,
        pageAddress: location.host + location.pathname,
        onList: isJobListPage(),
        onChat: isBossUrl(location) && /^\/web\/geek\/chat(?:\/|$)/.test(location.pathname),
        onDetail: !!detailId,
        actionLabel: action ? action.label : '',
        cards: new Set(jobLinks().map(function (a) { return jobIdOf(a.href); })).size,
        needLogin: !!document.querySelector('a[href*="/web/user/"],a[href*="login"],.header-login-btn'),
        risk: riskNow(),
        title: document.title
      };
    }

    function collect() {
      var detailId = jobIdOf(location.href);
      if (detailId) {
        var title = txt(document.querySelector('h1,[class*="job-name"],[class*="job-title"]'));
        if (!title) return [];
        var detail = detailAction(detailId);
        var salary = txt(document.querySelector('.salary,[class*="job-salary"]'));
        var company = txt(document.querySelector('[class*="company-name"],a[href*="/gongsi/"]'));
        var city = txt(document.querySelector('[class*="job-area"],[class*="job-location"]'));
        return [jobData(detailId, location.href, title, company, city, salary, [title, company, city, salary].join(' '), detail)];
      }
      if (!isJobListPage()) return [];
      var out = [];
      var seen = new Set();
      var links = jobLinks();
      for (var i = 0; i < links.length; i++) {
        var a = links[i];
        var jobId = jobIdOf(a.href);
        if (!jobId || seen.has(jobId)) continue;
        seen.add(jobId);
        var card = cardOf(a);
        var t = txt(card);
        out.push(jobData(jobId, a.href, titleOf(card, a), companyOf(card), cityOf(card), t, t, cardAction(card, jobId)));
      }
      return out;
    }

    function jobData(jobId, url, title, company, city, salary, text, action) {
      var kind = action ? action.kind : '';
      return {
        jobId: jobId, url: url, title: title, company: company, city: city,
        salaryText: findSalary(salary)?.text || '',
        text: text.slice(0, 300),
        chatState: kind === 'applied' || kind === 'chated' ? 'chated' : kind ? 'new' : 'unknown',
        actionLabel: action ? action.label : ''
      };
    }

    function actionForJob(jobId) {
      var detailId = jobIdOf(location.href);
      if (detailId) return detailId === jobId ? detailAction(jobId) : null;
      if (!isJobListPage()) return null;
      var link = jobLinks().find(function (a) { return jobIdOf(a.href) === jobId; });
      return link ? cardAction(cardOf(link), jobId) : null;
    }

    function applyStatus(jobId) {
      var risk = riskNow();
      if (risk) return { risk: risk };
      var action = actionForJob(jobId);
      return { applied: !!action && action.kind === 'applied' };
    }

    function click(jobId) {
      var risk = riskNow();
      if (risk) return { ok: false, risk: risk };
      var action = actionForJob(jobId);
      if (!action) return { ok: false, reason: 'no-action-button' };
      if (action.kind === 'applied') return { ok: false, reason: 'already-applied' };
      var clickable = action.button;
      if (isDisabled(clickable)) return { ok: false, reason: 'disabled-action' };
      try {
        clickable.scrollIntoView({ block: 'center', inline: 'center' });
      } catch (e) {}
      var r = clickable.getBoundingClientRect();
      var opts = {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: r.left + Math.max(2, r.width / 2),
        clientY: r.top + Math.max(2, r.height / 2)
      };
      try {
        clickable.dispatchEvent(new MouseEvent('mousedown', opts));
        clickable.dispatchEvent(new MouseEvent('mouseup', opts));
      } catch (e) {}
      if (typeof clickable.click === 'function') clickable.click();
      else clickable.dispatchEvent(new MouseEvent('click', opts));
      return { ok: true, action: action.kind, label: action.label };
    }

    function findInput() {
      var sels = [
        'div[contenteditable="true"]',
        'textarea',
        '.chat-input',
        '[class*="chat-input"]',
        '[class*="input-area"]'
      ];
      var cands = [];
      for (var i = 0; i < sels.length; i++) {
        var ns = all(sels[i]);
        for (var j = 0; j < ns.length; j++) {
          if (!vis(ns[j])) continue;
          if (cands.indexOf(ns[j]) < 0) cands.push(ns[j]);
        }
      }
      var usable = cands.filter(function (el) {
        var ph = el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '';
        if (/搜索|search/i.test(ph)) return false;
        return true;
      });
      for (var k = 0; k < usable.length; k++) {
        var ph2 = usable[k].getAttribute('placeholder') || usable[k].getAttribute('data-placeholder') || '';
        if (/打招呼|消息|输入|回复|沟通/.test(ph2)) return usable[k];
      }
      return usable.length ? usable[usable.length - 1] : null;
    }

    function findSendButton() {
      var nodes = all('button,a,div[role="button"],span');
      for (var i = 0; i < nodes.length; i++) {
        var t = clean(txt(nodes[i]));
        if (t === '发送' && vis(nodes[i])) {
          if (nodes[i].querySelector && nodes[i].querySelector('button')) continue;
          return nodes[i];
        }
      }
      return null;
    }

    async function send(greeting) {
      var risk = riskNow();
      if (risk) return { ok: false, risk: risk };

      var box = findInput();
      if (!box) {
        return { ok: false, reason: 'no-input', url: location.href, body: String((document.body && document.body.innerText) || '').slice(0, 200) };
      }
      var text = String(greeting || '');
      try { box.focus(); } catch (e) {}

      if (box.tagName === 'TEXTAREA' || box.tagName === 'INPUT') {
        var proto = box.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        var desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set) desc.set.call(box, text);
        else box.value = text;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        try {
          var sel = window.getSelection();
          var range = document.createRange();
          range.selectNodeContents(box);
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand('delete', false, null);
          box.focus();
          document.execCommand('insertText', false, text);
        } catch (e) {}
        if (!txt(box)) {
          box.textContent = text;
        }
        box.dispatchEvent(new Event('input', { bubbles: true }));
      }

      await sleep(280);
      var btn = findSendButton();
      if (!btn) {
        try {
          box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        } catch (e) {}
        await sleep(420);
        btn = findSendButton();
        if (!btn) {
          var body2 = String((document.body && document.body.innerText) || '');
          if (/已发送|发送成功|继续沟通/.test(body2)) return { ok: true, via: 'auto-sent' };
          return { ok: false, reason: 'no-send-button', preview: txt(box).slice(0, 40) };
        }
      }
      btn.click();
      await sleep(400);
      return { ok: true, via: 'button' };
    }

    function closeModal() {
      var nodes = all('button,a,div[class*="close"],span[class*="close"],i[class*="close"]');
      for (var i = 0; i < nodes.length; i++) {
        var t = clean(txt(nodes[i]));
        var cls = String(nodes[i].className || '');
        if (!vis(nodes[i])) continue;
        if (t === '取消' || t === '关闭' || t === '知道了' || t === '稍后再说' || /close/i.test(cls)) {
          try { nodes[i].click(); return true; } catch (e) {}
        }
      }
      return false;
    }

    function nextPage() {
      var nodes = all('a,button,div[role="button"]');
      for (var i = 0; i < nodes.length; i++) {
        var t = clean(txt(nodes[i]));
        var aria = nodes[i].getAttribute('aria-label') || '';
        if (t === '下一页' || aria.indexOf('下一页') >= 0) {
          if (!vis(nodes[i])) continue;
          var cls = String(nodes[i].className || '');
          var disabled = /disabled/i.test(cls) || nodes[i].getAttribute('disabled') !== null || nodes[i].getAttribute('aria-disabled') === 'true';
          if (disabled) return { ok: false, reason: 'last-page' };
          try { nodes[i].scrollIntoView({ block: 'center' }); } catch (e) {}
          nodes[i].click();
          return { ok: true };
        }
      }
      return { ok: false, reason: 'no-pager' };
    }

    function back() {
      try {
        history.back();
        return { ok: true };
      } catch (e) {
        return { ok: false, reason: String(e && e.message) };
      }
    }

    function diag() {
      var links = jobLinks();
      var first = links.length ? cardOf(links[0]) : null;
      var btns = all('a,button').filter(vis).map(function (e) {
        return clean(txt(e)).slice(0, 16);
      }).filter(Boolean);
      return {
        url: location.href,
        title: document.title,
        cardLinks: links.length,
        actionBtns: Array.from(new Set(actionsIn(document).map(function (action) { return action.label; }))),
        btnSample: btns.slice(0, 40),
        cardHtml: first ? String(first.outerHTML).slice(0, 2000) : '',
        bodyHead: String((document.body && document.body.innerText) || '').slice(0, 600)
      };
    }

    return {
      probe: probe,
      collect: collect,
      click: click,
      applyStatus: applyStatus,
      send: send,
      back: back,
      nextPage: nextPage,
      closeModal: closeModal,
      diag: diag,
      risk: riskNow
    };
  }

  function buildScript(method, arg) {
    const src = '(' + pageApi.toString() + ')(' + matchSalary.toString() + ')';
    const argText = arg === undefined ? '' : JSON.stringify(arg);
    return src + '[' + JSON.stringify(method) + '](' + argText + ')';
  }

  return {
    pageApi,
    buildScript,
    METHOD: {
      probe: 'probe',
      collect: 'collect',
      click: 'click',
      applyStatus: 'applyStatus',
      send: 'send',
      back: 'back',
      nextPage: 'nextPage',
      closeModal: 'closeModal',
      diag: 'diag',
      risk: 'risk'
    }
  };
});
