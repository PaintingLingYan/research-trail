import './test-env.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { demoBundle } from '../lib/demo.mjs';
import { comparison, comparisonMetricRows } from '../public/domain.js';
import { baselineRule, deltaTone, metricDirection } from '../public/metric-profile.js';
import { configLabel, configValue, differenceColumns, evolutionTrend, renderEvolution, splitConfigDiff, treeRows } from '../public/evolution.js';
import { foldChartData, foldChartRules, renderFoldChart, renderPanorama, renderTrend } from '../public/compare-visuals.js';

test('metric direction honors lower-is-better metrics, aliases, and unknown metrics', () => {
  for (const key of ['brier', 'Log Loss', 'loss', 'mae', 'rmse', 'mse', 'error', 'ece', 'latency', 'time']) {
    assert.equal(metricDirection(key), 'lower', key);
    assert.equal(deltaTone(key, -.001), 'better', key);
    assert.equal(deltaTone(key, .0009), 'worse', key);
  }
  for (const key of ['auroc', 'auc', 'ap', 'balanced accuracy', 'acc', 'f1', 'recall', 'specificity', 'precision', 'weighted_f1', 'dice', 'iou']) {
    assert.equal(metricDirection(key), 'higher', key);
    assert.equal(deltaTone(key, .021), 'better', key);
    assert.equal(deltaTone(key, -.0118), 'worse', key);
  }
  assert.equal(metricDirection('custom_score'), 'neutral');
  assert.equal(deltaTone('custom_score', .4), 'neutral');
  assert.equal(deltaTone('auc', 0), 'neutral');
  assert.equal(deltaTone('brier', null), 'neutral');
});

test('configuration diff separates runtime keys and compares nested values independent of key order', () => {
  const environment = ['gpu', 'device', 'cuda', 'cuda_visible_devices', 'host', 'server', 'worker', 'num_workers', 'node'];
  const before = { ...Object.fromEntries(environment.map(key => [key, 0])), hePenalty: .05, nested: { a: true, b: [3] }, removed: 1 };
  const after = { ...Object.fromEntries(environment.map(key => [key, 1])), hePenalty: 0, nested: { b: [3], a: true }, added: null };
  const diff = splitConfigDiff(before, after);
  assert.deepEqual(diff.runtime.map(row => row.key), environment);
  assert.deepEqual(diff.algorithm, [
    { key: 'hePenalty', before: .05, after: 0 },
    { key: 'removed', before: 1, after: undefined },
    { key: 'added', before: undefined, after: null },
  ]);
  assert.equal(splitConfigDiff({ x: [1] }, { x: { 0: 1 } }).algorithm.length, 1);
});

test('evolution rows are depth first and prioritize algorithm columns that change on multiple edges', () => {
  const variants = [
    {id: 'leaf', parentId: 'a', config: { penalty: .03, warmup: 3, gpu: 1 }},
    {id: 'root', config: { penalty: 0, warmup: 3, gpu: 0 }},
    {id: 'a', parentId: 'root', config: { penalty: .01, warmup: 3, gpu: 0 }},
    {id: 'b', parentId: 'root', config: { penalty: 0, warmup: 5, gpu: 2 }},
    {id: 'orphan', parentId: 'missing', config: { penalty: 0, warmup: 3, gpu: 3 }},
  ];
  const rows = treeRows(variants);
  assert.deepEqual(rows.map(row => [row.variant.id, row.depth, row.branch]), [
    ['root', 0, ''], ['a', 1, '├─'], ['leaf', 2, '│ └─'], ['b', 1, '└─'], ['orphan', 0, ''],
  ]);
  assert.deepEqual(differenceColumns(variants), ['penalty', 'warmup']);
  assert.deepEqual(differenceColumns(variants, 1), ['penalty']);
  assert.equal(treeRows([{ id: 'a', parentId: 'b' }, { id: 'b', parentId: 'a' }]).length, 2);
});

