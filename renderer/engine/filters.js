/**
 * 过滤规则：纯函数，不碰 DOM，可在 Node 里直接单测
 * 浏览器里挂到 window.JBFilters，Node 里走 module.exports
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JBFilters = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const DAYS_PER_MONTH = 21.75;

  function norm(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  function compact(s) {
    return String(s == null ? '' : s).replace(/\s+/g, '');
  }

  /** 公司名归一：去括号内容、去空白、统一大小写 */
  function companyKey(name) {
    return compact(name)
      .replace(/（[^）]*）/g, '')
      .replace(/\([^)]*\)/g, '')
      .toLowerCase();
  }

  // 此函数也会序列化到 webview，所需的规则都定义在函数内。
  function matchSalary(text) {
    const salary = String(text ?? '').replace(/\s+/g, '');
    const rules = [
      { pattern: /(\d{1,3})-(\d{1,3})K/i, kind: 'month', unit: 1000 },
      { pattern: /(\d{2,5})-(\d{2,5})(?:元)?\/天/, kind: 'day', unit: 1 },
      { pattern: /(\d{2,5})(?:元)?\/天/, kind: 'day', unit: 1 },
      { pattern: /(\d{1,3})K以上/i, kind: 'month', unit: 1000 },
      { pattern: /(\d{3,6})-(\d{3,6})元\/月/, kind: 'month', unit: 1 }
    ];

    for (const { pattern, kind, unit } of rules) {
      const match = salary.match(pattern);
      if (match) {
        return {
          text: match[0],
          kind,
          min: Number(match[1]) * unit,
          max: Number(match[2] ?? match[1]) * unit
        };
      }
    }
    return salary.includes('面议') ? { text: '面议', kind: 'unknown' } : null;
  }

  /** 解析薪资文本为可比较的月薪（元）。 */
  function parseSalary(text) {
    const raw = norm(text);
    const salary = raw.includes('面议') ? null : matchSalary(raw);
    if (!salary || salary.kind === 'unknown') {
      return { kind: 'unknown', min: 0, max: 0, monthlyMin: 0, monthlyMax: 0, raw };
    }

    const { kind, min, max } = salary;
    const days = kind === 'day' ? DAYS_PER_MONTH : 1;
    return { kind, min, max, monthlyMin: Math.round(min * days), monthlyMax: Math.round(max * days), raw };
  }

  function anyHit(list, text) {
    const hay = compact(text).toLowerCase();
    if (!hay) return '';
    for (const raw of list || []) {
      const kw = compact(raw).toLowerCase();
      if (kw && hay.indexOf(kw) >= 0) return raw;
    }
    return '';
  }

  /**
   * 单个岗位是否可投
   * @param {{jobId:string,title:string,company:string,salaryText:string,text:string,chatState:string}} card
   * @param {object} cfg
   * @param {{deliveredIds?:Set<string>, deliveredCompanies?:Set<string>}} ctx
   * @returns {{ok:boolean, reason?:string, salary?:object}}
   */
  function checkCard(card, cfg, ctx) {
    const c = card || {};
    const conf = cfg || {};
    const context = ctx || {};
    const deliveredIds = context.deliveredIds || new Set();
    const deliveredCompanies = context.deliveredCompanies || new Set();
    const title = norm(c.title) || norm((c.text || '').split(' ')[0]);
    const salary = parseSalary(c.salaryText || c.text || '');

    if (!c.jobId) return { ok: false, reason: '缺少岗位ID', salary };

    if (deliveredIds.has(c.jobId)) return { ok: false, reason: '本地已投过', salary };

    const include = conf.includeTitle || [];
    if (include.length && !anyHit(include, title)) {
      return { ok: false, reason: `岗位名不含要求词(${include.join('/')})`, salary };
    }

    const hitExclude = anyHit(conf.excludeTitle || [], title);
    if (hitExclude) return { ok: false, reason: `命中排除词(${hitExclude})`, salary };

    const hitCompany = anyHit(conf.companyBlacklist || [], c.company);
    if (hitCompany) return { ok: false, reason: `公司黑名单(${hitCompany})`, salary };

    const cities = conf.cityKeywords || [];
    if (cities.length && !anyHit(cities, `${c.city || ''} ${c.text || ''}`)) {
      return { ok: false, reason: '城市不符', salary };
    }

    const minK = Number(conf.salaryMinK) || 0;
    if (minK > 0 && salary.kind !== 'unknown' && salary.monthlyMax > 0) {
      if (salary.monthlyMax < minK * 1000) {
        return { ok: false, reason: `薪资偏低(${salary.raw})`, salary };
      }
    }

    if (conf.skipChated && c.chatState === 'chated') {
      return { ok: false, reason: '已沟通过', salary };
    }

    if (conf.skipSameCompany && c.company) {
      const key = companyKey(c.company);
      if (key && deliveredCompanies.has(key)) {
        return { ok: false, reason: '同公司已投过', salary };
      }
    }

    return { ok: true, salary };
  }

  /** 批量拆分：可投 / 跳过（带原因），顺带按薪资从高到低排一下 */
  function pickPending(cards, cfg, ctx) {
    const pending = [];
    const skipped = [];
    for (const card of cards || []) {
      const res = checkCard(card, cfg, ctx);
      if (res.ok) pending.push({ ...card, salary: res.salary });
      else skipped.push({ card, reason: res.reason });
    }
    pending.sort((a, b) => {
      const am = a.salary ? a.salary.monthlyMax || 0 : 0;
      const bm = b.salary ? b.salary.monthlyMax || 0 : 0;
      return bm - am;
    });
    return { pending, skipped };
  }

  function buildContext(delivered) {
    const deliveredIds = new Set();
    const deliveredCompanies = new Set();
    for (const row of delivered || []) {
      if (row && row.jobId) deliveredIds.add(String(row.jobId));
      if (row && row.company) deliveredCompanies.add(companyKey(row.company));
    }
    return { deliveredIds, deliveredCompanies };
  }

  return {
    DAYS_PER_MONTH,
    norm,
    compact,
    companyKey,
    matchSalary,
    parseSalary,
    checkCard,
    pickPending,
    buildContext
  };
});
