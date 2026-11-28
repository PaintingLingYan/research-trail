import './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateBundle, comparison, mergeImport, migrateProjects, renameProject, editVariant, digest } from '../lib/model.mjs';
import { markdownReport, latestSnapshot } from '../public/domain.js';
import { demoBundle, templateBundle } from '../lib/demo.mjs';

test('demonstration and empty-input template validate without fabricated results', () => {
  const demo = validateBundle(demoBundle());
  assert.equal(demo.variants.length, 6);
  assert.equal(demo.demo, true);
  const template = validateBundle(templateBundle());
  assert.equal(template.snapshots.length, 0);
});

test('later partial audit of the same run keeps the full result selected, while a new run stays independent', () => {
  const p = validateBundle(demoBundle());
  const full = p.snapshots.find(s => s.id === 's-pre-full');
  const partial = { ...structuredClone(full), id: 'late-audit', folds: full.folds.slice(0, 3) };
  p.snapshots.push(partial);
  assert.equal(latestSnapshot(p, full.variantId).id, full.id);
  assert.equal(comparison(p, 'context', full.variantId).b.id, full.id);
  assert.equal(comparison(p, 'context', full.variantId, '', partial.id).b.id, partial.id);
  const retry = { ...partial, id: 'new-run-partial', runId: 'separate-run' };
  p.snapshots.push(retry);
  assert.equal(latestSnapshot(p, full.variantId).id, retry.id);
});

test('partial comparison uses identical folds and does not count absent fold as zero', () => {
  const p = validateBundle(demoBundle());
  const c = comparison(p, 'context', 'pretrain', 's-context', 's-pre-partial');
  assert.deepEqual(c.common, ['1', '2', '3', '4']);
  assert.equal(c.summary[0].right.n, 4);
  assert.ok(c.summary[0].delta > 0);
  const full = comparison(p, 'context', 'pretrain', 's-context', 's-pre-full');
  assert.equal(full.summary[0].right.n, 5);
  assert.ok(full.summary[0].delta < 0);
  assert.equal(p.snapshots.find(s => s.id === 's-pre-partial').folds.length, 4);
});

test('pooled and mean-fold metrics keep distinct aggregation labels in comparison', () => {
  const p = validateBundle(demoBundle());
  for (const v of p.variants.slice(0, 2)) {
    const s = p.snapshots.find(x => x.variantId === v.id);
    s.summaryMetrics = { auc: { value: .71, aggregation: 'pooled out-of-fold AUROC' }, brier: { value: .22, aggregation: 'pooled out-of-fold Brier' } };
    for (const f of s.folds) {
      f.metrics.brier = .23;
      f.aggregations.brier = 'mean of fold-wise Brier';
    }
  }
  const c = comparison(p, 'base', 'context');
  assert.equal(c.summary.find(m => m.metric === 'auc').right.aggregation, 'pooled out-of-fold AUROC');
  assert.equal(c.summary.find(m => m.metric === 'auc').right.n, 1);
  assert.equal(c.summary.find(m => m.metric === 'brier').right.aggregation, 'pooled out-of-fold Brier');
  assert.equal(c.summary.find(m => m.metric === 'brier').right.n, 1);
});

test('matching snapshots are enriched with missing pooled metrics without creating revisions', () => {
  const source = validateBundle(demoBundle());
  const incoming = demoBundle();
  const oldSnapshot = source.snapshots[0];
  const incomingSnapshot = incoming.project.snapshots.find(s => s.id === oldSnapshot.id);
  incomingSnapshot.summaryMetrics = {
    auc: { value: .7054, aggregation: 'pooled OOF AUROC' },
    ap: { value: .6912, aggregation: 'pooled OOF average precision' },
  };
  const state = stateWith(source);
  const merged = mergeImport(state, incoming, source.id);
  const project = merged.state.projects[0];
  assert.equal(merged.duplicate, false);
  assert.equal(project.snapshots.length, source.snapshots.length);
  assert.equal(project.snapshots.find(s => s.id === oldSnapshot.id).summaryMetrics.auc.value, .7054);
  assert.equal(project.snapshots.find(s => s.id === oldSnapshot.id).summaryMetrics.ap.value, .6912);
  assert.equal(project.snapshots.find(s => s.id === oldSnapshot.id).folds[0].metrics.auc, oldSnapshot.folds[0].metrics.auc);
  assert.equal(mergeImport(merged.state, incoming, source.id).duplicate, true);

  const conflict = structuredClone(incoming);
  conflict.project.snapshots[0].summaryMetrics.auc.value = .8;
  const withConflict = mergeImport(merged.state, conflict, source.id).state.projects[0];
  assert.equal(withConflict.snapshots.length, source.snapshots.length + 1);
  assert.equal(withConflict.snapshots.find(s => s.id === oldSnapshot.id).summaryMetrics.auc.value, .7054);
});

