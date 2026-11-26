import { randomUUID } from './record-id.js';
import { CHECK_GROUPS, CHECK_STATES, REPRODUCTION_TEMPLATES, TOLERANCES, metricUnit, normalizedName, reproductionPapers, sourceLink } from './reproduction-domain.js';
import { metricDirection, metricKeyValid } from './metric-profile.js';

function text(value, max, label, required = false) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (value != null && typeof value !== 'string' || result.length > max || required && !result) {
    throw new Error(`${label}需要${required ? ' 1–' : '不超过 '}${max} 个字符。`);
  }
  return result;
}
function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('论文复现请求格式无效。');
  return value;
}
const list = (value, max) => {
  if (!Array.isArray(value) || value.length > max) throw new Error(`同步条目最多支持 ${max} 项。`);
  return value.map(object);
};

function projectFor(state, id) {
  const project = state.projects.find(p => p.id === id);
  if (!project) throw new Error('项目不存在。');
  return project;
}
const stable = value => text(value, 200, '稳定键');
const names = (item, field) => [item[field], ...(item.pastTitles || [])].map(normalizedName);
const keys = item => [item.key, ...(item.syncKeys || [])];
function byIdentity(items, input, field, qualifies = () => true) {
  const eligible = items.filter(qualifies);
  const key = stable(input.key);
  const label = normalizedName(input[field]);
  return eligible.find(item => key && keys(item).includes(key)) ||
    eligible.find(item => label && names(item, field).includes(label));
}
function audit(state, project, paper, type, at, details = {}) {
  state.revision = (state.revision || 0) + 1;
  (state.events ||= []).push({ id: randomUUID(), type, projectId: project.id, reproductionId: paper.id, at, ...details });
}
function paperFields(input, existing, at) {
  const data = { ...existing, ...input };
  const title = text(data.title, 200, '论文标题', true);
  const rawUrl = text(data.sourceUrl, 2000, '来源地址');
  const url = sourceLink(rawUrl);
  if (rawUrl && !url) throw new Error('来源地址仅支持 HTTP 或 HTTPS。');
  const year = data.year === '' || data.year == null ? '' : Number(data.year);
  if (year !== '' && (!Number.isInteger(year) || year < 1000 || year > 2100)) throw new Error('论文年份无效。');
  const tolerance = data.tolerance ?? 1;
  if (!TOLERANCES.includes(tolerance)) throw new Error('请选择有效的达标容差。');
  const key = existing?.key || stable(input.key) || normalizedName(title);
  const pastTitles = existing?.pastTitles || [];
  return { ...existing, id: existing?.id || randomUUID(), key, title, year, venue: text(data.venue, 140, '发表出处'),
    sourceLabel: text(data.sourceLabel, 140, '来源名称'), sourceUrl: url, tolerance,
    targets: existing?.targets || [], checks: existing?.checks || [], syncedAt: existing?.syncedAt || '',
    createdAt: existing?.createdAt || at, updatedAt: at,
    ...(existing && existing.title !== title ? { pastTitles: [...new Set([...pastTitles, existing.title])] } : {}) };
}
function targetFields(project, input, existing, manual = false) {
  const data = { ...existing, ...input };
  const name = text(data.name, 200, '目标实验名称', true);
  if (!metricKeyValid(data.metric)) throw new Error('指标编号无效。');
  const unit = data.unit ?? metricUnit(project, data.metric);
  if (!['percent', 'number'].includes(unit)) throw new Error('指标单位无效。');
  if (!Number.isFinite(data.paperValue) || unit === 'percent' && (data.paperValue < 0 || data.paperValue > 1)) {
    throw new Error('请填写有效的论文报告值。比例指标存盘使用 0 至 1。');
  }
  const measuredValue = data.measuredValue == null || data.measuredValue === '' ? null : data.measuredValue;
  if (measuredValue !== null && (!Number.isFinite(measuredValue) || unit === 'percent' && (measuredValue < 0 || measuredValue > 1))) {
    throw new Error('请填写有效的实测值。比例指标存盘使用 0 至 1。');
  }
  const measuredSource = text(data.measuredSource, 80, '实测来源');
  const measuredChanged = measuredValue !== (existing?.measuredValue ?? null) || measuredSource !== (existing?.measuredSource ?? '');
  const measuredLocked = existing?.measuredManualLocked === true || manual && measuredChanged;
  const variantId = text(data.variantId, 160, '方案编号');
  if (variantId && !project.variants.some(v => v.id === variantId)) throw new Error('绑定方案不存在。');
  const direction = metricDirection(data.metric);
  if (data.higherIsBetter != null && typeof data.higherIsBetter !== 'boolean') throw new Error('指标方向无效。');
  return { ...existing, id: existing?.id || randomUUID(), key: existing?.key || stable(input.key) || normalizedName(name + ' ' + data.metric),
    name, metric: data.metric, paperValue: data.paperValue, unit, higherIsBetter: data.higherIsBetter ?? (direction === 'neutral' ? null : direction === 'higher'),
    variantId, measuredValue, measuredSource, ...(measuredLocked ? { measuredManualLocked: true } : {}), note: text(data.note, 2000, '目标备注') };
}
function checkFields(paper, input, existing, source, at) {
  const data = { ...existing, ...input };
  const targetId = text(data.targetId, 160, '目标编号');
  if (targetId && !paper.targets.some(target => target.id === targetId)) throw new Error('目标实验不存在。');
  if (!CHECK_GROUPS.includes(data.group)) throw new Error('核对分组无效。');
  const status = data.status ?? 'pending';
  if (!Object.hasOwn(CHECK_STATES, status)) throw new Error('核对状态无效。');
  const name = text(data.name, 200, '核对项名称', true);
  return { ...existing, id: existing?.id || randomUUID(), key: existing?.key || stable(input.key) || normalizedName(name),
    targetId, group: data.group, name, paperValue: text(data.paperValue, 3000, '原文设定'),
    ownValue: text(data.ownValue, 3000, '实现值'), configKey: text(data.configKey, 200, '关联配置键'),
    status, note: text(data.note, 4000, '核对备注'), source: existing?.source || source,
    manualLocked: source === 'manual' || existing?.manualLocked === true, updatedAt: at };
}
function rememberKey(item, input) {
  const key = stable(input.key);
  if (key && item.key !== key && !keys(item).includes(key)) item.syncKeys = [...(item.syncKeys || []), key];
  return item;
}
function templateChecks(paper, template, at) {
  if (!Object.hasOwn(REPRODUCTION_TEMPLATES, template)) throw new Error('课题模板不存在。');
  const used = new Set(paper.checks.map(check => normalizedName(check.name)));
  const additions = [];
  for (const check of REPRODUCTION_TEMPLATES[template].checks) {
    const name = normalizedName(check.name);
    if (used.has(name)) continue;
    additions.push(checkFields(paper, check, null, 'template', at));
    used.add(name);
  }
  return additions;
}
const commitPaper = (project, paper) => {
  const papers = reproductionPapers(project);
  project.reproductions = papers.some(p => p.id === paper.id) ? papers.map(p => p.id === paper.id ? paper : p) : [...papers, paper];
};

