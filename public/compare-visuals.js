import { comparisonMetricText } from './domain.js';
import { baselineRule, deltaTone, legacyMeasurement, measurementDifference, metricDirection, metricAggregations, numericMeasurement } from './metric-profile.js';

export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
  char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

export const chartModes = { delta: '逐折差值', panorama: '多指标全景', trend: '演化趋势' };
const unitOf = key => legacyMeasurement(key, 0, 'fold_mean').unit;
const titleFor = (rule, value, delta = false) => comparisonMetricText(rule, value, delta);
const short = (value, length) => value.length > length ? value.slice(0, length - 1) + '…' : value;

export function foldChartRules(project, { a, b }) {
  const keys = [...new Set([a, b].flatMap(snapshot =>
    (snapshot?.folds || []).flatMap(fold => Object.keys(fold.metrics))))];
  return keys.map(key => {
    const rules = project.metricProfile?.rules.filter(rule => rule.key === key) || [];
    const foldRule = rules.find(rule => rule.aggregation === 'fold_mean');
    const rule = foldRule || rules[0], fallback = baselineRule(key, 'fold_mean');
    const sample = { value: 0, unit: unitOf(key) };
    const format = rule && measurementDifference(sample, sample, rule) !== null ? rule : fallback;
    return { ...fallback, unit: format.unit, decimals: format.decimals, label: foldRule?.label || fallback.label };
  });
}

export function foldChartData({ a, b, aligned, metricComparable, checks = [] }, metric) {
  const byId = snapshot => new Map((snapshot?.folds || []).map(fold => [String(fold.id), fold]));
  const left = byId(a), right = byId(b);
  const ids = new Set([...left.keys(), ...right.keys()]);
  const expected = Math.max(a?.expectedFolds || 0, b?.expectedFolds || 0);
  if (ids.size && expected && [...ids].every(id => /^[1-9]\d*$/.test(id) && Number(id) <= expected)) {
    for (let i = 1; i <= expected; i++) ids.add(String(i));
  }
  return [...ids].sort((x, y) => x.localeCompare(y, 'zh-CN', { numeric: true })).map(id => {
    const l = left.get(id), r = right.get(id);
    const av = l?.metrics[metric], bv = r?.metrics[metric];
    const hasBoth = Number.isFinite(av) && Number.isFinite(bv);
    const sameAggregation = (l?.aggregations?.[metric] || '') === (r?.aggregations?.[metric] || '');
    const difference = hasBoth && sameAggregation && aligned && metricComparable ? bv - av : null;
    const delta = Number.isFinite(difference) ? difference : null;
    const tone = aligned && metricComparable ? deltaTone(metric, delta) : 'neutral';
    return { id, a: av, b: bv, delta, tone, reason: !hasBoth ? '待配对' : delta === null ? '口径待核对' : '' };
  });
}

const text = (x, y, label, anchor = 'middle', className = '') =>
  `<text x="${x}" y="${y}" text-anchor="${anchor}" class="${className}">${escapeHtml(label)}</text>`;
