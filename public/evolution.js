import { layoutGraph } from './graph.js';
import { METRICS, comparisonMetricText, latestSnapshot, stats } from './domain.js';
import { aggregationOf, baselineRule, deltaTone, legacyMeasurement, measurementDifference, numericMeasurement } from './metric-profile.js';
import { escapeHtml as esc, foldChartRules } from './compare-visuals.js';

const runtimeKeys = /^(gpu(?:_?id|_?ids|_?index|_?device|_?count|_?memory|_?type|s)?|device(?:_?id|_?type)?|cuda(?:_?version|_?device|_?visible_?devices)?|host(?:_?name)?|server(?:_?name|_?alias)?|(?:num_?|data_?loader_?)?workers?|node(?:_?name|_?id)?|source_?run)$/i;

const normalizeKey = key => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
const pathKey = /(?:^|_)(?:dir|path|root|cache|file|folder|ckpt|checkpoint_?path|output_?dir|log_?dir|save_?dir|data_?dir)(?:$|_)|(?:Dir|Path|Root|Cache|File|Folder)$/;
const pathValue = value => typeof value === 'string' && /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(value.trim());
const metadataKeys = /^(?:(?:expected|model|num|total|trainable)_(?:parameters|params|keys)|state_dict_keys|id_col|label_col|version|note|notes)$/;
const priorityKeys = new Set([
  'lr', 'learning_rate', 'macro_lr', 'detector_lr', 'classification_lr', 'seed', 'split_seed', 'fold_seeds', 'seeds',
  'epochs', 'max_epochs', 'detector_epochs', 'min_epochs', 'batch_size', 'weight_decay', 'patience', 'selection_metric',
  'threshold_metric', 'checkpoint_selection', 'calibration_fit', 'he_penalty', 'pretraining', 'residual_gate', 'context',
  'skip_detector_pretrain', 'input_size', 'missing_he',
]);

function configEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && configEqual(a[key], b[key]));
}

export function splitConfigDiff(left = {}, right = {}) {
  const result = { algorithm: [], runtime: [], metadata: [] };
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const before = Object.hasOwn(left, key) ? left[key] : undefined;
    const after = Object.hasOwn(right, key) ? right[key] : undefined;
    if (configEqual(before, after)) continue;
    const normalized = normalizeKey(key);
    const runtime = runtimeKeys.test(key) || pathKey.test(normalized) || pathKey.test(key) || pathValue(before) || pathValue(after);
    const group = runtime ? 'runtime' : metadataKeys.test(normalized) ? 'metadata' : 'algorithm';
    result[group].push({ key, before, after });
  }
  return result;
}

export function treeRows(variants) {
  const children = new Map(variants.map(v => [v.id, []]));
  const roots = [];
  for (const variant of variants) {
    if (children.has(variant.parentId)) children.get(variant.parentId).push(variant);
    else roots.push(variant);
  }
  const rows = [], seen = new Set();
  function visit(variant, trail = [], last = true) {
    if (seen.has(variant.id)) return;
    seen.add(variant.id);
    rows.push({ variant, depth: trail.length, branch: trail.length ?
      trail.slice(1).map(end => end ? '  ' : '│ ').join('') + (last ? '└─' : '├─') : '' });
    const kids = children.get(variant.id);
    kids.forEach((child, i) => visit(child, [...trail, last], i === kids.length - 1));
  }
  roots.forEach(root => visit(root));
  variants.forEach(variant => visit(variant));
  return rows;
}

