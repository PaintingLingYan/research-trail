import './test-env.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { demoBundle } from '../lib/demo.mjs';
import { icon } from '../public/icons.js';
import { readFileSync } from 'node:fs';

test('comparison route redirects old links, uses control and experiment slots, and connects the three charts', async t => {
  const { project } = demoBundle();
  const pretrain = project.variants.find(variant => variant.id === 'pretrain');
  const originalProtocol = 'long evaluation cohort record ' + 'continued '.repeat(12);
  pretrain.protocol.dataset = originalProtocol;
  pretrain.protocol.preprocessing = '';
  pretrain.config.outputDir = '/runs/pretrain';
  const emptyVariant = { ...pretrain, id: 'empty', question: '', hypothesis: '', flow: [], changes: [], evidence: [] };
  project.variants.push(emptyVariant);
  const app = { innerHTML: '', querySelectorAll: () => [] };
  const modal = { innerHTML: '', querySelector: () => null };
  const events = new Map(), windowEvents = new Map();
  const location = { hash: '#research' };
  const history = { state: { existing: true }, replaceState: (state, _, hash) => {
    assert.equal(state.existing, true);
    location.hash = hash;
  } };
  const document = {
    querySelector: selector => ({ '#app': app, '#modal-root': modal })[selector] || null,
    querySelectorAll: () => [],
    addEventListener: (type, listener) => events.set(type, listener),
    body: { classList: { add() {}, remove() {} } },
  };
  const window = { location, history, scrollY: 0, scrollTo() {}, matchMedia: () => ({matches: false}),
    addEventListener: (type, listener) => windowEvents.set(type, listener) };
  const added = { document, window, location };
  Object.assign(globalThis, added);
  t.after(() => { for (const key of Object.keys(added)) delete globalThis[key]; });
  t.mock.method(globalThis, 'setInterval', () => {});
  t.mock.method(globalThis, 'fetch', async path => ({
    ok: true,
    json: async () => path.startsWith('/api/workspace') ? { monitor: { sources: {} } } :
      { activeProjectId: project.id, projects: [project], notes: [] },
  }));
  await import('../public/app.js');

  const click = dataset => events.get('click')({ target: { closest: () => ({ dataset }) }, preventDefault() {}, stopPropagation() {} });
  const visit = async hash => { location.hash = hash; await windowEvents.get('hashchange')(); };
  assert.equal(location.hash, '#compare');
  const sidebar = app.innerHTML.match(/<nav aria-label="主导航">([\s\S]*?)<\/nav>/)?.[1] ?? '';
  assert.deepEqual([...sidebar.matchAll(/href="#([^"]+)"/g)].map(match => match[1]), ['projects', 'overview', 'experiments', 'compare', 'reproduction', 'notes']);
  const items = [...sidebar.matchAll(/<a href="#([^"]+)" title="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)];
  const navIcons = ['folder', 'grid', 'flask', 'compare', 'paper', 'note'];
  assert.deepEqual(items.map(item => item[2]), ['我的项目', '任务工作台', '实验方案', '方案对比', '论文复现', '研究笔记']);
  items.forEach((item, i) => assert.ok(item[3].startsWith(icon(navIcons[i]))));
  assert.match(app.innerHTML, /<aside class="sidebar" aria-label="工作台侧栏"/);
  assert.match(app.innerHTML, /<aside class="panel compare-evolution" aria-labelledby="compare-evolution-heading"/);
  assert.match(app.innerHTML, /<h2 id="compare-evolution-heading">方案演化<\/h2>/);
  assert.equal((app.innerHTML.match(/<main\b/g) || []).length, 1);
  assert.match(app.innerHTML, /aria-label="A · 对照"/);
  assert.match(app.innerHTML, /左右滑动查看完整图表/);
  assert.match(app.innerHTML, /data-graph-control="fit">适应画布/);
  assert.match(app.innerHTML, /data-graph-control="center">定位/);
  click({ action: 'view', view: 'list' });
  assert.match(app.innerHTML, /左右滑动查看完整树表/);
  click({ action: 'view', view: 'route' });
  assert.match(app.innerHTML, /aria-label="B · 实验"/);
  assert.match(app.innerHTML, /<span class="protocol-source" title="long evaluation cohort record/);
  const matches = app.innerHTML.match(/class="protocol-matches"[^>]*>([\s\S]*?)<\/ul>/)?.[1] ?? '';
  assert.match(matches, /✓<\/b> 数据划分/);
  assert.doesNotMatch(matches, /预处理|数据版本/);
  const flags = app.innerHTML.match(/class="protocol-flags"[^>]*>([\s\S]*?)<\/ul>/)?.[1] ?? '';
  assert.equal((flags.match(/<li>/g) || []).length, 2);
  assert.ok(flags.indexOf('数据版本') < flags.indexOf('预处理'));
  const raw = app.innerHTML.match(/<details class="protocol-raw">([\s\S]*?)<\/details>/)?.[1] ?? '';
  assert.match(raw, /查看完整核验原文/);
  assert.ok(raw.includes(originalProtocol));
  assert.equal((raw.match(/<tr>/g) || []).length, 7);
  assert.match(app.innerHTML, /<details class="config-runtime-details"><summary>环境与路径差异 · 1 项/);
  assert.doesNotMatch(app.innerHTML, /class="legend-inline"|class="graph-hint"/);

  click({ action: 'evolution-pick', side: 'right', id: 'context' });
  click({ action: 'fold-mode', mode: 'panorama' });
  assert.match(app.innerHTML, /class="radar-a"/);
  assert.doesNotMatch(app.innerHTML, /id="fold-metric"/);
  click({ action: 'fold-mode', mode: 'trend' });
  assert.match(app.innerHTML, /class="trend-line"/);
  assert.match(app.innerHTML, /id="fold-metric"/);
  assert.match(app.innerHTML, /全屏放大 ↗/);
  click({ action: 'navigate', page: 'map' });
  assert.match(app.innerHTML, /href="#compare" class="map-back"/);
  await visit('#experiments');
  assert.doesNotMatch(app.innerHTML, /class="stat-card"/);
  assert.match(app.innerHTML, /左右滑动查看完整方案表/);
  assert.match(app.innerHTML, /<ul class="experiment-counts"><li><strong>7<\/strong> 方案/);
  assert.match(app.innerHTML, /<details><summary>研究问题与假设/);
  click({ action: 'detail', id: emptyVariant.id });
  assert.match(modal.innerHTML, /方案来源/);
  assert.match(modal.innerHTML, /结果快照/);
  assert.doesNotMatch(modal.innerHTML, /研究问题|流程与改动|运行尝试|实现证据|研究笔记/);
  click({ action: 'detail', id: 'pretrain' });
  assert.match(modal.innerHTML, /流程与改动/);
  assert.match(modal.innerHTML, /运行尝试/);
  assert.match(modal.innerHTML, /实现证据/);
  await visit('#research');
  assert.equal(location.hash, '#compare');
  assert.match(app.innerHTML, /comparison-workbench/);
  await visit('#experiments');
  click({ action: 'navigate-research' });
  assert.equal(location.hash, 'compare');
  assert.match(app.innerHTML, /comparison-workbench/);
  await visit('#reproduction');
  assert.match(app.innerHTML, /暂无复现论文/);
  click({ action: 'repro-edit', kind: 'paper' });
  assert.match(app.innerHTML, /id="repro-form"/);
  assert.match(app.innerHTML, /课题起点模板/);
  project.reproductions = [{ id: 'paper', title: '测试论文', tolerance: 1, checks: [], targets: [
    { id: 'a', name: 'Table 1 · Cohort A', metric: 'auc', unit: 'percent', paperValue: .72, note: '排查说明' },
    { id: 'b', name: 'Table S2 · Cohort B', metric: 'auc', unit: 'percent', paperValue: .74 },
  ] }];
  click({ action: 'repro-cancel' });
  assert.match(app.innerHTML, /class="app-main reproduction-main"/);
  assert.match(app.innerHTML, /aria-label="论文复现进度"/);
  const headings = [...app.innerHTML.matchAll(/<section\b[^>]*aria-labelledby="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(headings, ['rp-target-heading', 'rp-check-heading']);
  for (const id of headings) assert.equal(app.innerHTML.split('id="' + id + '"').length, 2);
  assert.equal((app.innerHTML.match(/data-repro-group-open="true"/g) || []).length, 1);
  click({ action: 'repro-target-note', value: 'a' });
  assert.match(app.innerHTML, /目标说明<\/strong><p>排查说明/);
  click({ action: 'repro-target-groups', value: 'close' });
  assert.doesNotMatch(app.innerHTML, /data-repro-row=/);
  events.get('input')({ target: { id: 'rp-target-search', value: 'Cohort B', selectionStart: 8, selectionEnd: 8 } });
  assert.match(app.innerHTML, /data-value="Table S2" data-repro-group-open="true"/);
  assert.doesNotMatch(app.innerHTML, /data-repro-row="a"/);
});

test('compact layout keeps the project crumb, badges and diagram tools within their flex containers', () => {
  const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.breadcrumb \{ flex: 1 1 0; min-width: 0; overflow: hidden;/);
  assert.match(css, /\.breadcrumb \.badge \{ flex: none; \}/);
  assert.match(css, /\.evolution-toolbar, \.evolution-view \.graph-toolbar \{ flex-wrap: wrap;/);
  assert.match(css, /@media \(max-width: 540px\) \{\s*\.engine-label-full \{ display: none; \}\s*\.engine-label-short \{ display: inline; \}/);
});

test('academic blue and white text pairs meet 4.5:1 in the sidebar and workspace', () => {
  const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  const luminance = hex => hex.match(/../g).map(pair => parseInt(pair, 16) / 255)
    .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
    .reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
  const color = token => css.match(new RegExp('--' + token + ': #([a-f0-9]{6});'))[1];
  const readable = (a, b) => {
    const [darker, lighter] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    assert.ok((lighter + .05) / (darker + .05) >= 4.5, '#' + a + ' on #' + b);
  };
  for (const token of ['ink', 'muted', 'green', 'amber', 'red', 'control', 'candidate', 'accent-strong']) {
    for (const surface of ['surface', 'bg', 'accent-soft']) readable(color(token), color(surface));
  }
  readable('ffffff', color('accent'));
  readable('ffffff', color('red'));
  assert.match(css, /\.completion-badge\s*\{[^}]*background:\s*var\(--red\);\s*color:\s*#fff/);
  readable(color('accent-strong'), 'dfecff');
  readable(color('accent-strong'), 'e9f2fe');
  readable('365477', 'e8f1ff');
  for (const fg of ['162744', '4d6280', '314663']) readable(fg, 'eff5fe');
  assert.match(css, /\.sidebar\s*\{[^}]*linear-gradient\(180deg, #eff5fe 0%, #f6faff 60%, #ffffff 100%\)[^}]*color: #314663/);
  assert.match(css, /\.nav-item\.active\s*\{\s*color: var\(--accent-strong\); background: #dfecff;/);
  assert.match(css, /\.nav-item em\s*\{[^}]*background: #e8f1ff;[^}]*color: #365477/);
  assert.match(css, /\.fold-key-a\s*\{[^}]*color: var\(--control\)/);
  assert.match(css, /\.fold-key-b\s*\{[^}]*color: var\(--candidate\)/);
  assert.match(css, /\.breadcrumb-home\s*\{[^}]*color:\s*var\(--muted\)/);
  assert.match(css, /\.fold-pair\s*\{[^}]*fill:\s*var\(--muted\)/);
});

test('the single-column comparison prioritizes results and wide screens keep the split workbench', () => {
  const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(max-width: 900px\) \{ \.comparison-workbench \.compare-right \{ order: -1; \} \}/);
  assert.match(css, /@media \(min-width: 1280px\) \{\s*\.comparison-workbench \{ grid-template-columns: minmax\(0, 42fr\) minmax\(0, 58fr\)/);
  const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const favicon = readFileSync(new URL('../public/favicon.svg', import.meta.url), 'utf8');
  assert.match(index, /name="theme-color" content="#eff5fe"/);
  assert.match(favicon, /fill="#0f172a"/);
  assert.match(css, /:root\[data-theme="purple-dark"\]/);
});
