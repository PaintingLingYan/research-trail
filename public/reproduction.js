import { icon } from './icons.js';
import { escapeHtml as esc } from './compare-visuals.js';
import { configValue, configRawValue, completeness } from './evolution.js';
import { fmtTime } from './domain.js';
import { metricAggregations } from './metric-profile.js';
import { CHECK_GROUPS, CHECK_STATES, TARGET_STATES, TOLERANCES, REPRODUCTION_TEMPLATES, reproductionPapers, metricChoices,
  metricUnit, formatTargetValue, formatTargetDelta, checkOutcome, targetOutcome, sourceLink, groupTargets, stripGroupPrefix, targetMetricLabel, shortCheckNote } from './reproduction-domain.js';

const option = (value, label, selected) => `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(label)}</option>`;
const button = (action, label, attrs = '', cls = 'text-button') =>
  `<button type="button" class="${cls}" data-action="repro-${action}" ${attrs}>${label}</button>`;
const chips = (entries, active, action) => entries.map(([value, label]) => button(action, esc(label),
  `data-value="${esc(value)}" aria-pressed="${value === active}"`, 'rp-chip')).join('');
const badge = (status, label) => `<span class="rp-badge rp-${status}">${esc(label)}</span>`;
const cell = (label, value, cls = '') => `<td role="cell" data-label="${label}" class="${cls}">${value}</td>`;
const headers = titles => `<thead role="rowgroup"><tr role="row">${titles.map(title => `<th role="columnheader" scope="col">${title}</th>`).join('')}</tr></thead>`;
const attrsFor = (kind, item) => `data-kind="${kind}" data-id="${esc(item.id)}"`;
const actions = (kind, item) => button('edit', '编辑', attrsFor(kind, item)) + button('delete', '删除', attrsFor(kind, item), 'text-button rp-delete');
export const activeReproduction = (project, view) => reproductionPapers(project).find(p => p.id === view.paperId) || reproductionPapers(project)[0];

export function renderTemplatePreview(key) {
  if (!Object.hasOwn(REPRODUCTION_TEMPLATES, key)) return '';
  const items = REPRODUCTION_TEMPLATES[key].checks;
  return items.length ? `<ul class="rp-template-list">${items.map(item =>
    `<li title="${esc(item.note)}">${esc(item.name)} <small>${esc(item.group)}</small></li>`).join('')}</ul>` :
    '<p class="muted">可自行添加核对项。</p>';
}
const templateControl = (initial = 'medical') => `<label>课题起点模板<select name="template" data-repro-template>
  ${Object.entries(REPRODUCTION_TEMPLATES).map(([key, t]) => option(key, t.label, initial)).join('')}</select></label>
  <div class="rp-form-wide" data-repro-preview>${renderTemplatePreview(initial)}</div>`;
const input = (name, label, value = '', attrs = '') =>
  `<label>${label}<input name="${name}" value="${esc(value ?? '')}" ${attrs}></label>`;
const textarea = (name, label, value = '', max = 2000) =>
  `<label class="rp-form-wide">${label}<textarea name="${name}" rows="2" maxlength="${max}">${esc(value)}</textarea></label>`;
const variantOptions = (project, selected = '') => option('', '暂未绑定', selected) +
  project.variants.map(v => option(v.id, [v.code, v.name].filter(Boolean).join(' · '), selected)).join('');
const notes = text => text ? `<small class="rp-note">${esc(text)}</small>` : '';
const targetDisplayValue = (value, unit) => value == null ? '' : unit === 'percent' ? Number((value * 100).toPrecision(15)) : value;

export function targetFormValues(fields, previous) {
  const number = value => Number(value) / (fields.unit === 'percent' ? 100 : 1);
  const measured = String(fields.measuredValue ?? '').trim();
  const sameValue = previous && previous.unit === fields.unit && measured === String(targetDisplayValue(previous.measuredValue, previous.unit));
  const measuredValue = measured ? number(measured) : null;
  return { ...fields, paperValue: number(fields.paperValue), measuredValue: sameValue && measured ? previous.measuredValue : measuredValue,
    measuredSource: String(fields.measuredSource ?? '').trim(),
    higherIsBetter: fields.higherIsBetter ? fields.higherIsBetter === 'true' : null };
}

