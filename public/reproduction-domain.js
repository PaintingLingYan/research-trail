import { METRICS, latestSnapshot, stats } from './domain.js';
import { aggregationOf, legacyMeasurement, metricDirection, metricLabels, numericMeasurement } from './metric-profile.js';

export const CHECK_GROUPS = ['数据与划分', '训练与随机性', '模型与代码', '评估与环境'];
export const CHECK_STATES = { pending: '待核查', unknown: '原文未写明', bad: '有差异', good: '已对齐' };
export const TARGET_STATES = { all: '全部', good: '已对齐', bad: '有差距', work: '复现中', pending: '未开始' };
export const TOLERANCES = [.5, 1, 2];
const checks = items => items.map(([group, name, configKey, note]) => ({ group: CHECK_GROUPS[group], name, configKey, note }));
export const REPRODUCTION_TEMPLATES = {
  medical: { label: '医学影像/多模态', checks: checks([
    [0, '患者级数据划分', 'protocol.split', '核对患者分组、中心及各折样本重叠。'],
    [0, '输入采样与缺失模态', 'missing_he', '确认缺失模态处理和输入采样规则。'],
    [1, '各折种子', 'fold_seeds', '核对每折的训练和数据划分种子。'],
    [1, '分支学习率', 'learning_rate', '核对主干和各分支的学习率。'],
    [2, '预训练权重来源', 'checkpoint_path', '核对权重版本及训练数据是否跨折。'],
    [3, '逐折与汇总口径', 'protocol.metricDefinition', '区分逐折均值与合并折外预测。'],
  ]) },
  general: { label: '通用深度学习', checks: checks([
    [0, '训练与验证划分', 'protocol.split', '记录样本划分和去重规则。'],
    [0, '增强与归一化', 'augmentation', '分别核对训练和评估变换。'],
    [1, '随机种子', 'seed', '核对数据加载器及训练进程种子。'],
    [1, '优化器与调度', 'optimizer', '确认参数组、调度及热身设置。'],
    [2, '初始化与代码版本', 'checkpoint_path', '保留代码提交号和权重标识。'],
    [3, '评估与依赖版本', 'protocol.evaluation', '核对依赖版本、测试集和评估参数。'],
  ]) },
  llm: { label: 'LLM 微调与评测', checks: checks([
    [0, '语料去重与切分', 'protocol.split', '核对训练、验证与测试语料是否重复。'],
    [1, '训练步数与随机性', 'max_steps', '确认有效批大小、更新步数及种子。'],
    [2, '基础模型与分词器', 'base_model', '记录模型、分词器及其版本。'],
    [2, '提示词与对话模板', 'chat_template', '核对角色前缀和特殊标记。'],
    [3, '解码与评测设置', 'protocol.evaluation', '核对停止条件、解码参数与评分脚本。'],
    [3, '评测样本污染', 'protocol.dataset', '检查模型或训练语料是否见过评测样本。'],
  ]) },
  blank: { label: '空白自定义', checks: [] },
};
export const normalizedName = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
export const reproductionPapers = project => project.reproductions || [];
export function sourceLink(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return '';
  try { return new URL(value.trim()).href; } catch { return ''; }
}

export function metricChoices(project) {
  const choices = new Map(Object.entries(metricLabels));
  for (const rule of project.metricProfile?.rules || []) choices.set(rule.key, rule.label);
  return choices;
}
export function metricUnit(project, key) {
  if (!key) return 'percent';
  const rule = project.metricProfile?.rules.find(rule => rule.key === key);
  if (rule) return ['percent','ratio'].includes(rule.unit) ? 'percent' : 'number';
  return metricDirection(key) === 'higher' || METRICS.includes(key) && key !== 'brier' ? 'percent' : 'number';
}
export function formatTargetValue(value, unit) {
  if (!Number.isFinite(value)) return '—';
  return unit === 'percent' ? (value * 100).toFixed(2) + '%' : String(Number(value.toPrecision(7)));
}
export function formatTargetDelta(delta, unit) {
  if (!Number.isFinite(delta)) return '—';
  if (unit === 'percent') {
    const displayed = (delta * 100).toFixed(2);
    return (Number(displayed) === 0 ? '0.00' : (delta > 0 ? '+' : '') + displayed) + ' 百分点';
  }
  const displayed = formatTargetValue(delta, unit);
  return Number(displayed) === 0 ? '0' : (delta > 0 ? '+' : '') + displayed;
}