export function differenceColumns(variants, limit = 4) {
  const byId = new Map(variants.map(v => [v.id, v]));
  const counts = new Map();
  for (const v of variants) {
    const parent = byId.get(v.parentId);
    if (!parent) continue;
    for (const { key } of splitConfigDiff(parent.config, v.config).algorithm) {
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  // Independent roots can also differ, even without a recorded parent.
  const roots = variants.filter(v => !byId.has(v.parentId));
  for (const root of roots.slice(1)) {
    for (const { key } of splitConfigDiff(roots[0].config, root.config).algorithm) {
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return [...counts].sort(([a, ac], [b, bc]) => Number(priorityKeys.has(normalizeKey(b))) - Number(priorityKeys.has(normalizeKey(a))) || bc - ac || a.localeCompare(b))
    .slice(0, limit).map(([key]) => key);
}

export const configLabels = Object.freeze({
  hePenalty: 'HE惩罚权重', checkpointSelection: '选模策略', calibrationFit: '概率校准', calibrationMethod: '校准方法',
  learningRate: '学习率', learning_rate: '学习率', weightDecay: '权重衰减', weight_decay: '权重衰减', warmEpochs: '预热轮数',
  maxEpochs: '训练轮数', epochs: '训练轮数', patience: '早停耐心', batch_size: '批大小', batchSize: '批大小',
  sparseWeight: '稀疏权重', pretraining: '预训练', residual_gate: '残差门控', context: '特征聚合', loss: '损失函数',
  augmentation: '数据增强', selection: '选模策略', threshold: '分类阈值', seed: '随机种子', seeds: '随机种子', folds: '折数',
  newCTReadout: 'CT读出方式', gradient_accumulation: '梯度累积', gradient_clip: '梯度裁剪',
  gpu: 'GPU', device: '计算设备', server: '服务器', host: '服务器', sourceRun: '来源运行',
  cuda: 'CUDA', cuda_visible_devices: '可见 GPU', num_workers: '加载进程数',
  lr: '学习率', detector_lr: '检测器学习率', macro_lr: '宏观学习率', classification_lr: '分类学习率',
  fold_seeds: '各折种子', split_seed: '划分种子', detector_epochs: '预训练轮数', min_epochs: '最少轮数',
  selection_metric: '选模指标', threshold_metric: '阈值指标', skip_detector_pretrain: '跳过预训练',
  label_smoothing: '标签平滑', heatmap_sparsity: '热图稀疏', prior_loss_weight: '先验损失权重',
  input_size: '输入尺寸', missing_he: '缺失HE处理', eval_protocol: '评估协议', train_ratio: '训练比例',
  val_ratio: '验证比例', freeze_mdt_epochs: '冻结轮数',
});
export const configLabel = key => Object.hasOwn(configLabels, key) ? configLabels[key] : key;
export function configValue(value, key = '') {
  if (value === undefined) return '未记录';
  if (typeof value === 'boolean') return value ? '开启' : '关闭';
  if (typeof value === 'number' && value > 0 && value < .001) return value.toExponential();
  if (Array.isArray(value)) {
    if (!value.length) return '空数组';
    const compact = item => Array.isArray(item) ? '数组' : item && typeof item === 'object' ? '对象' : configValue(item);
    if (value.length <= 2) return value.map(compact).join(', ');
    const unit = /(?:^|_)seeds?$/.test(normalizeKey(key)) ? '折' : '项';
    return `${compact(value[0])} 等 ${value.length} ${unit}`;
  }
  return typeof value === 'string' ? value || '空字符串' : JSON.stringify(value);
}

export const configRawValue = value => value === undefined ? '未记录' : JSON.stringify(value);
export const configValueHtml = (value, key) => `<code title="${esc(configRawValue(value))}">${esc(configValue(value, key))}</code>`;
export const completeness = snapshot => !snapshot ? '暂无结果' : snapshot.expectedFolds === 0 ? '总体结果' :
  `${snapshot.folds.length}/${snapshot.expectedFolds} 折`;
const complete = snapshot => snapshot && snapshot.folds.length === snapshot.expectedFolds;

export function headlineMetric(project) {
  if (project.metricProfile?.rules.length) return project.metricProfile.rules[0];
  const key = METRICS.find(key => project.snapshots.some(s => s.summaryMetrics?.[key] || s.folds.some(f => f.metrics[key] != null)));
  if (!key) return { key: 'metric', label: '指标', aggregation: 'overall', unit: 'unitless', decimals: 2 };
  const pooled = project.snapshots.some(s => aggregationOf(s.summaryMetrics?.[key]?.aggregation) === 'pooled');
  const folds = project.snapshots.some(s => s.folds.some(f => f.metrics[key] != null));
  return baselineRule(key, folds ? 'fold_mean' : pooled ? 'pooled' : 'overall');
}

function headlineMeasurement(snapshot, rule) {
  const explicit = (snapshot?.measurements || []).filter(m => m.key === rule.key && m.aggregation === rule.aggregation);
  const unambiguous = explicit.find(m => !m.scope) || (explicit.length === 1 ? explicit[0] : null);
  if (unambiguous) return unambiguous;
  if (rule.aggregation === 'fold_mean') {
    const result = stats(snapshot?.folds || [], rule.key);
    return result && { ...legacyMeasurement(rule.key, result.mean, rule.aggregation), foldAggregation: result.aggregation };
  }
  const entry = snapshot?.summaryMetrics?.[rule.key];
  return entry && aggregationOf(entry.aggregation) === rule.aggregation
    ? legacyMeasurement(rule.key, entry.value, rule.aggregation) : null;
}

export function snapshotMetric(snapshot, rule) {
  const metric = headlineMeasurement(snapshot, rule);
  return comparisonMetricText(rule, metric?.value, false, metric?.unit);
}

const comparableProtocolKeys = ['dataset', 'split', 'evaluation', 'metricDefinition'];
function headlineDelta(variant, reference, bySnapshot, rule) {
  if (!reference || variant.id === reference.id) return null;
  const a = bySnapshot.get(reference.id), b = bySnapshot.get(variant.id);
  if (!complete(a) || !complete(b) || a.expectedFolds !== b.expectedFolds) return null;
  if (!comparableProtocolKeys.every(key => reference.protocol?.[key] && reference.protocol[key] === variant.protocol?.[key])) return null;
  if (rule.aggregation === 'fold_mean' && a.expectedFolds) {
    const byId = new Map(b.folds.map(fold => [fold.id, fold]));
    if (!a.folds.every(fold => byId.has(fold.id) &&
      Number.isFinite(fold.metrics[rule.key]) && Number.isFinite(byId.get(fold.id).metrics[rule.key]) &&
      (fold.aggregations?.[rule.key] || '') === (byId.get(fold.id).aggregations?.[rule.key] || ''))) return null;
  }
  const left = headlineMeasurement(a, rule), right = headlineMeasurement(b, rule);
  if (!left || !right || (left.scope || '') !== (right.scope || '')) return null;
  return measurementDifference(left, right, rule);
}

function changeLabel(variant, parent) {
  const change = variant.changes?.find(ch => ch.after || ch.area);
  const config = parent && splitConfigDiff(parent.config, variant.config).algorithm[0];
  return {
    label: (change?.after || variant.summary || (config && `${configLabel(config.key)} → ${configValue(config.after, config.key)}`) || '变更未记录').trim().replace(/\s+/g, ' '),
    detail: [variant.summary, ...((variant.changes || []).map(ch =>
      [ch.area, [ch.before, ch.after].filter(Boolean).join(' → ')].filter(Boolean).join(' · ')))].filter(Boolean).join('\n'),
  };
}

const deltaPill = (variant, reference, snapshots, rule) => {
  const current = snapshots.get(variant.id);
  if (current && !complete(current)) return `<span class="badge amber">${completeness(current)}</span>`;
  if (variant.id === reference?.id) return '<span class="badge purple">参照</span>';
  if (!reference) return '';
  const delta = headlineDelta(variant, reference, snapshots, rule);
  if (delta === null) return '<span class="badge neutral" title="需要结果完整且比较条件一致">Δ 待核对</span>';
  return `<span class="badge evolution-delta ${deltaTone(rule.key, delta)}" title="相对 ${esc(reference.code)}">${esc(comparisonMetricText(rule, delta, true, rule.unit))}</span>`;
};

const pickButtons = (variant, ui) => `<span class="evolution-picks">${['left', 'right'].map((side, i) =>
  `<button type="button" class="evolution-pick ${side}" data-action="evolution-pick" data-side="${side}" data-id="${esc(variant.id)}"
    aria-pressed="${ui[side] === variant.id}" aria-label="设 ${esc(variant.name)} 为 ${i ? 'B 实验' : 'A 对照'}" title="设为 ${i ? 'B 实验' : 'A 对照'}">${i ? 'B' : 'A'}</button>`).join('')}</span>`;

function renderTree(project, ui, context) {
  const { snapshots, byId, rule, referenceFor } = context;
  const columns = differenceColumns(project.variants);
  return `<p class="horizontal-scroll-hint evolution-scroll-hint">左右滑动查看完整树表</p><div class="evolution-table-scroll" tabindex="0" role="region" aria-label="演化树表"><table class="evolution-table">
    <thead><tr><th scope="col">方案谱系</th>${columns.map(key => `<th scope="col" title="${esc(key)}"><code>${esc(configLabel(key))}</code></th>`).join('')}<th scope="col">核心改动</th><th scope="col">${esc(rule.label)} · Δ</th><th scope="col">完成度</th></tr></thead>
    <tbody>${treeRows(project.variants).map(({ variant: v, branch }) => {
      const parent = byId.get(v.parentId), changed = new Set(parent ? splitConfigDiff(parent.config, v.config).algorithm.map(r => r.key) : []);
      const change = changeLabel(v, parent), snap = snapshots.get(v.id);
      return `<tr><th scope="row"><div class="evolution-tree-name"><span class="evolution-branch" aria-hidden="true">${esc(branch.length > 10 ? '…' + branch.slice(-9) : branch)}</span>${pickButtons(v, ui)}
        <button class="evolution-title" data-action="${ui.page === 'compare' ? 'evolution-pick' : 'detail'}" data-side="right" data-id="${esc(v.id)}"><small class="mono">${esc(v.code)}</small><strong>${esc(v.name)}</strong></button>
        ${ui.page === 'compare' ? `<button class="evolution-record" data-action="detail" data-id="${esc(v.id)}" aria-label="查看 ${esc(v.name)} 的详情" title="方案详情">↗</button>` : ''}</div></th>
        ${columns.map(key => {
          const differs = changed.has(key);
          const value = Object.hasOwn(v.config || {}, key) ? v.config[key] : undefined;
          return `<td class="${differs ? 'evolution-param-changed' : ''}">${ui.onlyChanges && !differs ? '—' : configValueHtml(value, key)}</td>`;
        }).join('')}
        <td><span class="evolution-change" title="${esc(change.detail || change.label)}">${esc(change.label)}</span></td>
        <td class="evolution-table-metric"><strong class="mono">${esc(snapshotMetric(snap, rule))}</strong>${deltaPill(v, referenceFor(v), snapshots, rule)}</td>
        <td>${completeness(snap)}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}

function graphEdge(from, to, cardWidth, cardHeight, vertical) {
  if (vertical) {
    const x1 = from.x + cardWidth / 2, x2 = to.x + cardWidth / 2;
    const y1 = from.y + cardHeight, y2 = to.y, join = y2 - 30, tip = y2 - 5;
    const curve = (y1 + join) / 2;
    return { x: x2, y: (join + tip) / 2, d:
      `M ${x1} ${y1} C ${x1} ${curve}, ${x2} ${curve}, ${x2} ${join} V ${tip} M ${x2 - 4} ${tip - 5} L ${x2} ${tip} L ${x2 + 4} ${tip - 5}` };
  }
  const x1 = from.x + cardWidth, x2 = to.x, y1 = from.y + cardHeight / 2, y2 = to.y + cardHeight / 2;
  const bend = (x2 - x1) * .39;
  return { x: (x1 + x2) / 2 + 5, y: y2, d:
    `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x1 + bend / 2} ${y2}, ${x1 + bend} ${y2} H ${x2 - 6} M ${x2 - 11} ${y2 - 4} L ${x2 - 6} ${y2} L ${x2 - 11} ${y2 + 4}` };
}

function renderGraph(project, ui, context) {
  const { byId, snapshots, rule, referenceFor } = context;
  const orientation = ['vertical', 'horizontal'].includes(ui.graphOrientation) ? ui.graphOrientation :
    ui.page === 'compare' ? 'vertical' : 'horizontal';
  const vertical = orientation === 'vertical';
  const cardWidth = 240, cardHeight = 136;
  const { positions, width, height } = layoutGraph(project.variants, {
    orientation, cardWidth, cardHeight, columnGap: vertical ? 258 : 378, rowGap: vertical ? 200 : 164,
  });
  const orientationControl = `<div class="evolution-tabs graph-orientation" role="group" aria-label="路线图方向">${[
    ['vertical', '竖向'], ['horizontal', '横向'],
  ].map(([value, label]) => `<button data-action="graph-orientation" data-orientation="${value}" aria-pressed="${orientation === value}">${label}</button>`).join('')}</div>`;
  const edges = project.variants.flatMap(v => {
    const parent = byId.get(v.parentId);
    if (!parent) return [];
    const from = positions.get(parent.id), to = positions.get(v.id);
    const axis = vertical ? 'y' : 'x';
    if (to[axis] <= from[axis]) return [];
    const delta = headlineDelta(v, parent, snapshots, rule);
    const pending = delta === null;
    const tone = pending ? 'pending' : deltaTone(rule.key, delta);
    const active = ui.left === parent.id && ui.right === v.id ? ' selected-edge' : '';
    return [{ v, parent, change: changeLabel(v, parent), tone: tone + active, ...graphEdge(from, to, cardWidth, cardHeight, vertical) }];
  });
  return `<div class="graph-shell"><div class="graph-toolbar">${orientationControl}<span class="graph-zoom"><button data-graph-control="out" aria-label="缩小">−</button><output data-zoom-level>100%</output><button data-graph-control="in" aria-label="放大">+</button><button class="graph-fit" data-graph-control="fit">适应画布</button>${ui.page === 'map' ? '<button class="graph-fit" data-graph-control="reset">100%</button>' : ''}<button class="graph-fit" data-graph-control="center">定位</button></span></div>
    <div class="graph-viewport" data-orientation="${orientation}" data-project="${esc(project.id)}" data-view="${ui.page === 'map' ? 'full' : ui.page === 'compare' ? 'compare' : 'overview'}" data-baseline="${esc(ui.page === 'compare' ? ui.left : project.baselineId)}" title="拖动空白处平移 · 滚轮缩放">
    <div class="graph-canvas" style="width:${width}px;height:${height}px">
    <svg class="graph-edges" width="${width}" height="${height}" aria-hidden="true">${edges.map(edge =>
      `<path class="evolution-wire ${edge.tone}" d="${edge.d}"/><path class="evolution-wire-hit" d="${edge.d}" data-action="evolution-edge" data-id="${esc(edge.v.id)}"/>`).join('')}</svg>
    ${edges.map(({ v, parent, change, tone, x, y }) => `<button class="evolution-edge ${tone}" style="left:${x}px;top:${y}px" data-action="evolution-edge" data-id="${esc(v.id)}"
      aria-label="比较 ${esc(parent.code)} 与 ${esc(v.code)}：${esc(change.label)}" title="${esc(change.detail || change.label)}">${esc(change.label)}</button>`).join('')}
    ${project.variants.map(v => {
      const {x, y} = positions.get(v.id), snap = snapshots.get(v.id), baseline = v.id === project.baselineId;
      return `<article class="graph-node ${baseline ? 'baseline' : ''} ${snap && !complete(snap) ? 'partial' : ''} ${ui.left === v.id ? 'pick-left' : ''} ${ui.right === v.id ? 'pick-right' : ''}"
        style="left:${x}px;top:${y}px" data-node-id="${esc(v.id)}">
        <div class="node-top"><span class="node-code" title="${esc(v.code)}">${esc(v.code)}</span>${pickButtons(v, ui)}<button class="evolution-record" data-action="${ui.page === 'compare' ? 'edit-variant' : 'detail'}" data-id="${esc(v.id)}"
          title="${ui.page === 'compare' ? '编辑方案' : '方案详情'}" aria-label="${ui.page === 'compare' ? '编辑' : '查看'} ${esc(v.name)}">↗</button></div>
        <button class="evolution-node-title" title="${esc(v.name)}" data-action="${ui.page === 'compare' ? 'evolution-pick' : 'edit-variant'}" data-side="right" data-id="${esc(v.id)}"><strong>${esc(v.name)}</strong></button>
        <div class="evolution-node-result"><span>${esc(rule.label)} <strong class="mono">${esc(snapshotMetric(snap, rule))}</strong></span>${deltaPill(v, referenceFor(v), snapshots, rule)}</div>
        <small class="evolution-node-status">${baseline ? '当前基准 · ' : ''}${completeness(snap)}</small>
      </article>`;
    }).join('')}</div></div></div>`;
}

export function renderEvolution(project, ui) {
  const list = ui.view === 'list';
  const byId = new Map(project.variants.map(v => [v.id, v]));
  const snapshots = new Map(project.variants.map(v => [v.id, latestSnapshot(project, v.id)]));
  const context = { byId, snapshots, rule: headlineMetric(project),
    referenceFor: v => byId.get(ui.deltaReference === 'parent' ? v.parentId : project.baselineId) };
  return `<div class="evolution-view">
    <div class="evolution-toolbar"><div class="evolution-tabs" role="group" aria-label="演化视图">
      <button data-action="view" data-view="route" aria-pressed="${!list}">演化路线图</button><button data-action="view" data-view="list" aria-pressed="${list}">演化树表</button>
    </div><label>Delta 参照 <select id="evolution-reference"><option value="baseline">当前基准</option><option value="parent"${ui.deltaReference === 'parent' ? ' selected' : ''}>直接父版本</option></select></label>
    ${list ? `<label><input id="evolution-changes" type="checkbox"${ui.onlyChanges ? ' checked' : ''}> 仅看差异参数</label>` : ''}</div>
    ${project.variants.length ? (list ? renderTree(project, ui, context) : renderGraph(project, ui, context)) : '<p class="pad muted">暂无实验方案</p>'}</div>`;
}


// Prefer the observed fold means for a trend, with aggregate metrics available when only totals were recorded.
export function evolutionTrend(project, comparison, metricKey) {
  const { left, right, a, b } = comparison;
  const variants = new Map(project.variants.map(v => [v.id, v]));
  const path = [], seen = new Set();
  for (let v = right; v && !seen.has(v.id); v = variants.get(v.parentId)) {
    path.push(v);
    seen.add(v.id);
  }
  path.reverse();
  const snapshots = path.map(v => v.id === right.id ? b : v.id === left.id ? a : latestSnapshot(project, v.id));
  const options = new Map();
  for (const snap of [...snapshots].reverse()) {
    if (!snap) continue;
    for (const rule of foldChartRules(project, { b: snap })) {
      if (options.get(rule.key)?.aggregation !== 'fold_mean') options.set(rule.key, rule);
    }
    for (const entry of snap.measurements || []) {
      if (!options.has(entry.key)) {
        const profile = project.metricProfile?.rules.find(rule => rule.key === entry.key && rule.aggregation === entry.aggregation);
        options.set(entry.key, profile || { ...baselineRule(entry.key, entry.aggregation), unit: entry.unit });
      }
    }
    for (const [key, entry] of Object.entries(snap.summaryMetrics || {})) {
      const aggregation = aggregationOf(entry.aggregation);
      if (!options.has(key) && aggregation !== 'unknown') options.set(key, baselineRule(key, aggregation));
    }
  }
  const rules = [...options.values()];
  const rule = options.get(metricKey) || rules[0];
  if (!rule) return { rules, points: [], reference: null };

  function measure(snap) {
    const folds = snap?.folds.filter(fold => Number.isFinite(fold.metrics[rule.key])) || [];
    if (rule.aggregation === 'fold_mean' && folds.length) {
      const aggregations = new Set(folds.map(fold => fold.aggregations?.[rule.key] || ''));
      if (aggregations.size > 1) return null;
      const { mean, sd, n } = stats(folds, rule.key);
      const unit = legacyMeasurement(rule.key, mean, rule.aggregation).unit;
      return { value: numericMeasurement(mean, unit, rule.unit), sd: n > 1 ? numericMeasurement(sd, unit, rule.unit, true) : null,
        scope: '', foldAggregation: [...aggregations][0] };
    }
    const entry = headlineMeasurement(snap, rule);
    return entry && { value: numericMeasurement(entry.value, entry.unit, rule.unit), scope: entry.scope || '', foldAggregation: '' };
  }
  const measurements = snapshots.map(measure);
  const anchor = measurements.findLast(entry => Number.isFinite(entry?.value));
  const matches = entry => Number.isFinite(entry?.value) && entry.scope === anchor?.scope &&
    (!entry.foldAggregation || !anchor.foldAggregation || entry.foldAggregation === anchor.foldAggregation);
  const sameCore = (x, y) => comparableProtocolKeys.every(key => x.protocol?.[key] && x.protocol[key] === y.protocol?.[key]);
  const points = path.map((v, i) => {
    const entry = measurements[i];
    const valid = matches(entry);
    return { code: v.code, name: v.name, change: changeLabel(v, variants.get(v.parentId)).label,
      completion: completeness(snapshots[i]), value: valid ? entry.value : null, sd: valid ? entry.sd : null,
      control: v.id === left.id, experiment: v.id === right.id,
      breakBefore: i > 0 && (!sameCore(path[i - 1], v) ||
        Boolean(measurements[i - 1]?.foldAggregation && entry?.foldAggregation && measurements[i - 1].foldAggregation !== entry.foldAggregation)),
    };
  });
  const selected = measure(a);
  const reference = !seen.has(left.id) && sameCore(left, right) && matches(selected) ? { value: selected.value, code: left.code } : null;
  return { rules, rule, points, reference };
}
