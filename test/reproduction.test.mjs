import './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { demoBundle } from '../lib/demo.mjs';
import { mergeImport, migrateProjects } from '../lib/model.mjs';
import { applyReproductionOperation as operation, applyReproductionSync } from '../lib/reproductions.mjs';
import { checkOutcome, formatTargetValue, formatTargetDelta, targetOutcome, targetGroup, groupTargets, stripGroupPrefix, shortCheckNote } from '../public/reproduction-domain.js';
import { renderReproduction, targetFormValues } from '../public/reproduction.js';

const at = '2026-11-26T00:00:00Z';
const seed = () => {
  const { project } = demoBundle();
  return { projects: [project], activeProjectId: project.id, projectLayoutVersion: 2, events: [], imports: [], notes: [], revision: 1 };
};
const inputFor = state => ({ projectId: state.projects[0].id });
const save = (state, title = 'Example-Net', extra = {}) => operation(state, 'save', { ...inputFor(state), title, ...extra }, at).reproductionId;
const paper = state => state.projects[0].reproductions[0];
const update = (state, op, fields) => operation(state, op, { ...inputFor(state), reproductionId: paper(state).id, ...fields }, at);

test('paper creation and append-only templates are optional, preserve custom items and validate URL', () => {
  const state = seed();
  assert.equal(state.projects[0].reproductions, undefined);
  assert.match(renderReproduction(state.projects[0]), /暂无复现论文/);
  assert.throws(() => save(state, 'unsafe', { sourceUrl: 'javascript:alert(1)' }), /HTTP/);
  save(state, 'Paper', { template: 'general', sourceUrl: 'https://example.org/paper' });
  assert.equal(paper(state).checks.length, 6);
  assert.equal(paper(state).checks[0].source, 'template');
  assert.equal(paper(state).checks[0].manualLocked, false);
  const preexisting = { name: '患者级数据划分', group: '数据与划分', note: '本地备注' };
  update(state, 'check', preexisting);
  assert.equal(update(state, 'apply-template', { template: 'medical' }).added, 5);
  assert.equal(update(state, 'apply-template', { template: 'medical' }).added, 0);
  assert.equal(paper(state).checks.find(c => c.name === preexisting.name).note, preexisting.note);
  assert.equal(paper(state).tolerance, 1);
  assert.throws(() => save(state, ' paper '), /同名/);
  save(state, 'Second paper', { template: 'blank' });
  assert.equal(state.projects[0].reproductions.length, 2);
});

test('target outcomes use the latest real metrics, profile unit and direction, and running state', () => {
  const state = seed();
  save(state);
  const project = state.projects[0];
  const targetId = update(state, 'target', { name: 'Table 1', metric: 'auc', paperValue: .72, variantId: 'base' }).itemId;
  let target = paper(state).targets[0], outcome = targetOutcome(project, paper(state), target);
  assert.equal(target.id, targetId);
  assert.equal(outcome.status, 'good');
  assert.equal(formatTargetValue(outcome.measurement.value, target.unit), '72.12%');
  assert.throws(() => update(state, 'target', { id: targetId, paperValue: 72 }), /0 至 1/);
  assert.throws(() => update(state, 'target', { id: targetId, variantId: 'missing' }), /不存在/);
  update(state, 'target', { id: targetId, variantId: 'low-lr' });
  target = paper(state).targets[0];
  project.snapshots = project.snapshots.filter(snapshot => snapshot.variantId !== 'low-lr');
  assert.equal(targetOutcome(project, paper(state), target).status, 'work');
  project.metricProfile = { rules: [{ key: 'latency', label: '延迟', unit: 'milliseconds', aggregation: 'overall', decimals: 1 }] };
  const snapshot = project.snapshots.find(s => s.variantId === 'base');
  snapshot.measurements = [{ key: 'latency', value: .055, unit: 'seconds', aggregation: 'overall', scope: '' }];
  update(state, 'target', { name: 'Latency', metric: 'latency', paperValue: 60, variantId: 'base' });
  target = paper(state).targets.at(-1);
  outcome = targetOutcome(project, paper(state), target);
  assert.equal(target.unit, 'number');
  assert.equal(outcome.measurement.value, 55);
  assert.equal(outcome.status, 'bad');
  assert.equal(outcome.favorable, true);
});

