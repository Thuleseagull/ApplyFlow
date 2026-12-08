const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const filters = require('../renderer/engine/filters');
const pace = require('../renderer/engine/pace');
const boss = require('../renderer/engine/boss-page');

test('识别和换算支持的薪资格式', () => {
  const examples = [
    ['15-20K·13薪', '15-20K', 15000, 20000],
    ['15K 以上', '15K以上', 15000, 15000],
    ['150-200 元/天', '150-200元/天', 3263, 4350],
    ['200-300/天', '200-300/天', 4350, 6525],
    ['200/天', '200/天', 4350, 4350],
    ['8000-12000元/月', '8000-12000元/月', 8000, 12000]
  ];
  for (const [input, text, min, max] of examples) {
    assert.equal(filters.matchSalary(input).text, text);
    const parsed = filters.parseSalary(input);
    assert.deepEqual([parsed.monthlyMin, parsed.monthlyMax], [min, max]);
  }
  assert.equal(filters.parseSalary('面议').kind, 'unknown');
});

test('webview 中的详情页脚本能够独立运行并识别薪资', () => {
  const location = new URL('https://www.zhipin.com/job_detail/demo.html');
  const document = {
    querySelector: (selector) => {
      if (selector.startsWith('h1')) return { textContent: '测试工程师' };
      if (selector.startsWith('.salary')) return { textContent: '200-300/天' };
      return null;
    },
    querySelectorAll: () => []
  };
  const [card] = vm.runInNewContext(boss.buildScript('collect'), { location, document, URL });
  assert.equal(card.jobId, 'demo');
  assert.equal(card.salaryText, '200-300/天');
});

test('干跑从空页和已处理页继续翻页，至页数上限结束', async () => {
  const context = vm.createContext({ JBFilters: filters, JBPace: pace });
  const runnerFile = path.join(__dirname, '../renderer/engine/runner.js');
  vm.runInContext(readFileSync(runnerFile, 'utf8'), context);

  const card = { jobId: 'demo', title: '测试岗位', company: '测试公司' };
  const cardsByPage = [[], [card], [card]];
  let page = 0;
  const flips = [];
  const runner = new context.JBRunner.Runner({
    config: { dryRun: true, autoNextPage: true, maxPages: 3, maxPerRound: 10 }
  });
  runner.exec = async (method) => {
    if (method === 'probe') return { onList: true };
    if (method === 'collect') return cardsByPage[page];
    if (method === 'nextPage') {
      flips.push(++page);
      return { ok: true };
    }
    assert.fail('干跑执行了意外操作 ' + method);
  };
  runner.sleep = async () => {};

  const result = await runner.run();
  assert.equal(result.ok, true);
  assert.equal(result.stats.planned, 2);
  assert.equal(result.stats.pages, 3);
  assert.deepEqual(flips, [1, 2]);
});