test('an identical prior import may persist missing pooled metrics exactly once', () => {
  const source = validateBundle(demoBundle()), incoming = demoBundle();
  incoming.project.snapshots[0].summaryMetrics = { auc: { value: .7054, aggregation: 'pooled OOF AUROC' } };
  const state = stateWith(source);
  state.imports.push({ id: 'prior-import', fingerprint: digest(validateBundle(incoming)), projectId: source.id });
  const enriched = mergeImport(state, incoming, source.id);
  assert.equal(enriched.duplicate, true);
  assert.equal(enriched.enriched, true);
  assert.equal(enriched.state.projects[0].snapshots.length, source.snapshots.length);
  assert.equal(enriched.state.projects[0].snapshots[0].summaryMetrics.auc.value, .7054);
  assert.equal(enriched.state.revision, state.revision + 1);
  const repeated = mergeImport(enriched.state, incoming, source.id);
  assert.equal(repeated.duplicate, true);
  assert.equal(repeated.enriched, false);
  assert.equal(repeated.state.revision, enriched.state.revision);
});

test('default comparison follows the selected baseline branch, not an unrelated source anchor', () => {
  const p = validateBundle(demoBundle());
  const clinical = { ...structuredClone(p), id: 'demo-project', name: '合成影像课题', baselineId: 'main', variants: [
    { ...p.variants[0], id: 'source', parentId: null }, { ...p.variants[1], id: 'main', parentId: 'source' },
    { ...p.variants[2], id: 'ablation', parentId: 'main' },
  ], snapshots: [
    { ...structuredClone(p.snapshots[0]), id: 'main-result', variantId: 'main', runId: 'main-run', summaryMetrics: { auc: { value: .7054, aggregation: 'pooled OOF AUROC' } } },
    { ...structuredClone(p.snapshots[1]), id: 'ablation-result', variantId: 'ablation', runId: 'ablation-run', summaryMetrics: { auc: { value: .6936, aggregation: 'pooled OOF AUROC' } } },
  ], runs: [] };
  const c = comparison(clinical, 'main', 'ablation');
  assert.equal(c.summary.find(m => m.metric === 'auc').left.mean, .7054);
  assert.equal(c.summary.find(m => m.metric === 'auc').right.mean, .6936);
  assert.equal(c.summary.find(m => m.metric === 'auc').delta, .6936 - .7054);
});

test('editing route labels preserves experiment evidence and survives a matching import', () => {
  const state = { schemaVersion: 1, projectLayoutVersion: 2, revision: 1, projects: [validateBundle(demoBundle())], events: [], imports: [], notes: [], activeProjectId: 'demo-medical' };
  const p = state.projects[0], before = structuredClone(p);
  const edited = editVariant(state, p.id, 'pretrain', { name: '研究者命名', summary: '记录实际变化', parentId: 'context' });
  const current = edited.projects[0], variant = current.variants.find(v => v.id === 'pretrain');
  assert.equal(variant.name, '研究者命名');
  assert.equal(variant.parentId, 'context');
  assert.deepEqual(current.snapshots, before.snapshots);
  assert.deepEqual(current.runs, before.runs);
  assert.deepEqual(variant.config, before.variants.find(v => v.id === 'pretrain').config);
  assert.equal(state.projects[0].variants.find(v => v.id === 'pretrain').name, before.variants.find(v => v.id === 'pretrain').name);
  assert.equal(edited.events.at(-1).type, 'variant-edit');
  const merged = mergeImport(edited, demoBundle(), p.id).state.projects[0];
  assert.equal(merged.variants.find(v => v.id === 'pretrain').name, '研究者命名');
  assert.equal(merged.variants.find(v => v.id === 'pretrain').parentId, 'context');
  assert.throws(() => editVariant(edited, p.id, 'pretrain', { name: ' ', summary: '', parentId: null }), /方案名称/);
  assert.throws(() => editVariant(edited, p.id, 'context', { name: 'x', summary: '', parentId: 'pretrain' }), /循环/);
});