test('checks read bound config and protocol and respect manual lock including manual values', () => {
  const { project } = demoBundle();
  const variant = project.variants.find(v => v.id === 'base');
  const check = { configKey: 'learning_rate', paperValue: '1e-3', ownValue: '', status: 'pending', manualLocked: false };
  assert.deepEqual(checkOutcome(check, variant), { status: 'good', ownValue: .001, fromVariant: true });
  assert.equal(checkOutcome({ ...check, paperValue: '' }, variant).status, 'unknown');
  assert.equal(checkOutcome({ ...check, configKey: 'protocol.split', paperValue: variant.protocol.split }, variant).status, 'good');
  assert.equal(checkOutcome({ ...check, paperValue: '2e-4' }, variant).status, 'bad');
  assert.deepEqual(checkOutcome({ ...check, ownValue: '手动值', status: 'bad', manualLocked: true }, variant),
    { status: 'bad', ownValue: '手动值', fromVariant: false });
  assert.equal(checkOutcome({ ...check, configKey: '__proto__' }, variant).status, 'pending');
});

test('AI events merge stable identities, protect human binding and locks, and never resurrect a deleted paper', () => {
  const state = seed(), project = state.projects[0];
  save(state, 'Example-Net');
  const targetId = update(state, 'target', { name: 'Table 1', metric: 'auc', paperValue: .72, variantId: 'base' }).itemId;
  const checkId = update(state, 'check', { name: '各折种子', targetId, group: '训练与随机性', status: 'bad', ownValue: '42', note: '人工笔记' }).itemId;
  const event = { id: 'sync1', input: { ...inputFor(state), key: 'example-doi', title: 'example-net',
    targets: [{ key: 'auc-table', name: 'TABLE 1', metric: 'auc', paperValue: .725, variantId: 'context' }],
    checks: [{ key: 'seed-check', targetKey: 'auc-table', name: '各折种子', paperValue: '1042', status: 'good', ownValue: '1042', note: 'AI' }],
  } };
  const result = applyReproductionSync(state, event, at);
  assert.equal(paper(state).id, result.reproductionId);
  assert.equal(paper(state).targets.length, 1);
  assert.equal(paper(state).targets[0].id, targetId);
  assert.equal(paper(state).targets[0].variantId, 'base');
  assert.equal(paper(state).targets[0].paperValue, .725);
  const check = paper(state).checks[0];
  assert.equal(check.id, checkId);
  assert.equal(check.paperValue, '1042');
  assert.deepEqual([check.status, check.ownValue, check.note, check.manualLocked], ['bad', '42', '人工笔记', true]);
  const revision = state.revision;
  assert.equal(applyReproductionSync(state, event, at).duplicate, true);
  assert.equal(state.revision, revision);
  const next = { id: 'sync2', input: { ...inputFor(state), key: 'example-doi', targets: [{ key: 'auc-table', variantId: 'context', allowRebind: true }] } };
  applyReproductionSync(state, next, at);
  assert.equal(paper(state).targets[0].variantId, 'context');
  const before = structuredClone(state);
  assert.throws(() => applyReproductionSync(state, { ...next, id: 'broken', input: { ...next.input,
    checks: [{ name: '无效引用', targetKey: 'missing' }] } }, at), /不存在/);
  assert.deepEqual(state, before);
  update(state, 'delete', {});
  assert.equal(state.deletedReproductions.length, 1);
  assert.equal(applyReproductionSync(state, { ...event, id: 'late' }, at).skipped, 'deleted');
  assert.equal(project.reproductions.length, 0);
});

test('imports keep local papers and historical project migration remaps variant bindings', () => {
  const state = seed();
  save(state);
  update(state, 'target', { name: 'Table 1', metric: 'auc', paperValue: .72, variantId: 'base' });
  const existing = structuredClone(paper(state));
  const bundle = demoBundle();
  bundle.project.snapshots[0].folds[0].metrics.auc = .81;
  const imported = mergeImport(state, bundle).state;
  assert.deepEqual(paper(imported), existing);
  assert.equal(migrateProjects(imported), imported);
  const legacy = seed();
  delete legacy.projectLayoutVersion;
  const other = demoBundle().project;
  other.originalId = legacy.projects[0].id;
  other.id = 'legacy-copy';
  other.variants[0].name = '修订版';
  other.variants[0].config = { warmup: 2 };
  other.reproductions = [existing];
  legacy.projects.push(other);
  const migrated = migrateProjects(legacy);
  assert.equal(migrated.projects.length, 1);
  assert.equal(paper(migrated).id, existing.id);
  assert.notEqual(paper(migrated).targets[0].variantId, 'base');
  assert.ok(migrated.projects[0].variants.some(v => v.id === paper(migrated).targets[0].variantId));
});