export function renderReproductionForm(project, paper, editor, target) {
  const { kind, id } = editor;
  const item = kind === 'target' ? paper?.targets.find(t => t.id === id) :
    kind === 'check' ? paper?.checks.find(c => c.id === id) : id ? paper : null;
  if (id && !item) return '';
  let label, fields;
  if (kind === 'paper') {
    label = item ? '编辑论文' : '添加复现论文';
    const hasMeta = Boolean(item?.year || item?.venue || item?.sourceLabel || item?.sourceUrl);
    const more = `<details class="rp-more-fields rp-form-wide"${hasMeta ? ' open' : ''}><summary>更多可选信息（年份、出处、来源链接）</summary><div class="rp-fields">${
      input('year', '年份', item?.year, 'type="number" min="1000" max="2100" placeholder="如 2024"') +
      input('venue', '发表出处', item?.venue, 'maxlength="140" placeholder="如 MICCAI / Nature Med"') +
      input('sourceLabel', '来源名称', item?.sourceLabel, 'maxlength="140" placeholder="如 官方开源仓库"') +
      input('sourceUrl', '来源链接', item?.sourceUrl, 'type="url" maxlength="2000" placeholder="https://"')
    }</div></details>`;
    fields = input('title', '论文标题', item?.title, 'required maxlength="200" placeholder="例如：MultiModal-Net (2025)"') +
      (!item ? templateControl() : '') + more;
  } else if (kind === 'template') {
    label = '追加模板核对项';
    fields = templateControl();
  } else if (kind === 'target') {
    label = item ? '编辑目标实验' : '添加目标实验';
    const metrics = metricChoices(project);
    const metric = item?.metric || 'auc';
    if (!metrics.has(metric)) metrics.set(metric, metric.toUpperCase());
    const unit = item?.unit || metricUnit(project, metric);
    const display = value => targetDisplayValue(value, unit);
    const bounds = unit === 'percent' ? ' min="0" max="100"' : '';
    fields = input('name', '目标实验名称', item?.name, 'required maxlength="200" placeholder="例如 Table 1 · 主模型五折"') +
      `<label>指标<select name="metric" data-repro-metric>${[...metrics].map(([key, name]) => option(key, name, metric)).join('')}</select></label>
        <label>单位<select name="unit" data-repro-unit>${option('percent', '比例（%）', unit)}${option('number', '标量', unit)}</select></label>` +
      input('paperValue', '论文报告值', display(item?.paperValue), 'required type="number" step="any"' + bounds + (bounds ? ' placeholder="如 72.00"' : '')) +
      input('measuredValue', '已核验实测值（可选）', display(item?.measuredValue), 'type="number" step="any"' + bounds + (bounds ? ' placeholder="如 81.07"' : '')) +
      input('measuredSource', '实测来源（可选）', item?.measuredSource, 'maxlength="80" placeholder="如 exp009 宏平均"') +
      `<label>绑定方案<select name="variantId">${variantOptions(project, item?.variantId)}</select></label>` +
      `<label>指标方向<select name="higherIsBetter">${option('', '按指标推断', item?.higherIsBetter == null ? '' : String(item.higherIsBetter))}
        ${option('true', '越高越好', String(item?.higherIsBetter))}${option('false', '越低越好', String(item?.higherIsBetter))}</select></label>` +
      textarea('note', '目标备注', item?.note);
  } else {
    label = item ? '编辑核对项' : '自定义核对项';
    const scoped = item?.targetId ? paper.targets.find(t => t.id === item.targetId) : target;
    const status = item && checkOutcome(item, project.variants.find(v => v.id === scoped?.variantId)).status;
    fields = input('name', '检查项', item?.name, 'required maxlength="200"') +
      `<label>分组<select name="group">${CHECK_GROUPS.map(group => option(group, group, item?.group)).join('')}</select></label>
        <label>应用范围<select name="targetId">${option('', '论文通用', item?.targetId ?? target?.id ?? '')}
          ${paper.targets.map(t => option(t.id, t.name + ' · ' + t.metric.toUpperCase(), item?.targetId ?? target?.id)).join('')}</select></label>
        <label>状态<select name="status">${Object.entries(CHECK_STATES).map(([key, name]) => option(key, name, status)).join('')}</select></label>` +
      input('configKey', '关联配置（可选）', item?.configKey, 'maxlength="200" placeholder="learning_rate 或 protocol.split"') +
      textarea('paperValue', '原文设定', item?.paperValue, 3000) + textarea('ownValue', '我的实现', item?.ownValue, 3000) +
      textarea('note', '排查备注', item?.note, 4000);
  }
  return `<form id="repro-form" class="rp-form" data-kind="${kind}" data-id="${esc(id || '')}" data-paper="${esc(paper?.id || '')}">
    <h3>${label}</h3><div class="rp-fields">${fields}</div><p class="form-error" role="alert"></p>
    <div class="rp-actions"><button type="submit" class="button primary">${kind === 'template' ? '追加核对项' : '保存'}</button>
      ${button('cancel', '取消', '', 'button secondary')}</div></form>`;
}