test('same fold labels cannot establish alignment for different or unknown partitions', () => {
  const p = validateBundle(demoBundle());
  p.variants.find(v => v.id === 'pretrain').protocol.split = 'another-partition';
  assert.equal(comparison(p, 'context', 'pretrain').summary[0].delta, null);
  p.variants.find(v => v.id === 'pretrain').protocol.split = '';
  assert.equal(comparison(p, 'context', 'pretrain').aligned, false);
});

test('different evaluation or metric definitions suppress improvement claims', () => {
  const p = validateBundle(demoBundle());
  p.variants.find(v => v.id === 'pretrain').protocol.metricDefinition = '';
  assert.equal(comparison(p, 'context', 'pretrain').summary[0].delta, null);
});

test('a metric uses paired non-missing folds on both sides', () => {
  const p = validateBundle(demoBundle());
  delete p.snapshots.find(s => s.id === 's-context').folds[1].metrics.f1;
  const c = comparison(p, 'context', 'pretrain');
  assert.equal(c.summary.find(s => s.metric === 'f1').left.n, 4);
  assert.equal(c.summary.find(s => s.metric === 'f1').right.n, 4);
});

test('rejects duplicate folds, cyclic lineage and out-of-unit metrics', () => {
  const duplicate = demoBundle();
  duplicate.project.snapshots[0].folds[1].id = '1';
  assert.throws(() => validateBundle(duplicate), /重复折/);
  const cycle = demoBundle();
  cycle.project.variants[0].parentId = 'pretrain';
  assert.throws(() => validateBundle(cycle), /循环/);
  const badMetric = demoBundle();
  badMetric.project.snapshots[0].folds[0].metrics.auc = 72.5;
  assert.throws(() => validateBundle(badMetric), /0—1/);
});

test('rejects result provenance from another algorithm variant', () => {
  const input = demoBundle();
  input.project.snapshots[0].folds[0].sourceRunId = 'r-gate';
  assert.throws(() => validateBundle(input), /其他算法/);
});

test('changed imports stay in one project, preserve results and notes, and deduplicate', () => {
  const original = validateBundle(demoBundle());
  const state = {
    schemaVersion: 1, revision: 1, activeProjectId: original.id, projects: [original],
    imports: [{ fingerprint: digest(original), projectId: original.id }],
    notes: [{ id: 'n1', projectId: original.id, variantId: original.snapshots[0].variantId, snapshotIds: [original.snapshots[0].id] }], events: [],
  };
  const same = mergeImport(state, demoBundle());
  assert.equal(same.duplicate, true);
  const updated = demoBundle();
  updated.project.snapshots[0].folds[0].metrics.auc = .8;
  const added = mergeImport(state, updated);
  assert.equal(added.state.projects.length, 1);
  assert.equal(state.projects.length, 1);
  assert.equal(added.projectId, original.id);
  assert.equal(added.state.projects[0].variants.length, original.variants.length);
  assert.equal(added.state.projects[0].snapshots.length, original.snapshots.length + 1);
  assert.equal(added.state.projects[0].importHistory.length, 2);
  assert.equal(added.state.projects[0].snapshots.at(-1).folds[0].metrics.auc, .8);
  assert.deepEqual(added.state.notes, state.notes);
  const again = mergeImport(added.state, updated);
  assert.equal(again.duplicate, true);
  assert.equal(again.projectId, added.projectId);
  assert.equal(added.state.projects[0].snapshots[0].folds[0].metrics.auc, .763);
});

const stateWith = original => ({
  schemaVersion: 1, revision: 1, activeProjectId: original.id, projects: [original],
  imports: [{ fingerprint: digest(original), projectId: original.id, importedAt: '2026-11-06T20:00:00+08:00' }],
  notes: [], events: [],
});