const targetPrefix = /^(?:((?:(?:supplementary|supplemental)\s+)?table|附表|表)\s*([sS]?\d+[a-z]?)(?![\dA-Za-z])|(fig(?:ure)?\.?|图)\s*([sS]?\d+[a-z]?)(?![\dA-Za-z])|(补充材料|supplement(?:ary material)?)\s*([a-z]?\d+|[a-z])(?![\dA-Za-z]))/i;
const leadingDivider = /^[\s·:：\-–—]+/;

export function targetGroup(name) {
  const match = targetPrefix.exec(String(name ?? '').trim());
  if (!match) return '其他实验';
  const [, table, tableNo, figure, figureNo, , supplementNo] = match;
  if (table) {
    const number = tableNo.toUpperCase();
    const supplemental = /^s|^附表/i.test(table) || number.startsWith('S');
    return 'Table ' + (supplemental && !number.startsWith('S') ? 'S' : '') + number;
  }
  return figure ? 'Fig. ' + figureNo.toUpperCase() : '补充材料 ' + supplementNo.toUpperCase();
}

const metricAliases = {
  dice: ['DSC', 'Dice', 'Dice Score', 'Dice 系数'], dsc: ['DSC', 'Dice', 'Dice Score', 'Dice 系数'],
  auc: ['AUC', 'AUROC'], ap: ['AP', 'AUPRC', 'AUPRC (AP)'], acc: ['ACC', 'Accuracy', '准确率'],
  iou: ['IoU', 'Jaccard'], hd95: ['HD95', '95HD'],
};

export function targetMetricLabel(metric, choices) {
  if (metric === 'dice' || metric === 'dsc') return 'DSC';
  return choices?.get(metric) || String(metric || '').toUpperCase();
}

export function stripGroupPrefix(name, metric = '', label = '') {
  const original = String(name ?? '').trim();
  const prefix = targetPrefix.exec(original);
  const body = prefix ? original.slice(prefix[0].length).replace(leadingDivider, '').trim() : original;
  const aliases = new Set([metric, label, ...(Object.hasOwn(metricAliases, metric) ? metricAliases[metric] : [])].map(normalizedName));
  const suffix = /(?:\s+[–—-]\s+|\s*[·:：]\s*)([^·:：]+)$/.exec(body);
  return suffix && aliases.has(normalizedName(suffix[1])) ? body.slice(0, suffix.index).trim() || original : body || original;
}

export function groupTargets(targets, evaluated) {
  const groups = new Map();
  for (const target of targets) {
    const name = targetGroup(target.name);
    if (!groups.has(name)) groups.set(name, { name, targets: [], counts: { good: 0, bad: 0, work: 0, pending: 0 } });
    const entry = groups.get(name);
    entry.targets.push(target);
    const status = evaluated.get(target.id)?.status;
    entry.counts[Object.hasOwn(entry.counts, status) ? status : 'pending']++;
  }
  const rank = name => /^Table \d/.test(name) ? 0 : /^Table S\d/.test(name) ? 1 : name.startsWith('Fig. ') ? 2 : name === '其他实验' ? 4 : 3;
  return [...groups.values()].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
}

export function shortCheckNote(note) {
  return String(note ?? '').trim().replace(/(?:[\s。；;.]*论文与补充材料未写明[\s。；;.]*)+$/, '').trim();
}

function targetMeasurement(project, snapshot, target) {
  if (!snapshot) return null;
  const { metric, unit } = target;
  const rules = (project.metricProfile?.rules || []).filter(rule => rule.key === metric);
  const explicit = (snapshot.measurements || []).filter(row => row.key === metric);
  const summary = snapshot.summaryMetrics?.[metric];
  const observed = (snapshot.folds || []).filter(fold => Number.isFinite(fold.metrics?.[metric]));
  const convert = row => row && numericMeasurement(row.value, row.unit,
    unit === 'percent' ? 'ratio' : (rules.find(rule => rule.aggregation === row.aggregation)?.unit ?? row.unit));
  function choose(aggregation) {
    const scoped = explicit.filter(row => row.aggregation === aggregation);
    if (scoped.length) return convert(scoped.find(row => !row.scope) || (scoped.length === 1 ? scoped[0] : null));
    if (aggregation === 'fold_mean') {
      if (new Set(observed.map(f => f.aggregations?.[metric] || '')).size > 1) return null;
      const mean = stats(observed, metric)?.mean;
      return convert(legacyMeasurement(metric, mean, aggregation));
    }
    return summary && aggregationOf(summary.aggregation) === aggregation
      ? convert(legacyMeasurement(metric, summary.value, aggregation)) : null;
  }
  const order = rules.length ? rules.map(rule => rule.aggregation) : ['pooled', 'overall', 'fold_mean', 'unknown'];
  for (const aggregation of order) {
    const value = choose(aggregation);
    if (Number.isFinite(value)) return aggregation === 'fold_mean'
      ? { value, aggregation, observedFolds: observed.length, expectedFolds: snapshot.expectedFolds }
      : { value, aggregation };
  }
  return null;
}

