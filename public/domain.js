import {aggregationOf,baselineRule,formatMeasurement,legacyMeasurement,metricAggregations,measurementDifference} from './metric-profile.js';

export const METRICS = ['auc', 'ap', 'brier', 'acc', 'f1', 'recall', 'specificity', 'precision'];
export const METRIC_NAMES = { auc: 'AUC', acc: 'Accuracy', f1: 'F1 score', recall: 'Sensitivity', specificity: 'Specificity', precision: 'Precision', ap: 'AUPRC (AP)', brier: 'Brier' };

export function stats(folds, metric) {
  const values = folds.map(f => f.metrics[metric]).filter(v => typeof v === 'number' && Number.isFinite(v));
  if (!values.length) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return { mean, sd: Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length), n: values.length,
    aggregation: folds.find(f => f.metrics?.[metric] != null)?.aggregations?.[metric] || '' };
}

export function comparison(project, leftId, rightId, leftSnapshotId, rightSnapshotId) {
  const left = project.variants.find(v => v.id === leftId);
  const right = project.variants.find(v => v.id === rightId);
  if (!left || !right) throw new Error('请选择两个有效方案。');
  const choose = (vId, snapshotId) => snapshotId
    ? project.snapshots.find(s => s.id === snapshotId && s.variantId === vId)
    : latestSnapshot(project, vId);
  const a = choose(leftId, leftSnapshotId);
  const b = choose(rightId, rightSnapshotId);
  if (leftSnapshotId && !a || rightSnapshotId && !b) throw new Error('选择的结果快照不存在。');
  const common = a && b ? a.folds.filter(f => b.folds.some(g => g.id === f.id)).map(f => f.id) : [];
  const summaryCompare = METRICS.map(metric => {
    const left = a?.summaryMetrics?.[metric], right = b?.summaryMetrics?.[metric];
    const compatible = left && right && left.aggregation && left.aggregation === right.aggregation;
    return { metric, left: left ? { mean: left.value, sd: null, n: 1, aggregation: left.aggregation } : null,
      right: right ? { mean: right.value, sd: null, n: 1, aggregation: right.aggregation } : null,
      foldIds: [], delta: null };
  });
  const checks = ['dataset', 'split', 'preprocessing', 'evaluation', 'selection', 'metricDefinition'].map(key => ({
    key, left: left.protocol[key], right: right.protocol[key],
    status: !left.protocol[key] || !right.protocol[key] ? 'unknown' : left.protocol[key] === right.protocol[key] ? 'same' : 'different',
  }));
  const aligned = checks.find(c => c.key === 'split').status === 'same' && checks.find(c => c.key === 'dataset').status === 'same';
  const metricComparable = checks.find(c => c.key === 'metricDefinition').status === 'same' && checks.find(c => c.key === 'evaluation').status === 'same';
  for (const item of summaryCompare) {
    if (aligned && metricComparable && item.left?.aggregation && item.left.aggregation === item.right?.aggregation) item.delta = item.right.mean - item.left.mean;
  }
  const summary = METRICS.map(metric => {
    const shared = common.filter(fid => a.folds.find(f => f.id === fid)?.metrics[metric] != null && b.folds.find(f => f.id === fid)?.metrics[metric] != null);
    const ls = stats((a?.folds || []).filter(f => shared.includes(f.id)), metric);
    const rs = stats((b?.folds || []).filter(f => shared.includes(f.id)), metric);
    const sameAggregation = Boolean(ls && rs) && (!ls.aggregation && !rs.aggregation || ls.aggregation && ls.aggregation === rs.aggregation);
    return { metric, left: ls, right: rs, foldIds: shared, delta: aligned && metricComparable && sameAggregation && ls && rs ? rs.mean - ls.mean : null };
  });
  const metrics = summary.map(item => {
    if (!['auc', 'ap', 'brier'].includes(item.metric)) return item;
    const overall = summaryCompare.find(entry => entry.metric === item.metric);
    return overall.right ? overall : item;
  });
  return { left, right, a, b, common, checks, aligned, metricComparable, summary: metrics, foldSummary:summary, overallSummary:summaryCompare };
}