export function applyReproductionOperation(state, operation, input, at = new Date().toISOString()) {
  object(input);
  const project = projectFor(state, input.projectId);
  const existing = reproductionPapers(project).find(p => p.id === input.reproductionId);
  if (!existing && (input.reproductionId || operation !== 'save')) throw new Error('论文不存在。');
  let paper, deleted = false, added, itemId;
  if (operation === 'save') {
    paper = paperFields(input, existing, at);
    if (reproductionPapers(project).some(other => other.id !== paper.id &&
        (keys(other).includes(paper.key) || normalizedName(other.title) === normalizedName(paper.title)))) {
      throw new Error('已有同名论文，请编辑现有记录。');
    }
    if (!existing && input.template) paper.checks = templateChecks(paper, input.template, at);
  } else if (operation === 'delete') {
    paper = existing;
    project.reproductions = reproductionPapers(project).filter(p => p.id !== paper.id);
    (state.deletedReproductions ||= []).push({ projectId: project.id, reproduction: paper, deletedAt: at });
    deleted = true;
  } else {
    paper = { ...existing, updatedAt: at };
    if (operation === 'apply-template') {
      const additions = templateChecks(paper, input.template, at);
      added = additions.length;
      if (!added) return { reproductionId: paper.id, added };
      paper.checks = [...paper.checks, ...additions];
    } else if (operation === 'target' || operation === 'check') {
      const collection = operation === 'target' ? 'targets' : 'checks';
      const old = paper[collection].find(item => item.id === input.id);
      if (input.id && !old || input.delete === true && !old) throw new Error('条目不存在。');
      if (input.delete === true) {
        paper[collection] = paper[collection].filter(item => item.id !== old.id);
        if (operation === 'target') paper.checks = paper.checks.filter(check => check.targetId !== old.id);
      } else {
        const item = operation === 'target' ? targetFields(project, input, old, true) : checkFields(paper, input, old, 'manual', at);
        itemId = item.id;
        paper[collection] = old ? paper[collection].map(entry => entry.id === old.id ? item : entry) : [...paper[collection], item];
      }
    } else throw new Error('论文复现操作无效。');
  }
  if (!deleted) commitPaper(project, paper);
  audit(state, project, paper, 'reproduction-' + operation, at);
  return { reproductionId: paper.id, ...(added !== undefined ? { added } : {}), ...(itemId ? { itemId } : {}) };
}