test('rendered table keeps aligned checks collapsed, exposes scoped checks and escapes text and links', () => {
  const state = seed(), project = state.projects[0];
  const reproductionId = save(state, '论文 <示例>', { sourceUrl: 'https://example.com', sourceLabel: '来源' });
  const targetId = update(state, 'target', { name: '主实验', metric: 'auc', paperValue: .72, variantId: 'base' }).itemId;
  update(state, 'check', { name: '一致且隐藏', group: '训练与随机性', status: 'good', ownValue: '原值' });
  update(state, 'check', { name: '存在差异', targetId, group: '评估与环境', paperValue: '<原文>', ownValue: '实现', status: 'bad' });
  const html = renderReproduction(project, { paperId: reproductionId, targetId });
  assert.match(html, /class="rp-table rp-checks"/);
  assert.match(html, /<th[^>]*>原文设定<\/th>[\s\S]*<th[^>]*>我的实现<\/th>/);
  assert.match(html, /✓ 一致且隐藏/);
  assert.doesNotMatch(html, /<strong[^>]*>一致且隐藏/);
  assert.match(html, /data-label="我的实现" class="rp-impl-diff"/);
  assert.match(html, /&lt;原文&gt;/);
  assert.match(html, /实测 72.12% · 5\/5 折/);
  assert.match(renderReproduction(project, { showAligned: true }), /<strong[^>]*>一致且隐藏/);
  assert.match(renderReproduction(project, { editor: { kind: 'template' } }), /data-repro-preview/);
});

test('groups paper tables before supplements and strips group and duplicated metric prefixes and suffixes', () => {
  const names = ['Table S14 · BUSI 10% · 作者权重复测 · DSC', 'Fig. 2: test', '表 10： Main', 'Table 2 - Ablation',
    '补充材料 F · Detailed', 'Table S2 - Metrics', '未标表', 'Table 1 · Main', '附表 1： 结果'];
  const targets = names.map((name, i) => ({ id: String(i), name }));
  const groups = groupTargets(targets, new Map([['0', { status: 'bad' }]]));
  assert.deepEqual(groups.map(group => group.name), ['Table 1','Table 2','Table 10','Table S1','Table S2','Table S14','Fig. 2','补充材料 F','其他实验']);
  assert.equal(targetGroup('Supplementary Table 3: test'), 'Table S3');
  assert.equal(targetGroup('TableSettings'), '其他实验');
  assert.equal(stripGroupPrefix(names[0], 'dice'), 'BUSI 10% · 作者权重复测');
  assert.equal(stripGroupPrefix('表 1： 主实验 · AUROC', 'auc'), '主实验');
  assert.equal(stripGroupPrefix('Table 1 · data · DSC', 'auc'), 'data · DSC');
  assert.equal(groups.find(group => group.name === 'Table S14').counts.bad, 1);
  assert.equal(formatTargetDelta(-0.000042, 'percent'), '0.00 百分点');
  assert.equal(formatTargetDelta(0.000042, 'percent'), '0.00 百分点');
  assert.equal(formatTargetDelta(-0.00006, 'percent'), '-0.01 百分点');
});

test('large papers render one issue group by default and expand search or status matches without inlining long notes', () => {
  const state = seed();
  save(state);
  const current = paper(state);
  const note = '已记录运行证据。'.repeat(20) + '/workspace/example/evidence/unique-path.txt';
  current.targets = Array.from({ length: 143 }, (_, index) => ({
    id: 'target-' + index, name: (index < 50 ? 'Table 1' : index < 100 ? 'Table 2' : 'Table S14') + ' · Dataset ' + index + ' · DSC',
    unit: 'percent', metric: 'dice', paperValue: .9, variantId: index === 50 || index === 100 ? 'base' : '',
    note: index === 50 ? note : '',
  }));
  state.projects[0].snapshots[0].measurements = [{ key: 'dice', value: .8, unit: 'ratio', aggregation: 'overall', scope: '' }];
  const render = view => renderReproduction(state.projects[0], view);
  let html = render({});
  assert.equal((html.match(/data-repro-group-open="true"/g) || []).length, 1);
  assert.match(html, /data-value="Table 2" data-repro-group-open="true"/);
  assert.equal((html.match(/data-repro-row=/g) || []).length, 50);
  assert.match(html, />Dataset 50<\/button>/);
  assert.match(html, />DSC<\/small>/);
  assert.match(html, /data-action="repro-target-note"/);
  assert.doesNotMatch(html, /unique-path\.txt/);
  assert.match(render({ targetNotes: new Set(['target-50']) }), /unique-path\.txt/);
  assert.equal((render({ filter: 'bad' }).match(/data-repro-group-open="true"/g) || []).length, 2);
  html = render({ targetSearch: ' dsc ' });
  assert.equal((html.match(/data-repro-group-open="true"/g) || []).length, 3);
  assert.equal((html.match(/data-repro-row=/g) || []).length, 143);
  assert.doesNotMatch(render({ targetGroups: new Set() }), /data-repro-row=/);
  assert.match(render({ targetSearch: 'found nowhere' }), /没有匹配的目标实验/);
  current.targets.forEach(target => { target.variantId = ''; });
  assert.match(render({}), /data-value="Table 1" data-repro-group-open="true"/);
});