function renderTarget(project, target, outcome, selected, view, labels) {
  const { variant, snapshot, measurement, delta, favorable, status, sourceKind, measuredSource } = outcome;
  const label = targetMetricLabel(target.metric, labels);
  const shortName = stripGroupPrefix(target.name, target.metric, label);
  const noteOpen = Boolean(view.targetNotes?.has(target.id));
  const note = target.note ? button('target-note', '说明', `data-value="${esc(target.id)}" aria-expanded="${noteOpen}"
    title="${esc(target.note.length > 55 ? target.note.slice(0, 55) + '…' : target.note)}"`, 'text-button rp-detail-toggle') : '';
  const name = button('target', esc(shortName), `title="${esc(target.name)}" data-value="${esc(target.id)}" aria-pressed="${selected}"`, 'rp-target-name');
  const recorded = sourceKind === 'recorded';
  const distinctFoldCount = measurement?.expectedFolds > 0 && Number.isInteger(measurement.observedFolds)
    && measurement.observedFolds !== snapshot?.folds?.length;
  const coverage = distinctFoldCount ? `${label} ${measurement.observedFolds}/${measurement.expectedFolds} 折` : completeness(snapshot);
  const value = measurement ? `实测 ${formatTargetValue(measurement.value, target.unit)}${recorded ? '' : ' · ' + coverage}` : variant ? coverage : '';
  const binding = `<label class="rp-bind"><select data-repro-bind="${esc(target.id)}" data-id="${esc(target.id)}"
    aria-label="绑定方案：${esc(target.name)}">${variantOptions(project, target.variantId)}</select></label>${value ?
    `<small class="rp-note" title="${esc(metricAggregations[measurement?.aggregation] || '')}">${esc(value)}</small>` : ''}${recorded ?
    `<small class="rp-recorded-source" title="已核验记录：${esc(measuredSource)}">${esc(measuredSource)}</small>` : ''}`;
  const quick = variant ? `<button type="button" class="text-button" data-action="detail" data-id="${esc(variant.id)}">方案详情</button>` +
    (project.variants.length > 1 ? `<button type="button" class="text-button" data-action="compare-with" data-id="${esc(variant.id)}">方案对比</button>` : '') : '';
  const deltaClass = status === 'good' ? 'rp-delta-good' : status === 'bad' ? (favorable ? 'rp-delta-favorable' : 'rp-delta-bad') : '';
  const deltaText = measurement ? formatTargetDelta(delta, target.unit) : status === 'work' ? '进行中' : '—';
  const stateLabel = status === 'work' && outcome.partial ? '阶段结果' : TARGET_STATES[status];
  return `<tr role="row" data-repro-row="${esc(target.id)}" class="${selected || noteOpen ? 'rp-selected' : ''}">
    ${cell('目标实验', name + `<div class="rp-target-meta"><small class="rp-metric">${esc(label)}</small>${note}</div>`)}
    ${cell('论文报告', formatTargetValue(target.paperValue, target.unit), 'mono')}
    ${cell('绑定我的方案', binding)}
    ${cell('差距 (Δ)', `<span class="rp-delta ${deltaClass}">${deltaText}</span>`, 'rp-delta-cell')}
    ${cell('状态', badge(status, stateLabel) + `<div class="rp-row-actions">${actions('target', target)}${quick}</div>`)}</tr>
    ${noteOpen && target.note ? `<tr role="row" class="rp-detail-row"><td role="cell" colspan="5"><strong>目标说明</strong><p>${esc(target.note)}</p></td></tr>` : ''}`;
}