export function comparisonMetricRows(project,c) {
  if (!project.metricProfile?.rules) return c.summary.map(m=>({...m,rule:baselineRule(m.metric)}));
  return project.metricProfile.rules.flatMap(rule=>{
    const metric=rule.key;
    const measurements=snapshot=>(snapshot?.measurements || []).filter(row=>row.key===metric && row.aggregation===rule.aggregation);
    const a=measurements(c.a), b=measurements(c.b);
    const scopes=new Set([...a,...b].map(row=>row.scope));
    if (scopes.size) return [...scopes].map(scope=>{
      const l=a.find(row=>row.scope===scope),r=b.find(row=>row.scope===scope);
      const stat=row=>row?{mean:row.value,unit:row.unit}:null;
      const delta=c.aligned && c.metricComparable?measurementDifference(l,r,rule):null;
      return {metric,rule,scope,left:stat(l),right:stat(r),delta,deltaUnit:rule.unit,foldIds:[]};
    });
    const candidates=rule.aggregation==='fold_mean'?c.foldSummary:c.overallSummary;
    const m=candidates.find(row=>row.metric===metric);
    if (!m) return {metric,left:null,right:null,delta:null,foldIds:[],rule};
    const matches=stat=>stat && (rule.aggregation==='fold_mean' || aggregationOf(stat.aggregation)===rule.aggregation);
    const left=matches(m.left)?m.left:null, right=matches(m.right)?m.right:null;
    return {...m,left,right,delta:left && right?m.delta:null,rule};
  });
}
export const comparisonMetricText = (rule,value,delta=false,unit=legacyMeasurement(rule.key,value,rule.aggregation).unit) =>
  formatMeasurement(value,unit,rule,delta) || '—';

export const latestSnapshot = (p, vId) => {
  let selected;
  for (const snapshot of p.snapshots.filter(s => s.variantId === vId)) {
    // A later audit may contain only a subset of an already completed run.
    // Keep its full result as the default; explicit snapshot selection still exposes both.
    if (selected?.runId && selected.runId === snapshot.runId && selected.folds.length > snapshot.folds.length) continue;
    selected = snapshot;
  }
  return selected;
};
export const percentage = value => value == null ? '—' : `${(value * 100).toFixed(2)}`;
export const difference = value => value == null ? '—' : `${value >= 0 ? '+' : ''}${(value * 100).toFixed(2)}`;
export const fmtTime = value => {
  if (!value) return '时间未知';
  const d = new Date(value);
  return Number.isNaN(+d) ? '时间格式未知' : new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d);
};