test('audit defaults to four columns ordered by importance and caps aligned preview without losing details', () => {
  const state = seed();
  save(state);
  const current = paper(state);
  const long = '这是需要保留的完整原文。'.repeat(4);
  const note = '核对插值算法。；论文与补充材料未写明。；论文与补充材料未写明。';
  current.checks = [
    { id:'pending', name:'待查记录', group:'数据与划分', status:'pending', ownValue:'' },
    { id:'unknown', name:'未公开参数', group:'数据与划分', status:'unknown', ownValue:'' },
    { id:'bad', name:'存在差异', group:'数据与划分', paperValue:long, ownValue:'实现值', status:'bad', note },
    ...Array.from({ length: 20 }, (_, i) => ({ id:'good'+i, name:'一致项'+i, group:'数据与划分', status:'good', ownValue:'' })),
  ];
  const project = state.projects[0];
  const html = renderReproduction(project);
  const checks = html.split('class="rp-table rp-checks"')[1];
  assert.equal((checks.match(/role="columnheader"/g) || []).length, 4);
  assert.ok(checks.indexOf('存在差异') < checks.indexOf('未公开参数') && checks.indexOf('未公开参数') < checks.indexOf('待查记录'));
  assert.doesNotMatch(checks, /<th[^>]*>排查备注|核对插值算法/);
  assert.equal((html.match(/✓ 一致项/g) || []).length, 5);
  assert.match(html, /\+15 项/);
  const expanded = renderReproduction(project, { showAligned: true, checkDetails: new Set(['bad']) });
  assert.match(expanded, /<strong[^>]*>一致项19/);
  assert.match(expanded, /<dt>排查备注<\/dt><dd>核对插值算法<\/dd>/);
  assert.doesNotMatch(expanded, /论文与补充材料未写明/);
  assert.equal(current.checks[2].note, note);
  assert.equal(shortCheckNote(note), '核对插值算法');
  assert.doesNotMatch(renderReproduction(project, { checkStatus: 'bad' }), /待查记录|未公开参数/);
});


test('recorded measurements cover cross-variant targets and take priority over running fallback', () => {
  const state = seed();
  const project = state.projects[0];
  const paper = { tolerance: 1 };
  const target = { metric: 'auc', unit: 'percent', paperValue: .813, measuredValue: .8107, measuredSource: 'exp009 宏平均' };
  let result = targetOutcome(project, paper, target);
  assert.equal(result.status, 'good');
  assert.equal(result.sourceKind, 'recorded');
  assert.equal(result.measuredSource, 'exp009 宏平均');
  assert.deepEqual(result.measurement, { value: .8107, aggregation: 'recorded' });
  assert.equal(formatTargetDelta(result.delta, 'percent'), '-0.23 百分点');
  result = targetOutcome(project, paper, { ...target, paperValue: .77, measuredSource: '' });
  assert.equal(result.status, 'bad');
  assert.equal(result.favorable, true);
  assert.equal(result.measuredSource, '已核验记录');

  result = targetOutcome(project, paper, { ...target, variantId: 'base' });
  assert.equal(result.sourceKind, 'variant');
  assert.equal(formatTargetValue(result.measurement.value, target.unit), '72.12%');
  project.snapshots = project.snapshots.filter(snapshot => snapshot.variantId !== 'low-lr');
  assert.equal(targetOutcome(project, paper, { ...target, variantId: 'low-lr' }).sourceKind, 'recorded');
  assert.equal(targetOutcome(project, paper, { ...target, variantId: 'low-lr', measuredValue: null }).status, 'work');
  assert.equal(targetOutcome(project, paper, { ...target, measuredValue: null }).status, 'pending');
  assert.equal(targetOutcome(project, paper, { metric: 'brier', unit: 'number', paperValue: .2, measuredValue: 0 }).favorable, true);
});