test('shared graph and tree render 11 long variant names with parent edges and separate node actions', () => {
  const { project } = demoBundle();
  for (let i = 6; i < 11; i++) {
    project.variants.push({ ...project.variants[0], id: 'v' + i, parentId: 'context', code: 'exp00' + i,
      name: 'exp00' + i + '-main · 主方案 · 完整HE惩罚与校准', config: { ...project.variants[1].config, hePenalty: i, gpu: 1 } });
  }
  const ui = { page: 'compare', view: 'route', left: 'context', right: 'pretrain', deltaReference: 'parent', onlyChanges: true };
  const graph = renderEvolution(project, ui);
  assert.equal((graph.match(/data-node-id=/g) || []).length, 11);
  assert.match(graph, /evolution-edge (?:better|worse) selected-edge/);
  assert.match(graph, /evolution-edge pending/);
  assert.match(graph, /data-action="edit-variant"/);
  const tree = renderEvolution(project, { ...ui, view: 'list' });
  assert.match(tree, /完整HE惩罚与校准/);
  assert.match(tree, /title="hePenalty"><code>HE惩罚权重<\/code>/);
  assert.doesNotMatch(tree, /<code>gpu<\/code>/);
  assert.match(tree, /evolution-param-changed/);
});

test('partial snapshot preserves unpaired folds in an accessible delta chart', () => {
  const { project } = demoBundle();
  const c = comparison(project, 'context', 'pretrain', '', 's-pre-partial');
  const [rule] = foldChartRules(project, c);
  assert.equal(rule.key, 'auc');
  const rows = foldChartData(c, rule.key);
  assert.equal(rows.length, 5);
  assert.equal(rows[4].reason, '待配对');
  const delta = renderFoldChart(c, rule);
  assert.match(delta, /3\/4 折变好/);
  assert.match(delta, /fold-axis/);
  assert.match(delta, /fold-mark worse/);
  assert.match(delta, /待配对/);
  assert.match(delta, /<svg/);
  assert.match(delta, /tabindex="0"/);
  assert.match(delta, /A 对照/);
  assert.match(delta, /B 实验/);
  assert.doesNotMatch(delta, /NaN|Infinity/);
});

test('chart handles aggregate-only results, secondary protocol notices, and blocks unaligned comparisons', () => {
  const { project } = demoBundle();
  const c = comparison(project, 'pretrain', 'low-lr');
  const rule = baselineRule('auc', 'fold_mean');
  const secondary = renderFoldChart(c, rule);
  assert.match(secondary, /预处理或模型选择条件存在差异或未记录/);
  assert.match(secondary, /2\/2 折变好/);
  const mismatched = { ...c, aligned: false };
  assert.ok(foldChartData(mismatched, 'auc').every(row => row.delta === null));
  assert.match(renderFoldChart(mismatched, rule), /数据划分或评估口径未对齐/);
  assert.doesNotMatch(renderFoldChart(mismatched, rule), /折变好/);
  assert.match(renderFoldChart(mismatched, rule), /口径待核对/);
  assert.match(renderFoldChart({}, undefined), /只有总体指标或尚无结果/);
  assert.deepEqual(foldChartRules(project, { a: { expectedFolds: 0, folds: [] } }), []);
});


test('evolution chooses the route-specific orientation and renders controls only on the canvas', () => {
  const { project } = demoBundle();
  const ui = { page: 'compare', view: 'route', graphOrientation: 'auto', left: 'context', right: 'pretrain' };
  const vertical = renderEvolution(project, ui);
  assert.match(vertical, /data-orientation="vertical" data-project=/);
  assert.match(vertical, /data-orientation="vertical" aria-pressed="true">竖向/);
  assert.match(vertical, /data-orientation="horizontal" aria-pressed="false">横向/);
  assert.match(vertical, /evolution-wire [^"]*" d="M [^"]+ V /);
  assert.match(vertical, /selected-edge/);
  const horizontal = renderEvolution(project, { ...ui, graphOrientation: 'horizontal' });
  assert.match(horizontal, /data-orientation="horizontal" data-project=/);
  assert.match(horizontal, /data-orientation="horizontal" aria-pressed="true">横向/);
  assert.match(horizontal, /evolution-wire [^"]*" d="M [^"]+ H /);
  for (const page of ['research', 'map']) {
    assert.match(renderEvolution(project, { ...ui, page }), /data-orientation="horizontal" data-project=/);
  }
  assert.doesNotMatch(renderEvolution(project, { ...ui, view: 'list' }), /data-action="graph-orientation"/);
});

test('delta chart gives compact A→B labels their own styling and at least 132 units per fold', () => {
  const { project } = demoBundle();
  const rule = baselineRule('auc', 'fold_mean');
  const c = comparison(project, 'base', 'pretrain');
  const html = renderFoldChart(c, rule);
  assert.match(html, /viewBox="0 0 784 232"/);
  assert.match(html, /class="fold-pair">76\.30%→79\.80%/);
  assert.match(html, /百分点/);
  assert.doesNotMatch(html, / pp\b/);
  assert.match(html, /class="fold-pair">76\.60%→68\.10%/);
  const centers = source => [...source.matchAll(/<text x="([\d.]+)" y="218" text-anchor="middle" class="fold-pair">/g)]
    .map(match => Number(match[1]));
  assert.equal(centers(html).length, 5);
  const more = { ...c, b: { ...c.b, expectedFolds: 8 } };
  const x = centers(renderFoldChart(more, rule));
  assert.equal(x.length, 8);
  assert.ok(x.slice(1).every((value, i) => value - x[i] >= 132));
});