export function markdownReport(project, c, notes = []) {
  const escape = value => String(value ?? '未知').replaceAll('|', '\\|').replaceAll('\n', ' ');
  const range = s => !s?'无':s.expectedFolds===0?'总体结果':`${s.folds.length}/${s.expectedFolds} 折`;
  const configKeys = [...new Set([...Object.keys(c.left.config), ...Object.keys(c.right.config)])]
    .filter(key => JSON.stringify(c.left.config[key]) !== JSON.stringify(c.right.config[key]));
  const runIds = new Set([c.a?.runId, c.b?.runId, ...(c.a?.folds || []).map(f => f.sourceRunId), ...(c.b?.folds || []).map(f => f.sourceRunId)].filter(Boolean));
  const judgments = notes.filter(n => n.projectId === project.id && (n.variantId === c.left.id || n.variantId === c.right.id));
  const byId = new Map(judgments.map(note => [note.id, note]));
  const revisions = new Map();
  for (const note of judgments) {
    const original = note.revisesId && byId.get(note.revisesId);
    if (!original || original.variantId !== note.variantId || original === note) continue;
    if (!revisions.has(original.id)) revisions.set(original.id, []);
    revisions.get(original.id).push(note);
  }
  return [
    `# ${project.name} · 方案对比`, '',
    project.demo ? '> 演示数据：全部指标、代码和路径均为虚构，不代表真实科研结果。' : '> 基于已导入记录；未重新连接服务器核验。',
    '', `- 方案：${c.left.name} → ${c.right.name}`,
    `- 结果快照：${c.a?.id || '无'} → ${c.b?.id || '无'}`,
    `- 结果范围：${range(c.a)} → ${range(c.b)}`,
    `- 当前共同折：${c.common.join('、') || '无'}`,
    `- 数据与划分可对齐：${c.aligned ? '记录标识一致' : '否，或信息未知'}`,
    `- 评估与指标定义一致：${c.metricComparable ? '是（根据导入记录）' : '否，或未知；不计算提升差值'}`,
    '- 以下按各项指标的记录口径展示，仅为观察，不自动归因。', '',
    '| 指标 | 左方案 | 右方案 | 差值 | 纳入折 |', '|---|---:|---:|---:|---|',
    ...comparisonMetricRows(project,c).map(m => `| ${escape([m.rule.label,project.metricProfile?metricAggregations[m.rule.aggregation]:'',m.scope].filter(Boolean).join(' · '))} | ${escape(comparisonMetricText(m.rule,m.left?.mean,false,m.left?.unit))} | ${escape(comparisonMetricText(m.rule,m.right?.mean,false,m.right?.unit))} | ${escape(comparisonMetricText(m.rule,m.delta,true,m.deltaUnit))} | ${m.foldIds.join('、') || '无'} |`),
    '', '## 比较条件', '',
    ...c.checks.map(k => `- ${k.key}：${escape(k.left) || '未知'} → ${escape(k.right) || '未知'}（${k.status}）`),
    '', '## 所选方案的配置差异', '',
    ...configKeys.map(key => `- ${key}：${JSON.stringify(c.left.config[key]) ?? '未记录'} → ${JSON.stringify(c.right.config[key]) ?? '未记录'}`),
    ...(configKeys.length ? [] : ['- 已导入配置中未发现差异；不代表实际实现完全一致。']),
    '', '## 右方案的变更记录', '',
    c.right.parentId === c.left.id ? '- 该记录相对本次所选左方案。' : '- 注意：此记录相对右方案的父方案，不能代表本次两个方案的全部差异。',
    ...c.right.changes.map(ch => `- ${ch.area}：${ch.before || '未知'} → ${ch.after || '未知'}；依据：${ch.evidence || '待核实'}`),
    '', '## 结果来源', '',
    `- 左：${c.a?.sourcePath || '未记录'}；核验：${c.a?.verificationNote || '未核验'}`,
    `- 右：${c.b?.sourcePath || '未记录'}；核验：${c.b?.verificationNote || '未核验'}`,
    '', '## 来源运行', '',
    ...project.runs.filter(r => runIds.has(r.id)).flatMap(r => [
      `- 运行编号：${r.name}（${r.id}）`,
      `  - 目录：${r.path || '未知'}`,
      `  - 运行记录：${r.recordPath || '未知'}`,
      `  - 代码版本：${r.codeVersion || '未知'}`,
    ]),
    '', '## 每折来源', '',
    ...[c.a, c.b].filter(Boolean).flatMap(s => s.folds.map(f =>
      `- 快照 ${s.id} · 第 ${f.id} 折：运行 ${f.sourceRunId || s.runId || '未知'}；${f.sourcePath || '路径未记录'}`)),
    '', '## 研究者判断', '',
    ...judgments.map(note => {
      const replacements = revisions.get(note.id);
      const original = note.revisesId && byId.get(note.revisesId);
      const label = replacements ? '【修订前判断（已修订）】' : '【当前判断】';
      const replaced = replacements ? `（被 ${replacements.map(n => n.createdAt).join('、')} 的判断替代）` : '';
      const replaces = original?.variantId === note.variantId && original !== note ? `（修订自 ${original.createdAt} 的判断）` : '';
      return `- ${label} ${note.createdAt}${replaces}${replaced} · ${note.body.replaceAll('\n', '\n  ')}（依据快照：${note.snapshotIds.join('、') || '未绑定'}）`;
    }),
    '', '## 限制', '', '- 未记录或未核对的信息保持未知。多变量变化不能解释为单一模块的贡献。',
    '- 方差、显著性和医学有效性没有经过本工具推断。', '',
  ].join('\n');
}