test('target validation accepts empty and scalar results, and rejects invalid measurement formats', () => {
  const state = seed();
  save(state);
  const id = update(state, 'target', { name: 'Table 1', metric: 'auc', paperValue: .8 }).itemId;
  for (const measuredValue of [-.01, 1.01, NaN, Infinity, '0.81', true]) {
    assert.throws(() => update(state, 'target', { id, measuredValue }), /实测值/);
  }
  assert.throws(() => update(state, 'target', { id, measuredSource: '字'.repeat(81) }), /实测来源/);
  update(state, 'target', { id, measuredValue: .8, measuredSource: '试验' });
  update(state, 'target', { id, measuredValue: '', measuredSource: '' });
  assert.equal(paper(state).targets[0].measuredValue, null);
  assert.equal(paper(state).targets[0].measuredSource, '');
  assert.equal(paper(state).targets[0].measuredManualLocked, true);
  update(state, 'target', { name: 'Latency', metric: 'latency', paperValue: 25, measuredValue: 19.5, unit: 'number' });
  assert.equal(paper(state).targets[1].measuredValue, 19.5);
});

test('AI sync can refresh measurements until researchers edit or clear them', () => {
  const state = seed();
  const projectId = state.projects[0].id;
  const event = (id, patch) => ({ id, input: { projectId, key: 'paper-ai', title: 'Paper',
    targets: [{ key: 'table', name: 'Table 1', metric: 'auc', paperValue: .81, ...patch }] } });
  applyReproductionSync(state, event('first-result', { measuredValue: .8107, measuredSource: 'exp009 宏平均' }), at);
  const record = () => paper(state).targets[0];
  assert.equal(record().measuredValue, .8107);
  assert.equal(record().measuredSource, 'exp009 宏平均');
  update(state, 'target', { id: record().id, variantId: 'base' });
  assert.equal(record().measuredManualLocked, undefined);
  applyReproductionSync(state, event('second-result', { measuredValue: .8174, measuredSource: '作者权重复测' }), at);
  assert.equal(record().measuredValue, .8174);
  assert.equal(record().measuredSource, '作者权重复测');
  const values = targetFormValues({ paperValue:'81', measuredValue:'81.74', measuredSource:'作者权重复测', unit:'percent' }, record());
  update(state, 'target', { id: record().id, ...values });
  assert.equal(record().measuredManualLocked, undefined);
  update(state, 'target', { id: record().id, measuredSource: '人工核验' });
  assert.equal(record().measuredManualLocked, true);
  applyReproductionSync(state, event('third-result', { measuredValue: .8111, measuredSource: 'AI' }), at);
  assert.equal(record().measuredValue, .8174);
  assert.equal(record().measuredSource, '人工核验');
  update(state, 'target', { id: record().id, variantId: '' });
  assert.equal(record().measuredValue, .8174);
  assert.equal(record().measuredManualLocked, true);
  update(state, 'target', { id: record().id, measuredValue: null, measuredSource: '' });
  applyReproductionSync(state, event('after-clear', { measuredValue: .8101, measuredSource: 'AI' }), at);
  assert.equal(record().measuredValue, null);
  assert.equal(record().measuredSource, '');
});

test('recorded result has its own label and fields support percentage entry and clearing', () => {
  const state = seed();
  save(state);
  const payload = targetFormValues({ name: 'Table 1 · 六数据集宏平均', metric: 'auc',
    paperValue: '81.20', unit: 'percent', measuredValue: '81.07', measuredSource: 'exp009 宏平均' });
  assert.equal(payload.measuredValue, .8107);
  const { itemId } = update(state, 'target', payload);
  const project = state.projects[0];
  let markup = renderReproduction(project, { editor: { kind: 'target', id: itemId } });
  assert.match(markup, /实测 81\.07%/);
  assert.match(markup, /class="rp-recorded-source"[^>]*>exp009 宏平均/);
  assert.match(markup, /name="measuredValue" value="81\.07"[^>]*max="100"/);
  assert.match(markup, /name="measuredSource" value="exp009 宏平均"[^>]*maxlength="80"/);
  const cleared = targetFormValues({ ...payload, paperValue:'81.20', measuredValue:'', measuredSource:'' });
  assert.equal(cleared.measuredValue, null);
  assert.equal(cleared.measuredSource, '');
  update(state, 'target', { id: itemId, ...cleared });
  markup = renderReproduction(project);
  assert.doesNotMatch(markup, /实测 81\.07%|rp-recorded-source/);
  assert.match(markup, /0\/1 未开始/);
});