export function validateReproductionSync(input) {
  object(input);
  text(input.projectId, 160, '项目编号', true);
  if (!stable(input.key) && !text(input.title, 200, '论文标题')) throw new Error('请提供稳定键或论文标题。');
  return input;
}

export function applyReproductionSync(state, event, at = new Date().toISOString()) {
  text(event.id, 200, '同步编号', true);
  const input = validateReproductionSync(event.input);
  const project = projectFor(state, input.projectId);
  const prior = state.events?.find(entry => entry.syncEventId === event.id);
  if (prior) return { projectId: project.id, reproductionId: prior.reproductionId, duplicate: true, ...(prior.skipped ? { skipped: prior.skipped } : {}) };

  const removed = byIdentity((state.deletedReproductions || []).filter(entry => entry.projectId === project.id).map(entry => entry.reproduction), input, 'title');
  const existing = byIdentity(reproductionPapers(project), input, 'title');
  if (removed && !existing) {
    audit(state, project, removed, 'reproduction-sync', at, { syncEventId: event.id, skipped: 'deleted' });
    return { projectId: project.id, reproductionId: removed.id, skipped: 'deleted' };
  }
  // Work on independent arrays so invalid nested data cannot partially change a paper.
  const paper = rememberKey(paperFields({ ...input, tolerance: existing?.tolerance ?? input.tolerance }, existing, at), input);
  paper.targets = [...paper.targets];
  paper.checks = [...paper.checks];
  for (const patch of list(input.targets ?? [], 250)) {
    const old = byIdentity(paper.targets, patch, 'name', item => !patch.metric || item.metric === patch.metric || Boolean(patch.key && keys(item).includes(patch.key)));
    const fields = { ...patch };
    if (old?.variantId && patch.allowRebind !== true) fields.variantId = old.variantId;
    if (old?.measuredManualLocked === true) {
      fields.measuredValue = old.measuredValue;
      fields.measuredSource = old.measuredSource;
    }
    const item = rememberKey(targetFields(project, fields, old), patch);
    if (old) paper.targets[paper.targets.indexOf(old)] = item;
    else paper.targets.push(item);
  }
  for (const patch of list(input.checks ?? [], 500)) {
    const scoped = patch.targetKey ? paper.targets.find(t => keys(t).includes(patch.targetKey)) : null;
    if (patch.targetKey && !scoped) throw new Error('同步核对项引用了不存在的目标稳定键。');
    const targetId = scoped?.id ?? patch.targetId ?? '';
    const old = byIdentity(paper.checks, patch, 'name', item => item.targetId === targetId);
    let item;
    if (old?.manualLocked) {
      const paperValue = old.paperValue || text(patch.paperValue, 3000, '原文设定');
      item = { ...old, paperValue, updatedAt: paperValue === old.paperValue ? old.updatedAt : at };
    } else {
      item = checkFields(paper, { ...patch, targetId }, old, 'ai', at);
    }
    item = rememberKey(item, patch);
    if (old) paper.checks[paper.checks.indexOf(old)] = item;
    else paper.checks.push(item);
  }
  paper.syncedAt = at;
  commitPaper(project, paper);
  audit(state, project, paper, 'reproduction-sync', at, { syncEventId: event.id });
  return { projectId: project.id, reproductionId: paper.id, syncedAt: at };
}