function targetTable(project, targets, evaluated, active, view, labels) {
  return `<table role="table" class="rp-table rp-targets">${headers(['目标实验','论文报告','绑定我的方案','差距 (Δ)','状态'])}
    <tbody role="rowgroup">${targets.map(t => renderTarget(project, t, evaluated.get(t.id), active?.id === t.id, view, labels)).join('')}</tbody></table>`;
}

function renderTargetGroups(project, groups, evaluated, active, view, labels, defaultGroup, autoExpand) {
  return groups.map(group => {
    const { name, targets, counts, visible } = group;
    const open = view.targetGroups === 'all' || (view.targetGroups ? view.targetGroups.has(name) : autoExpand || name === defaultGroup?.name);
    const total = targets.length;
    const summary = [];
    if (counts.bad) summary.push(counts.bad + ' 有差距');
    if (counts.work) summary.push(counts.work + ' 复现中');
    summary.push(`${counts.good}/${total} ${counts.pending === total ? '未开始' : '已对齐'}`);
    if (visible.length !== total) summary.push('命中 ' + visible.length);
    return `<section class="rp-target-group">
      ${button('target-group', `<strong><span aria-hidden="true">${open ? '▾' : '▸'}</span> ${esc(name)}</strong>
        <progress value="${counts.good}" max="${total}" aria-label="已对齐 ${counts.good} / ${total}"></progress>
        <span class="rp-group-summary">${summary.join(' · ')}</span>`, `data-value="${esc(name)}" data-repro-group-open="${open}" aria-expanded="${open}"`, 'rp-group-toggle')}
      ${open ? targetTable(project, visible, evaluated, active, view, labels) : ''}
    </section>`;
  }).join('');
}

const stateSymbols = { pending: '', unknown: '? ', bad: '! ', good: '✓ ' };
const sourceNames = { ai: 'AI 同步', manual: '手动', template: '模板' };
function renderCheck({ check, result }, target, view) {
  const source = [sourceNames[check.source], check.targetId ? '目标专属' : '', check.manualLocked ? '手动锁定' : ''].filter(Boolean).join(' · ');
  const paperValue = check.paperValue || '未写明';
  const missing = result.ownValue === '' || result.ownValue == null;
  const fullActual = missing ? '未记录' : result.fromVariant && typeof result.ownValue !== 'string' ?
    configRawValue(result.ownValue) : String(result.ownValue);
  const actual = missing ? '<em class="rp-missing">未记录</em>' : esc(result.fromVariant ? configValue(result.ownValue, check.configKey) : result.ownValue);
  const note = shortCheckNote(check.note);
  const open = Boolean(view.checkDetails?.has(check.id));
  const disclose = check.note || paperValue.length > 26 || fullActual.length > 26;
  const detail = disclose ? button('check-detail', `详情 <span aria-hidden="true">${open ? '▾' : '▸'}</span>`,
    `data-value="${esc(check.id)}" aria-expanded="${open}"`, 'text-button rp-detail-toggle') : '';
  const unknown = !check.paperValue || ['未写明','未知','未记录'].includes(paperValue);
  const cycle = button('cycle', esc(stateSymbols[result.status] + CHECK_STATES[result.status]), `${attrsFor('check', check)}
    data-value="${result.status}" aria-label="${esc(check.name)}：${CHECK_STATES[result.status]}，切换状态"`, `rp-badge rp-${result.status}`);
  return `<tr role="row" class="${open ? 'rp-selected' : ''}">
    ${cell('检查项', `<strong title="${esc(source)}">${esc(check.name)}</strong><small class="rp-note">${esc(check.group)}${check.targetId && target ? ' · 目标专属' : ''}</small>${detail}`)}
    ${cell('原文设定', `<span class="rp-short-value ${unknown ? 'rp-paper-unknown' : ''}">${esc(paperValue)}</span>`)}
    ${cell('我的实现', `<span class="rp-short-value" title="${esc(fullActual)}">${actual}</span>`, result.status === 'bad' ? 'rp-impl-diff' : '')}
    ${cell('状态', cycle + `<div class="rp-row-actions">${actions('check', check)}</div>`)}</tr>
    ${open && disclose ? `<tr role="row" class="rp-detail-row"><td role="cell" colspan="4"><dl>
      <div><dt>原文设定</dt><dd>${esc(paperValue)}</dd></div><div><dt>我的实现</dt><dd>${esc(fullActual)}</dd></div>
      ${note ? `<div><dt>排查备注</dt><dd>${esc(note)}</dd></div>` : ''}</dl></td></tr>` : ''}`;
}