test('renaming persists through imports and rejects empty or overly long names', () => {
  const original = validateBundle(demoBundle());
  const initial = stateWith(original);
  const renamed = renameProject(initial, original.id, '  我的医学影像项目  ');
  assert.equal(renamed.projects[0].name, '我的医学影像项目');
  assert.equal(initial.projects[0].name, original.name);
  const update = demoBundle();
  update.project.subtitle = '新增实验记录';
  const imported = mergeImport(renamed, update);
  assert.equal(imported.state.projects.length, 1);
  assert.equal(imported.state.projects[0].name, '我的医学影像项目');
  assert.equal(imported.state.events[0].type, 'project-rename');
  assert.throws(() => renameProject(renamed, original.id, '  '), /1—100/);
  assert.throws(() => renameProject(renamed, original.id, 'a'.repeat(101)), /1—100/);
});

test('selected project accepts a package with a different source ID; equal names alone do not merge', () => {
  const original = validateBundle(demoBundle()), initial = stateWith(original);
  const extra = templateBundle();
  extra.project.demo = true;
  extra.project.name = original.name;
  const separate = mergeImport(initial, extra);
  assert.equal(separate.state.projects.length, 2);
  const joined = mergeImport(initial, extra, original.id);
  assert.equal(joined.state.projects.length, 1);
  assert.equal(joined.state.projects[0].variants.length, original.variants.length + 1);
  assert.ok(joined.state.projects[0].aliases.includes(extra.project.id));
  assert.equal(mergeImport(joined.state, extra).duplicate, true);
});

test('explicit new-project import separates a bundle whose source id already exists', () => {
  const original=validateBundle(demoBundle()),initial=stateWith(original);
  const result=mergeImport(initial,demoBundle(),'',true);
  assert.equal(result.state.projects.length,2);
  assert.notEqual(result.projectId,original.id);
  assert.equal(result.state.projects[0].id,original.id);
  assert.equal(result.state.projects[1].name,original.name);
  assert.equal(result.state.activeProjectId,result.projectId);
});

test('algorithm edits with reused IDs preserve the old algorithm and remap result provenance', () => {
  const original = validateBundle(demoBundle()), initial = stateWith(original);
  const changed = demoBundle();
  changed.project.variants.find(v => v.id === 'context').config.test_new_algorithm = true;
  const result = mergeImport(initial, changed).state.projects[0];
  assert.equal(result.variants.length, original.variants.length + 1);
  const updated = result.variants.find(v => v.originId === 'context');
  const snap = result.snapshots.find(s => s.variantId === updated.id);
  const run = result.runs.find(r => r.id === snap.runId);
  assert.equal(run.variantId, updated.id);
  assert.ok(snap.folds.every(f => !f.sourceRunId || result.runs.find(r => r.id === f.sourceRunId).variantId === updated.id));
  assert.equal(result.variants.find(v => v.id === 'context').config.test_new_algorithm, undefined);
  validateBundle({ schemaVersion: 1, project: result });
  const repeated = mergeImport({ ...initial, projects: [result], imports: [] }, changed);
  assert.equal(repeated.state.projects[0].variants.length, result.variants.length);
  assert.equal(repeated.state.projects[0].snapshots.length, result.snapshots.length);
});

test('legacy project snapshots merge once; notes keep the exact results they referenced', () => {
  const original = validateBundle(demoBundle()), initial = stateWith(original);
  const newer = structuredClone(original);
  newer.originalId = original.id;
  newer.id = `${original.id}__legacy`;
  newer.name += ' · 新快照';
  newer.snapshots[0].folds[0].metrics.auc = .8;
  initial.projects.push(newer);
  initial.activeProjectId = newer.id;
  initial.imports.push({ fingerprint: 'legacy', projectId: newer.id });
  initial.notes = [
    { id: 'old', projectId: original.id, variantId: original.snapshots[0].variantId, snapshotIds: [original.snapshots[0].id] },
    { id: 'new', projectId: newer.id, variantId: newer.snapshots[0].variantId, snapshotIds: [newer.snapshots[0].id] },
  ];
  const migrated = migrateProjects(initial);
  assert.equal(migrated.projects.length, 1);
  assert.equal(migrated.activeProjectId, original.id);
  assert.equal(migrated.projects[0].name, original.name);
  assert.equal(migrated.projects[0].importHistory.length, 2);
  assert.ok(migrated.imports.every(i => i.projectId === original.id));
  const [before, after] = migrated.notes.map(n => migrated.projects[0].snapshots.find(s => s.id === n.snapshotIds[0]));
  assert.equal(before.folds[0].metrics.auc, .763);
  assert.equal(after.folds[0].metrics.auc, .8);
  assert.equal(migrateProjects(migrated), migrated);
  assert.equal(initial.projects.length, 2);
  assert.equal(initial.notes[1].projectId, newer.id);
});