const line = (x1, y1, x2, y2, className) =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${className}"/>`;
const rect = (x, y, width, height, className) =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="3" class="${className}"/>`;
const dot = (x, y, radius, className) =>
  `<circle cx="${x}" cy="${y}" r="${radius}" class="${className}"/>`;
const foldName = row => `第 ${row.id} 折`;

function detail(row, rule) {
  const delta = row.reason || ('差值 ' + titleFor(rule, row.delta, true));
  return `${foldName(row)} · A 对照 ${titleFor(rule, row.a)} → B 实验 ${titleFor(rule, row.b)} · ${delta}`;
}

function focusMark(label, shape, target, tone = 'neutral') {
  const escaped = escapeHtml(label);
  return `<g class="fold-mark ${tone}" tabindex="0" role="img" aria-label="${escaped}" data-fold-detail="${escaped}"><title>${escaped}</title>${target}${shape}</g>`;
}

function deltaPlot(rows, rule) {
  const step = Math.max(132, 660 / rows.length), left = 112, right = left + rows.length * step;
  const maxAbs = Math.max(0, ...rows.map(row => Math.abs(row.delta ?? 0)));
  const scale = maxAbs > 0 ? maxAbs : .001;
  const mid = 101, y = value => mid - value / scale * 66;
  const axis = [-scale, 0, scale].map(value => line(left, y(value), right, y(value), value ? 'fold-gridline' : 'fold-axis') +
    text(left - 5, y(value) + 4, value ? short(percentPointText(rule, value), 15) : '0', 'end')).join('');
  const cells = rows.map((row, i) => {
    const x = left + (i + .5) * step, end = y(row.delta ?? 0);
    const bar = row.delta === null ? text(x, 92, row.reason) :
      rect(x - 16, Math.min(mid, end), 32, Math.max(2, Math.abs(end - mid)), 'fold-bar') +
      text(x, row.delta >= 0 ? end - 8 : end + 15, short(percentPointText(rule, row.delta), 16), 'middle', 'fold-value');
    const values = `${titleFor(rule, row.a)}→${titleFor(rule, row.b)}`;
    return focusMark(detail(row, rule), bar + text(x, 199, short(foldName(row), 12)) + text(x, 218, short(values, 19), 'middle', 'fold-pair'),
      rect(x - step / 2 + 2, 10, step - 4, 215, 'fold-hit'), row.tone);
  }).join('');
  return { width: right + 12, height: 232, shapes: axis + cells };
}


const percentPointText = (rule, value) => titleFor(rule, value, true).replace(' 个百分点', ' 百分点');
const legend = '<span class="fold-key-a">● A 对照</span> · <span class="fold-key-b">● B 实验</span>';

function chartSvg(plot, label, widthClass = 'fold-compact') {
  return `<p class="horizontal-scroll-hint">左右滑动查看完整图表</p><div class="fold-svg-scroll" role="region" aria-label="${label}滚动区域" tabindex="0"><svg class="fold-svg ${widthClass}" role="group" aria-label="${label}"
    width="${plot.width}" height="${plot.height}" viewBox="0 0 ${plot.width} ${plot.height}" style="--plot-width:${plot.width}px">${plot.shapes}</svg></div>`;
}

function comparisonCaution(c) {
  if (!c.aligned || !c.metricComparable) {
    return '<p class="fold-caution">数据划分或评估口径未对齐，结果仅供核对，不标记为改善或退步。</p>';
  }
  return c.checks?.some(check => check.status !== 'same')
    ? '<p class="fold-caution">注：预处理或模型选择条件存在差异或未记录，请结合比较条件解读变化。</p>' : '';
}

export function renderFoldChart(c, rule) {
  if (!rule) return '<p class="fold-empty">当前快照只有总体指标或尚无结果。导入逐折指标后可查看配对图表。</p>';
  const rows = foldChartData(c, rule.key);
  const paired = rows.filter(row => row.delta !== null).length;
  const direction = metricDirection(rule.key);
  const better = rows.filter(row => row.tone === 'better').length;
  const status = direction !== 'neutral' && paired ? `${better}/${paired} 折变好` : `${paired} 折可计算差值`;
  const directionLabel = { higher: '越高越好', lower: '越低越好', neutral: '方向未定义' }[direction];
  return `<div class="fold-caption"><b>${escapeHtml(rule.label)} · 逐折</b><span>${directionLabel}</span><span class="badge ${better ? 'green' : 'neutral'}">${status}</span></div>
    ${comparisonCaution(c)}
    ${rows.length ? chartSvg(deltaPlot(rows, rule), chartModes.delta, rows.length <= 5 ? 'fold-compact' : '') :
      '<p class="fold-empty">当前指标没有逐折数据。</p>'}
    <output class="fold-inspect">悬停或聚焦图形查看折详情</output>`;
}

const panoramaLabels = {
  auc: 'AUC', ap: 'AUPRC', acc: '准确率', f1: 'F1', recall: '敏感度', specificity: '特异度',
  precision: '精确率', bacc: '平衡准确率', weighted_f1: '加权 F1', dice: 'Dice', iou: 'IoU',
};

function panoramaRows(c, source) {
  const entered = new Map();
  const identity = entry => JSON.stringify([entry.key, entry.aggregation, entry.scope || '']);
  const control = new Map((c.a?.measurements || []).map(entry => [identity(entry), entry]));
  const recordedPairs = (c.b?.measurements || []).flatMap(right => {
    const left = control.get(identity(right));
    if (!left) return [];
    const rule = { ...baselineRule(right.key, right.aggregation), unit: right.unit };
    return [{ metric: right.key, rule, scope: right.scope, left: { mean: left.value, unit: left.unit },
      right: { mean: right.value, unit: right.unit }, delta: measurementDifference(left, right, rule), deltaUnit: rule.unit }];
  });
  for (const row of [...source, ...recordedPairs]) {
    const { metric, rule, left, right, scope } = row;
    const aUnit = left?.unit ?? unitOf(metric), bUnit = right?.unit ?? unitOf(metric);
    const a = numericMeasurement(left?.mean, aUnit, rule.unit);
    const b = numericMeasurement(right?.mean, bUnit, rule.unit);
    if (a === null || b === null) continue;
    const delta = c.aligned && c.metricComparable && Number.isFinite(row.delta) ? row.delta : null;
    const ar = numericMeasurement(left.mean, aUnit, 'ratio'), br = numericMeasurement(right.mean, bUnit, 'ratio');
    const ratio = delta !== null && metricDirection(metric) === 'higher' && ar !== null && br !== null;
    const name = (Object.hasOwn(panoramaLabels, metric) ? panoramaLabels[metric] : rule.label) + (scope ? ' · ' + scope : '');
    const prior = entered.get(metric);
    if (prior && (prior.ratio || prior.delta !== null && !ratio || delta === null)) continue;
    const av = comparisonMetricText(rule, left.mean, false, aUnit), bv = comparisonMetricText(rule, right.mean, false, bUnit);
    const diff = delta === null ? '差值待核对' : 'Δ ' + comparisonMetricText(rule, delta, true, row.deltaUnit ?? aUnit);
    const aggregation = right.aggregation || left.aggregation || rule.aggregation;
    entered.set(metric, { name, a, b, av, bv, ar, br, ratio, diff, delta, tone: deltaTone(metric, delta),
      detail: `${name} · A 对照 ${av} → B 实验 ${bv} · ${diff}${aggregation ? ' · ' + (metricAggregations[aggregation] || aggregation) : ''}` });
  }
  return [...entered.values()];
}

const polygon = (points, cls) => `<polygon points="${points.map(point => point.join(',')).join(' ')}" class="${cls}"/>`;
const polyline = (points, cls) => `<polyline points="${points.map(point => point.join(',')).join(' ')}" class="${cls}"/>`;

function radarPlot(rows) {
  const values = rows.flatMap(row => [row.ar, row.br]);
  const low = Math.max(0, Math.floor(Math.min(...values) * 10) / 10 - .1);
  const high = Math.max(low + .1, Math.min(1, Math.ceil(Math.max(...values) * 10) / 10));
  const cx = 282, cy = 138;
  const point = (i, r) => {
    const angle = i * Math.PI * 2 / rows.length - Math.PI / 2;
    return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r];
  };
  const pos = (i, value) => point(i, (value - low) / (high - low) * 93);
  const rings = [1, 2, 3, 4].map(i => {
    const f = i / 4;
    return polygon(rows.map((_, n) => point(n, f * 93)), 'panorama-ring') +
      text(cx + 5, cy - f * 93 - 2, `${Math.round((low + f * (high - low)) * 100)}%`, 'start', 'panorama-tick');
  }).join('');
  const axes = rows.map((row, i) => {
    const end = point(i, 93), label = point(i, 115);
    return line(cx, cy, ...end, 'fold-gridline') + text(label[0], label[1] + 4, short(row.name, 14));
  }).join('');
  const shapes = ['ar', 'br'].map((key, i) => polygon(rows.map((row, n) => pos(n, row[key])), i ? 'radar-b' : 'radar-a')).join('');
  const marks = rows.map((row, i) => {
    const a = pos(i, row.ar), b = pos(i, row.br);
    return focusMark(row.detail, dot(...a, 4.5, 'fold-a') + dot(...b, 3, 'fold-b'),
      dot(...a, 9, 'fold-hit') + dot(...b, 9, 'fold-hit'));
  }).join('');
  return { width: 564, height: 278, shapes: axes + rings + shapes + marks + text(cx + 5, cy + 11, `${Math.round(low * 100)}%`, 'start', 'panorama-tick') };
}

function groupedBars(rows) {
  const step = 53, width = 640;
  const shapes = rows.map((row, i) => {
    const y = i * step, start = 160, barEnd = 350;
    const factor = Math.max(Math.abs(row.a), Math.abs(row.b), Number.MIN_VALUE);
    const av = row.a / factor, bv = row.b / factor;
    const min = Math.min(0, av, bv), max = Math.max(0, av, bv);
    const pos = v => start + (max === min ? 0 : (v - min) / (max - min)) * (barEnd - start);
    const zero = pos(0);
    const bars = [[av, row.av, 'fold-a'], [bv, row.bv, 'fold-b']].map(([v, label, cls], n) =>
      rect(Math.min(zero, pos(v)), y + 10 + n * 20, Math.max(2, Math.abs(pos(v) - zero)), 9, cls) +
      text(barEnd + 10, y + 19 + n * 20, short(label, 21), 'start')).join('');
    const diff = rect(510, y + 15, 122, 22, 'chart-delta-pill') + text(571, y + 30, short(row.diff, 14), 'middle', 'fold-value');
    return focusMark(row.detail, text(12, y + 27, short(row.name, 12), 'start') +
      line(zero, y + 5, zero, y + 45, 'fold-gridline') + bars + diff + line(10, y + step, width - 10, y + step, 'fold-gridline'),
      rect(4, y + 1, width - 8, step - 2, 'fold-hit'), row.tone);
  }).join('');
  return { width, height: rows.length * step + 4, shapes };
}

export function renderPanorama(c, rows) {
  const available = panoramaRows(c, rows);
  const radar = available.filter(row => row.ratio).slice(0, 7);
  const useRadar = radar.length >= 3;
  const shown = useRadar ? radar : available;
  return `<div class="fold-caption"><b>${shown.length} 项指标</b><span>${legend}</span></div>
    ${comparisonCaution(c)}
    ${shown.length ? chartSvg(useRadar ? radarPlot(shown) : groupedBars(shown), chartModes.panorama, useRadar ? 'radar-compact' : 'fold-compact') :
      '<p class="fold-empty">两份快照暂无可同时展示的指标。</p>'}
    ${!useRadar && shown.length ? '<p class="fold-caution">每项指标使用独立刻度。请在同一行比较条形长度。</p>' : ''}
    <output class="fold-inspect">悬停或聚焦图形查看指标详情</output>`;
}

export function renderTrend({ rule, points, reference }) {
  const values = points.filter(p => Number.isFinite(p.value));
  if (!rule || !values.length) return '<p class="fold-empty">演化路径暂无这个指标的记录。</p>';
  const ref = Number.isFinite(reference?.value) ? reference.value : null;
  const factor = Math.max(1, Math.abs(ref ?? 0), ...values.map(p => Math.max(Math.abs(p.value), Number.isFinite(p.sd) ? Math.abs(p.sd) : 0)));
  const lower = p => p.value / factor - (Number.isFinite(p.sd) ? p.sd / factor : 0);
  const upper = p => p.value / factor + (Number.isFinite(p.sd) ? p.sd / factor : 0);
  const min = Math.min(...values.map(lower), ref === null ? Infinity : ref / factor);
  const max = Math.max(...values.map(upper), ref === null ? -Infinity : ref / factor);
  const pad = Math.max((max - min) * .10, Math.max(Math.abs(min), Math.abs(max), 1e-4) * .0001);
  const lo = min - pad, hi = max + pad;
  const left = 118, step = Math.max(120, 510 / points.length), right = left + points.length * step;
  const top = 26, bottom = 182, x = i => left + (i + .5) * step;
  const y = normalized => bottom - (normalized - lo) / (hi - lo) * (bottom - top);
  const format = (v, delta = false) => comparisonMetricText(rule, v, delta, rule.unit);
  const ticks = [0, .25, .5, .75, 1].map(f => {
    const value = lo + f * (hi - lo), display = value * factor;
    const percent = numericMeasurement(.5, 'ratio', rule.unit) === 50;
    const unit = percent ? '%' : '';
    const decimals = Math.min(10, Math.max(rule.decimals, Math.ceil(-Math.log10((hi - lo) / 4 * factor))));
    const label = !Number.isFinite(display) ? '—' : (Math.abs(display) >= 1e6 ? display.toExponential(2) : display.toFixed(decimals)) + unit;
    return line(left, y(value), right, y(value), 'fold-gridline') + text(left - 7, y(value) + 4, label, 'end');
  }).join('');
  const series = [], bands = [];
  for (const [i, p] of points.entries()) {
    if (p.breakBefore || !i || !Number.isFinite(points[i - 1].value)) series.push([]);
    if (p.breakBefore || !i || !Number.isFinite(points[i - 1].value) || !Number.isFinite(points[i - 1].sd)) bands.push([]);
    if (!Number.isFinite(p.value)) continue;
    series.at(-1).push([x(i), y(p.value / factor)]);
    if (Number.isFinite(p.sd)) bands.at(-1).push({ x: x(i), top: y(upper(p)), bottom: y(lower(p)) });
  }
  const lines = series.filter(group => group.length > 1).map(group => polyline(group, 'trend-line')).join('');
  const area = bands.filter(group => group.length).map(group => {
    if (group.length === 1) {
      const [item] = group;
      return rect(item.x - 11, item.top, 22, Math.max(1, item.bottom - item.top), 'trend-band');
    }
    return polygon([...group.map(p => [p.x, p.top]), ...group.toReversed().map(p => [p.x, p.bottom])], 'trend-band');
  }).join('');
  const referenceLine = ref === null ? '' : line(left, y(ref / factor), right, y(ref / factor), 'trend-reference') +
    text(right - 4, y(ref / factor) - 7, 'A 对照参考线 · ' + short(reference.code, 15), 'end', 'trend-reference-label');
  const marks = points.map((p, i) => {
    const xx = x(i), valid = Number.isFinite(p.value), yy = valid ? y(p.value / factor) : bottom;
    const side = p.control ? 'A 对照' : p.experiment ? 'B 实验' : '';
    const spread = Number.isFinite(p.sd) ? ' ± ' + format(p.sd) : '';
    const result = valid ? format(p.value) + spread : '指标缺测或口径待核对';
    const detail = [p.code, p.name, p.change, rule.label + ' ' + result, p.completion, side].filter(Boolean).join(' · ');
    const shape = valid ? dot(xx, yy, 5, p.control ? 'fold-a' : 'fold-b') : dot(xx, yy, 4, 'trend-missing');
    return focusMark(detail, shape + (side ? text(xx, yy - 11, side, 'middle', 'trend-side') : '') +
      text(xx, 206, short(p.code, 16)) + text(xx, 226, short(p.change, 8), 'middle', 'fold-pair'),
      rect(xx - step / 2 + 3, 10, step - 6, 228, 'fold-hit'));
  }).join('');
  const notices = [];
  if (values.length < points.length) notices.push('缺测或指标口径不同处保留断点');
  if (points.some(p => p.breakBefore)) notices.push('核心比较条件不一致处断开连线');
  if (values.length === 1) notices.push('目前只有一个可绘制结果');
  return `<div class="fold-caption"><b>${escapeHtml(rule.label)} · ${metricAggregations[rule.aggregation] || '演化路径'}</b><span>${legend}${values.some(p => Number.isFinite(p.sd)) ? ' · 均值 ± SD' : ''}</span></div>
    ${chartSvg({ width: right + 14, height: 241, shapes: ticks + area + referenceLine + lines + marks }, chartModes.trend, points.length <= 5 ? 'fold-compact' : '')}
    ${notices.length ? `<p class="fold-caution">${notices.join(' · ')}</p>` : ''}
    <output class="fold-inspect">悬停或聚焦节点查看版本详情</output>`;
}

export function attachFoldChart(root) {
  const output = root.querySelector('.fold-inspect');
  if (!output) return;
  const initial = output.innerHTML;
  for (const mark of root.querySelectorAll('[data-fold-detail]')) {
    const show = () => { output.textContent = mark.dataset.foldDetail; };
    const restore = () => { output.innerHTML = initial; };
    mark.addEventListener('pointerenter', show);
    mark.addEventListener('pointerleave', () => { if (document.activeElement !== mark) restore(); });
    mark.addEventListener('focus', show);
    mark.addEventListener('blur', restore);
    mark.addEventListener('click', show);
  }
}