export function renderReproduction(project, view = {}) {
  const papers = reproductionPapers(project);
  const paper = activeReproduction(project, view);
  const copyPrompt = button('copy-prompt', '复制 AI 同步指令', '', paper ? 'button secondary' : 'button primary');
  const add = button('edit', icon('plus') + '手动添加论文', 'data-kind="paper"', paper ? 'button primary' : 'button secondary');
  if (!paper) return `<section class="page-heading"><h1>论文复现</h1></section><section class="panel pad rp-empty">
    ${view.editor?.kind === 'paper' ? renderReproductionForm(project, null, view.editor) :
      `<h2>暂无复现论文</h2><p>无需手动抄表：复制指令发给做实验的 AI 对话框，即可从已有论文和复现文件中自动识别已跑实验、未复现目标和配置差异并同步到此看板。</p><div class="rp-actions">${copyPrompt}${add}</div>`}</section>`;

  const evaluated = new Map(paper.targets.map(t => [t.id, targetOutcome(project, paper, t)]));
  const counts = { all: paper.targets.length, good: 0, bad: 0, work: 0, pending: 0 };
  for (const outcome of evaluated.values()) counts[outcome.status]++;
  const filter = view.filter || 'all', group = view.group || 'all';
  const labels = metricChoices(project);
  const search = view.targetSearch || '';
  const query = search.trim().toLocaleLowerCase();
  const groups = groupTargets(paper.targets, evaluated).map(entry => ({
    ...entry, visible: entry.targets.filter(t => (filter === 'all' || evaluated.get(t.id).status === filter) &&
      (!query || [t.name, t.metric, targetMetricLabel(t.metric, labels)].some(value => value.toLocaleLowerCase().includes(query)))),
  })).filter(entry => entry.visible.length);
  const defaultGroup = groups.find(entry => entry.counts.bad || entry.counts.work) || groups[0];
  const target = groups.flatMap(entry => entry.visible).find(t => t.id === view.targetId) || defaultGroup?.visible[0];
  const variant = target && evaluated.get(target.id).variant;
  const checks = paper.checks.filter(c => (!c.targetId || c.targetId === target?.id) && (group === 'all' || group === c.group))
    .map(check => ({ check, result: checkOutcome(check, variant) }));
  const aligned = checks.filter(c => c.result.status === 'good');
  const showAligned = Boolean(view.showAligned);
  const checkStatus = view.checkStatus || 'all';
  const order = { bad: 0, unknown: 1, pending: 2 };
  const pending = checks.filter(c => c.result.status !== 'good' && (checkStatus === 'all' || c.result.status === checkStatus))
    .sort((a, b) => order[a.result.status] - order[b.result.status]);
  const rows = showAligned ? [...pending, ...aligned] : pending;
  const alignedPreview = aligned.length > 6 ? aligned.slice(0, 5) : aligned;
  const url = sourceLink(paper.sourceUrl);
  const source = paper.sourceLabel || (url ? '论文来源' : '');
  const edit = kind => view.editor?.kind === kind ? renderReproductionForm(project, paper, view.editor, target) : '';
  const context = target ? `${esc(target.name)} · ${esc(targetMetricLabel(target.metric, labels))}${variant ? ' · ' + esc(variant.name) : ' · 暂未绑定'}` : '论文通用核对项';
  return `<section class="page-heading"><h1>论文复现</h1></section>
  <div class="rp-page">
    <div class="rp-bar"><div class="rp-chips" role="group" aria-label="切换论文">${chips(papers.map(p => [p.id, p.title]), paper.id, 'paper')}</div><div class="rp-actions">${copyPrompt}${add}</div></div>
    ${edit('paper')}
    <section class="panel rp-panel rp-overview" aria-label="论文复现进度">
      <div class="rp-bar"><div><h2>${esc(paper.title)}${paper.year ? ' · ' + esc(paper.year) : ''}</h2>
        ${notes([paper.venue, paper.syncedAt ? 'AI 同步 ' + fmtTime(paper.syncedAt) : ''].filter(Boolean).join(' · '))}
        ${url ? `<a class="rp-source" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(source)} ↗</a>` : notes(source)}</div>
        <div class="rp-actions"><label class="rp-tolerance">达标容差<select data-repro-tolerance aria-label="达标容差">${TOLERANCES.map(t => option(t, '±' + t.toFixed(1), paper.tolerance ?? 1)).join('')}</select></label>
        ${actions('paper', paper)}</div></div>
      <progress class="rp-meter" value="${counts.good}" max="${Math.max(counts.all, 1)}" aria-label="已对齐 ${counts.good} / ${counts.all}"></progress>
      <div class="rp-chips" role="group" aria-label="按达标状态筛选">${chips(Object.entries(TARGET_STATES).map(([key, label]) => [key, label + ' ' + counts[key]]), filter, 'filter')}</div>
      <small class="rp-note">比例指标按百分点，标量按原值。达标以落在容差内为准。</small>
    </section>
    <section class="panel rp-panel" aria-labelledby="rp-target-heading">
      <div class="rp-bar"><h2 id="rp-target-heading">目标实验</h2>${button('edit', '＋ 添加目标实验', 'data-kind="target"', 'button secondary')}</div>${edit('target')}
      ${paper.targets.length ? `<div class="rp-bar rp-target-tools"><input type="search" id="rp-target-search" value="${esc(search)}" aria-label="搜索目标实验" placeholder="搜索实验名称或指标">
        <div class="rp-actions">${button('target-groups', '全部展开', 'data-value="open"')}${button('target-groups', '全部收起', 'data-value="close"')}</div></div>` : ''}
      ${groups.length ? renderTargetGroups(project, groups, evaluated, target, view, labels, defaultGroup, filter !== 'all' || Boolean(query)) :
        '<p class="muted">' + (paper.targets.length ? '没有匹配的目标实验。' : '添加论文报告的目标，再绑定已有方案。') + '</p>'}
    </section>
    <section class="panel rp-panel" aria-labelledby="rp-check-heading">
      <div class="rp-bar"><h2 id="rp-check-heading">原文与实现核对</h2><div class="rp-actions">
      ${button('edit', '套用模板', 'data-kind="template"', 'button secondary')}${button('edit', '＋ 自定义核对项', 'data-kind="check"', 'button secondary')}</div></div>
      <p class="rp-context">${context}</p>
      <div class="rp-chips" role="group" aria-label="按核对分组筛选">${chips([['all','全部'],...CHECK_GROUPS.map(g => [g,g])], group, 'group')}</div>
      <div class="rp-chips" role="group" aria-label="按核对状态筛选">${chips([['all','未对齐全部'], ['bad','有差异'], ['unknown','原文未写明'], ['pending','待核查']], checkStatus, 'check-status')}</div>
      ${edit('template')}${edit('check')}
      ${aligned.length ? button('aligned', `<strong>已对齐 (${aligned.length}) <span aria-hidden="true">${showAligned ? '▾' : '▸'}</span></strong>
        <span class="rp-aligned-preview">${alignedPreview.map(({check,result}) => `<span class="rp-badge rp-good" title="${esc('原文：' + check.paperValue + ' · 实现：' + (result.ownValue ?? ''))}">✓ ${esc(check.name)}</span>`).join('')}</span>
        ${aligned.length > alignedPreview.length ? `<small>+${aligned.length - alignedPreview.length} 项</small>` : ''}`, `aria-expanded="${showAligned}"`, 'rp-aligned') : ''}
      ${rows.length ? `<table role="table" class="rp-table rp-checks">${headers(['检查项','原文设定','我的实现','状态'])}
        <tbody role="rowgroup">${rows.map(entry => renderCheck(entry, target, view)).join('')}</tbody></table>` :
        (!checks.length ? '<p class="muted">该范围暂无核对项。可套用模板或自定义添加。</p>' : checkStatus !== 'all' ? '<p class="muted">没有匹配的核对项。</p>' : '')}
    </section>
  </div>`;
}