test('partial and running measurements keep their deltas without counting towards alignment', () => {
  const state = seed(), project = state.projects[0];
  save(state);
  update(state, 'target', { name: 'Table 1 · 分阶段取得指标', metric: 'auc', paperValue: .7057, variantId: 'base' });
  const snapshot = project.snapshots.find(s => s.variantId === 'base');
  const folds = snapshot.folds.map(fold => ({ ...fold, metrics: { ...fold.metrics, auc: .7212 } }));
  snapshot.folds = folds.slice(0, 2);
  const record = paper(state), target = record.targets[0];
  record.tolerance = 2;
  const run = project.runs.find(r => r.variantId === 'base');
  run.state = 'ended';
  const result = targetOutcome(project, record, target);
  assert.equal(result.status, 'work');
  assert.equal(result.partial, true);
  assert.equal(result.sourceKind, 'variant');
  assert.ok(result.favorable);
  assert.equal(formatTargetDelta(result.delta, 'percent'), '+1.55 百分点');
  let html = renderReproduction(project);
  assert.match(html, /<progress class="rp-meter" value="0" max="1" aria-label="已对齐 0 \/ 1"/);
  assert.match(html, /class="rp-delta ">\+1\.55 百分点/);
  assert.match(html, /class="rp-badge rp-work">阶段结果/);
  record.tolerance = 1;
  assert.equal(targetOutcome(project, record, target).status, 'work');
  snapshot.folds = folds;
  run.state = 'running';
  assert.equal(targetOutcome(project, record, target).status, 'work');
  html = renderReproduction(project);
  assert.match(html, /class="rp-badge rp-work">复现中/);
  assert.doesNotMatch(html, /class="rp-badge rp-work">阶段结果/);
  run.state = 'ended';
  assert.equal(targetOutcome(project, record, target).status, 'bad');
  record.tolerance = 2;
  assert.match(renderReproduction(project), /<progress class="rp-meter" value="1" max="1"/);
});

test('fold-mean alignment uses actual per-metric coverage and leaves independent aggregates intact', () => {
  const state = seed(), p = state.projects[0];
  save(state);
  update(state, 'target', { name: 'Table 1 · AUC', metric: 'auc', paperValue: .763, variantId: 'base' });
  const record = paper(state), target = record.targets[0];
  const snapshot = p.snapshots.find(s => s.variantId === 'base');
  snapshot.folds = snapshot.folds.map((fold, i) => ({ ...fold, metrics: i ? { acc: .7 } : { auc: .763 } }));
  const outcome = () => targetOutcome(p, record, target);
  assert.deepEqual(outcome().measurement, { value: .763, aggregation: 'fold_mean', observedFolds: 1, expectedFolds: 5 });
  assert.equal(outcome().status, 'work');
  let html = renderReproduction(p);
  assert.match(html, /实测 76\.30% · AUC 1\/5 折/);
  assert.match(html, /rp-work">阶段结果/);
  assert.match(html, /<progress class="rp-meter" value="0" max="1"/);
  for (const aggregation of ['overall', 'pooled', 'unknown']) {
    snapshot.measurements = [{ key: 'auc', aggregation, value: .763, unit: 'ratio' }];
    if (aggregation === 'unknown') p.metricProfile = { rules: [{ key: 'auc', aggregation, unit: 'ratio' }] };
    assert.equal(outcome().status, 'good');
    assert.deepEqual(outcome().measurement, { value: .763, aggregation });
  }
  delete p.metricProfile;
  snapshot.measurements = [{ key: 'auc', aggregation: 'overall', value: .763, unit: 'ratio' }];
  const folds = snapshot.folds;
  snapshot.folds = folds.slice(0, 1);
  assert.equal(outcome().status, 'work');
  snapshot.folds = [];
  snapshot.expectedFolds = 0;
  assert.equal(outcome().status, 'good');
  snapshot.measurements = [];
  snapshot.expectedFolds = 5;
  snapshot.folds = folds.map(fold => ({ ...fold, metrics: { auc: .763 } }));
  assert.equal(outcome().status, 'good');
  assert.equal(outcome().measurement.observedFolds, 5);
  html = renderReproduction(p);
  assert.match(html, /实测 76\.30% · 5\/5 折/);
  assert.match(html, /<progress class="rp-meter" value="1" max="1"/);
});