test('panorama uses two radar polygons with Chinese axes and accessible metric detail', () => {
  const { project } = demoBundle();
  const c = comparison(project, 'base', 'pretrain');
  const html = renderPanorama(c, comparisonMetricRows(project, c));
  assert.match(html, /<polygon[^>]*class="radar-a"/);
  assert.match(html, /<polygon[^>]*class="radar-b"/);
  assert.match(html, /<polygon[^>]*class="panorama-ring"/);
  for (const label of ['AUC', '准确率', '敏感度', '特异度', '精确率']) assert.match(html, new RegExp('>' + label + '</text>'));
  assert.match(html, /data-fold-detail="AUC · A 对照 [^"]+→ B 实验/);
  assert.doesNotMatch(html, /NaN|Infinity/);
});

test('panorama falls back to paired horizontal bars for custom metrics or too few ratios', () => {
  const measurement = (key, value, unit) => ({ key, value, unit, aggregation: 'overall', scope: '测试集' });
  const c = { aligned: true, metricComparable: true,
    a: { measurements: [measurement('latency', 60, 'milliseconds'), measurement('brier', .12, 'unitless')] },
    b: { measurements: [measurement('latency', .05, 'seconds'), measurement('brier', .15, 'unitless')] },
  };
  const html = renderPanorama(c, []);
  assert.match(html, /2 项指标/);
  assert.match(html, /<rect[^>]*class="fold-a"/);
  assert.match(html, /<rect[^>]*class="fold-b"/);
  assert.match(html, /fold-mark better/);
  assert.match(html, /fold-mark worse/);
  assert.doesNotMatch(html, /radar-a|NaN|Infinity/);
  const unaligned = renderPanorama({ ...c, aligned: false }, []);
  assert.match(unaligned, /差值待核对/);
  assert.doesNotMatch(unaligned, /fold-mark better|fold-mark worse/);
});

test('trend uses selected snapshots along B ancestry and shows a parallel A reference', () => {
  const { project } = demoBundle();
  const c = comparison(project, 'gate', 'pretrain', undefined, 's-pre-partial');
  const trend = evolutionTrend(project, c, 'auc');
  assert.deepEqual(trend.points.map(point => point.code), ['V001', 'V002', 'V004']);
  assert.equal(trend.points.at(-1).completion, '4/5 折');
  assert.ok(trend.reference && trend.points.every(point => Number.isFinite(point.sd)));
  const html = renderTrend(trend);
  assert.match(html, /<polyline[^>]*class="trend-line"/);
  assert.match(html, /<polygon[^>]*class="trend-band"/);
  assert.match(html, /A 对照参考线 · V003/);
  assert.match(html, /均值 ± SD/);
  assert.match(html, />B 实验<\/text>/);
  const ancestor = renderTrend(evolutionTrend(project, comparison(project, 'context', 'pretrain'), 'auc'));
  assert.match(ancestor, />A 对照<\/text>/);
  assert.doesNotMatch(ancestor, /trend-reference/);
  assert.doesNotMatch(html + ancestor, /NaN|Infinity/);
});

test('trend leaves gaps for missing data and breaks incompatible adjacent segments', () => {
  const { project } = demoBundle();
  const c = comparison(project, 'gate', 'pretrain');
  project.snapshots = project.snapshots.filter(snapshot => snapshot.variantId !== 'context');
  const gap = evolutionTrend(project, c, 'auc');
  assert.equal(gap.points[1].value, null);
  const html = renderTrend(gap);
  assert.match(html, /trend-missing/);
  assert.match(html, /缺测或指标口径不同处保留断点/);
  assert.doesNotMatch(html, /trend-line|NaN|Infinity/);
  const single = renderTrend({ ...gap, points: [gap.points.at(-1)] });
  assert.match(single, /目前只有一个可绘制结果/);
  const branch = project.variants.find(variant => variant.id === 'pretrain');
  branch.protocol.dataset = '另一个队列';
  const unaligned = evolutionTrend(project, c, 'auc');
  assert.equal(unaligned.points.at(-1).breakBefore, true);
  assert.equal(unaligned.reference, null);
});