test('a custom benchmark result can be imported without inventing folds',()=>{
  const bundle=demoBundle(),entry={key:'latency_p95',aggregation:'overall',unit:'seconds',value:.18,scope:'固定负载'};
  bundle.project.snapshots[0].folds=[];
  delete bundle.project.snapshots[0].expectedFolds;
  bundle.project.snapshots[0].measurements=[entry];
  const snapshot=validateBundle(bundle).snapshots[0];
  assert.equal(snapshot.expectedFolds,0);
  assert.deepEqual(snapshot.measurements,[entry]);
  bundle.project.snapshots[0].measurements.push({...entry,value:.17});
  assert.throws(()=>validateBundle(bundle),/范围重复/);
});
test('Markdown export includes scope, provenance and synthetic-data warning', () => {
  const p = validateBundle(demoBundle()), c = comparison(p, 'context', 'pretrain');
  const report = markdownReport(p, c);
  assert.match(report, /演示数据/);
  assert.match(report, /s-pre-full/);
  assert.match(report, /结果来源/);
  assert.match(report, /不自动归因/);
});

test('result images accept local raster snapshots and reject external or active content', () => {
  const input = demoBundle();
  input.project.snapshots[0].images = [{ title: '本地测试图', dataUrl: 'data:image/png;base64,aGVsbG8=' }];
  assert.equal(validateBundle(input).snapshots[0].images[0].title, '本地测试图');
  input.project.snapshots[0].images[0].dataUrl = 'https://example.com/tracker.png';
  assert.throws(() => validateBundle(input), /结果图仅支持/);
  input.project.snapshots[0].images[0].dataUrl = 'data:image/svg+xml;base64,PHN2Zz4=';
  assert.throws(() => validateBundle(input), /结果图仅支持/);
});

test('Markdown reports current judgments and direct revision history with intact evidence', () => {
  const p = validateBundle(demoBundle()), c = comparison(p, 'context', 'pretrain');
  const add = (id, date, body, revisesId, options = {}) => ({
    id, projectId: p.id, variantId: c.left.id, createdAt: '2026-11-' + date + 'T08:00:00Z',
    body, snapshotIds: ['evidence-' + id], revisesId, ...options,
  });
  const notes = [
    add('latest', '28', '最终判断\n保留第二行', 'middle'),
    add('first', '24', '最初判断'),
    add('middle', '26', '中间判断', 'first'),
    add('parallel', '27', '独立判断'),
    add('foreign', '29', '无关内容', 'latest', { projectId: 'another' }),
  ];
  const text = markdownReport(p, c, notes);
  assert.match(text, /【当前判断】 2026-11-28T08:00:00Z（修订自 2026-11-26T08:00:00Z 的判断） · 最终判断\n  保留第二行（依据快照：evidence-latest）/);
  assert.match(text, /【修订前判断（已修订）】 2026-11-24T08:00:00Z（被 2026-11-26T08:00:00Z 的判断替代） · 最初判断（依据快照：evidence-first）/);
  assert.match(text, /【修订前判断（已修订）】 2026-11-26T08:00:00Z（修订自 2026-11-24T08:00:00Z 的判断）（被 2026-11-28T08:00:00Z 的判断替代） · 中间判断/);
  assert.match(text, /【当前判断】 2026-11-27T08:00:00Z · 独立判断/);
  assert.doesNotMatch(text, /无关内容/);
});