export function targetOutcome(project, paper, target) {
  const variant = project.variants.find(v => v.id === target.variantId);
  const snapshot = variant && latestSnapshot(project, variant.id);
  const fromVariant = targetMeasurement(project, snapshot, target);
  const metricPartial = Boolean(fromVariant?.expectedFolds > 0 && Number.isInteger(fromVariant.observedFolds) && fromVariant.observedFolds < fromVariant.expectedFolds);
  const snapshotPartial = Boolean(snapshot && snapshot.expectedFolds > 0 && snapshot.folds.length < snapshot.expectedFolds);
  const partial = metricPartial || snapshotPartial;
  const running = Boolean(variant && project.runs.some(run => run.variantId === variant.id && run.state === 'running'));
  const measurement = fromVariant || (Number.isFinite(target.measuredValue)
    ? { value: target.measuredValue, aggregation: 'recorded' } : null);
  if (measurement) {
    const delta = measurement.value - target.paperValue;
    if (Number.isFinite(delta)) {
      const tol = (paper.tolerance ?? 1) / (target.unit === 'percent' ? 100 : 1);
      const direction = target.higherIsBetter ?? (metricDirection(target.metric) === 'neutral' ? null : metricDirection(target.metric) === 'higher');
      const favorable = direction !== null && (direction ? delta > 0 : delta < 0);
      const source = fromVariant ? { sourceKind: 'variant', partial } :
        { sourceKind: 'recorded', measuredSource: target.measuredSource || '已核验记录' };
      const aligned = Math.abs(delta) <= tol + Number.EPSILON * Math.max(1, tol);
      const status = fromVariant && (partial || running) ? 'work' : aligned ? 'good' : 'bad';
      return { variant, snapshot, measurement, delta, favorable, ...source, status };
    }
  }
  return { variant, snapshot, status: running ? 'work' : 'pending' };
}

function actualConfig(variant, key) {
  if (!variant || !key) return undefined;
  const protocol = key.startsWith('protocol.');
  const name = protocol ? key.slice(9) : key;
  const source = protocol ? variant.protocol : variant.config;
  return source && Object.hasOwn(source, name) ? source[name] : undefined;
}
const compactText = value => typeof value === 'string' ? value : JSON.stringify(value);
function equalConfig(actual, expected) {
  if (typeof actual === 'number') return String(expected).trim() !== '' && Number(expected) === actual;
  if (typeof actual === 'boolean') return [String(actual), actual ? '开启' : '关闭'].includes(normalizedName(expected));
  if (Array.isArray(actual)) {
    const plain = String(expected).trim().replace(/^\[|\]$/g, '');
    return actual.every(item => !item || typeof item !== 'object') &&
      actual.map(item => String(item).trim()).join(',') === plain.split(/[,，]/).map(item => item.trim()).join(',');
  }
  return normalizedName(compactText(actual)) === normalizedName(expected);
}
export function checkOutcome(check, variant) {
  const configured = actualConfig(variant, check.configKey);
  const available = configured !== undefined && configured !== null && configured !== '';
  const hasPaper = check.paperValue && !['未写明', '未知', '未记录'].includes(check.paperValue.trim());
  const manual = check.manualLocked;
  const manualOverride = manual && Boolean(check.ownValue);
  const fromVariant = available && !manualOverride;
  const ownValue = fromVariant ? configured : check.ownValue;
  const status = !manual && available ? hasPaper ? (equalConfig(configured, check.paperValue) ? 'good' : 'bad') : 'unknown' : check.status;
  return { status, ownValue, fromVariant };
}