test('configuration labels localize known aliases and booleans without changing raw keys', () => {
  assert.equal(configLabel('hePenalty'), 'HE惩罚权重');
  assert.equal(configLabel('learningRate'), '学习率');
  assert.equal(configLabel('learning_rate'), '学习率');
  assert.equal(configLabel('customParameter'), 'customParameter');
  assert.equal(configValue(true), '开启');
  assert.equal(configValue(false), '关闭');
  const { project } = demoBundle();
  const tree = renderEvolution(project, { page: 'compare', view: 'list', left: 'base', right: 'gate' });
  assert.match(tree, /title="residual_gate"><code>残差门控/);
  assert.match(tree, /<code title="true">开启/);
  assert.match(tree, /aria-label="[^"]+A 对照"/);
  assert.match(tree, /title="设为 B 实验"/);
});

test('configuration paths and metadata remain available outside algorithm columns', () => {
  const diff = splitConfigDiff({
    outputDir: 'old', experiment_cache: 'old', checkpoint_path: 'old', sourceRun: 'old',
    expected_parameters: 100, model_parameters: 101, expected_keys: 4, state_dict_keys: 3, id_col: 'id', label_col: 'class', version: 1,
    unrelated: 'C:\\runs\\control', route: 'tag', hePenalty: 1,
  }, {
    outputDir: 'new', experiment_cache: 'new', checkpoint_path: 'new', sourceRun: 'new',
    expected_parameters: 200, model_parameters: 201, expected_keys: 8, state_dict_keys: 7, id_col: 'uid', label_col: 'outcome', version: 2,
    unrelated: 'tag', route: '/runs/example', hePenalty: .05,
  });
  assert.deepEqual(diff.algorithm.map(row => row.key), ['hePenalty']);
  assert.deepEqual(diff.runtime.map(row => row.key), ['outputDir', 'experiment_cache', 'checkpoint_path', 'sourceRun', 'unrelated', 'route']);
  assert.deepEqual(diff.metadata.map(row => row.key), ['expected_parameters', 'model_parameters', 'expected_keys', 'state_dict_keys', 'id_col', 'label_col', 'version']);
});

test('tree prioritizes changed training settings and retains four columns by default', () => {
  const base = { id: 'root', config: { note: '', model_parameters: 1, outputDir: 'base', opaque: 0, lr: 1, batchSize: 8, macro_lr: 1, split_seed: 0, weightDecay: 1 } };
  const children = Array.from({ length: 5 }, (_, i) => ({
    id: String(i), parentId: 'root', config: { ...base.config, note: 'log', model_parameters: 2, outputDir: 'new',
      opaque: 1, lr: .0002, batchSize: i % 2 ? 16 : 8, macro_lr: i % 2 ? .01 : 1, split_seed: i, weightDecay: 0 },
  }));
  const selected = differenceColumns([base, ...children]);
  assert.equal(selected.length, 4);
  assert.equal(new Set(selected).size, 4);
  assert.ok(selected.includes('lr') && selected.includes('weightDecay'));
  assert.ok(selected.every(key => ['lr','batchSize','macro_lr','split_seed','weightDecay'].includes(key)));
});

test('tree values show compact rates and seed arrays with full raw tooltips and forward branches', () => {
  const { project } = demoBundle();
  project.variants[1].config.macro_lr = .00005;
  project.variants[1].config.fold_seeds = [42, 1042, 2042, 3042, 4042];
  assert.equal(configValue(.00005), '5e-5');
  assert.equal(configValue(.00015), '1.5e-4');
  assert.equal(configValue(.0002), '2e-4');
  assert.equal(configValue([42,4042], 'fold_seeds'), '42, 4042');
  assert.equal(configValue([42,1042,2042,3042,4042], 'fold_seeds'), '42 等 5 折');
  assert.equal(configValue([2,3,4], 'input_size'), '2 等 3 项');
  const tree = renderEvolution(project, { page: 'compare', view: 'list', left: 'base', right: 'context' });
  assert.match(tree, /<code title="\[42,1042,2042,3042,4042\]">42 等 5 折/);
  assert.match(tree, /class="evolution-branch" aria-hidden="true">[├└]─<\/span>/);
  const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.evolution-branch\s*{[^}]*\bdirection:\s*ltr\b/);
  assert.doesNotMatch(css, /\.evolution-branch\s*{[^}]*\bdirection:\s*rtl\b/);
});
