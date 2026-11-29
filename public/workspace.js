import {experimentContext} from './experiment.js';
import {fmtTime} from './domain.js';
import {splitConfigDiff, configLabel, configValueHtml} from './evolution.js';
import {metricAggregations,metricDisplay} from './metric-profile.js';
import {detectedMonitorRuns, MONITOR_ALIASES} from './monitor-setup.js';
import {taskGroups, taskGroup} from './task-groups.js';
import { observationStatus, progressOf, taskProgress, experimentCompleted, completionKey, experimentEntryKey, relatedExperimentRows, sortedArchive, taskIssues } from './monitor-domain.js';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const taskNames = {experiment:'实验迭代', validation:'外部验证', migration:'数据迁移', analysis:'结果分析', other:'其他任务'};
const tm = v => v ? new Date(v).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai', hour12:false}) : '尚未读取';
const button = (action, label, id='', cls='secondary') => `<button type="button" class="button ${cls}" data-action="${action}" data-id="${esc(id)}">${label}</button>`;
const badge = s => `<span class="task-status ${s.tone}"><i></i>${esc(s.label)}</span>`;
function issuePanel(issues,task) {
  if (!issues.length) return '';
  return `<div class="monitor-help" role="status">${issues.map(i=>`<div><strong>${esc(i.reason)}</strong><p>${esc(i.suggestion)}</p></div>`).join('')}<div class="monitor-help-actions">${button('refresh-monitor','重试检查')}${issues.some(i=>['auth','source','connection'].includes(i.kind))?button('monitor-settings','修改监控来源',task.id):''}</div></div>`;
}
export function station(type) {
  const shape = type === 'migration' ? '<path d="M67 65h88v62H67z" fill="#fff"/><path d="m60 65 50-29 52 29" fill="#e7b871"/><rect x="79" y="82" width="21" height="39" rx="3" fill="#d9b489"/><rect x="111" y="82" width="30" height="15" rx="3" fill="#f7db9c"/><path d="M172 96v30m-10-11 10 11 10-11" stroke="#bb8d48" stroke-width="5"/>'
    : type === 'validation' ? '<path d="M77 112h70l-8-43H86z" fill="#fff"/><path d="M74 70a39 39 0 0 1 78 0z" fill="#9fc4db"/><path d="m111 32 25-16-4 28" fill="#dcecf4" stroke="#7298bc" stroke-width="3"/><circle cx="112" cy="91" r="10" fill="#b6dce7"/><path d="M66 118h94" stroke="#7495b3" stroke-width="5"/>'
    : type === 'analysis' ? '<rect x="65" y="45" width="100" height="66" rx="8" fill="#fff"/><path d="m79 93 23-22 20 8 27-25" fill="none" stroke="#8ba88d" stroke-width="6"/><path d="M99 113v12h36" stroke="#719476" stroke-width="5"/>'
    : '<rect x="63" y="62" width="101" height="62" rx="5" fill="#fff"/><path d="m56 62 56-29 59 29" fill="#a8c9f3"/><rect x="76" y="78" width="18" height="19" rx="3" fill="#dceaff"/><rect x="105" y="78" width="18" height="19" rx="3" fill="#dceaff"/><path d="M137 77v18l-9 18q-3 9 8 9h17q11 0 7-9l-9-18V77" fill="#bbd5fa" stroke="#537cab" stroke-width="2"/>';
  return `<svg class="station-art ${type}" viewBox="0 0 230 160" aria-hidden="true"><ellipse cx="115" cy="132" rx="94" ry="23" fill="currentColor" opacity=".10"/><path d="M25 132h180" stroke="currentColor" opacity=".13" stroke-width="3"/>${shape}<path d="M34 124V99m-10 8 10-14 10 14" stroke="#a6bc9c" stroke-width="5" stroke-linecap="round"/><circle cx="191" cy="126" r="7" fill="#b6c9a5"/></svg>`;
}
export function workspaceHome(p, monitoring) {
  return `<section class="page-heading"><div><h1>${esc(p.name)}</h1></div><div class="heading-actions">${button('metric-profile','指标规则',p.id)}</div></section>
  <section class="task-grid project-task-groups" aria-label="任务分类">${Object.entries(taskGroups).map(([key,group])=>{
    const tasks=(p.subtasks || []).filter(t=>taskGroup(t.type)===key);
    const unread=new Set(tasks.flatMap(t=>taskProgress(t,monitoring?.sources || {},p.runs).unread.map(completionKey))).size;
    return `<article class="task-tile">${unread?`<span class="completion-badge" aria-label="${unread} 个新完成">${unread>99?'99+':unread}</span>`:''}<button class="task-open" data-action="open-group" data-id="${key}">${station(group.icon)}<h2>${group.title}</h2><div class="task-tile-meta"><span>${tasks.filter(t=>!t.completed).length} 个未完成 · ${tasks.filter(t=>t.completed).length} 个已完成</span><span>进入 →</span></div></button></article>`;
  }).join('')}</section>
  <div class="workspace-bottom">${button('navigate-research', '查看项目方案对比 →')}</div>`;
}
export function taskGroupPage(p, key, monitoring) {
  const group=taskGroups[key];
  if(!group) return workspaceHome(p,monitoring);
  const tasks = (p.subtasks || []).filter(t=>taskGroup(t.type)===key);
  const sources = monitoring?.sources || {};
  const done = tasks.filter(t => t.completed).length, hasMonitors=tasks.some(t=>t.monitors?.length);
  return `<div class="task-back">${button('back-workspace','← 任务工作台')}</div><section class="page-heading"><div><h1>${group.title}</h1><p class="workspace-subtitle">${tasks.length} 个子任务 · ${done} 个已完成</p></div><div class="heading-actions">${hasMonitors?button('refresh-monitor', '刷新状态'):''}${button('add-task', '+ 新建子任务',key,'primary')}</div></section>
  <section class="task-grid grouped-tasks">${tasks.map(t => {
    const progress = taskProgress(t,sources,p.runs), rows = progress.active, statuses = rows.map(r => observationStatus(r.item, r.source));
    const issues = taskIssues(t,sources,p.runs), alerts = statuses.filter(s => ['red','amber'].includes(s.tone)).length;
    return `<article class="task-tile ${t.completed ? 'task-completed' : ''}">${progress.unread.length ? `<span class="completion-badge" aria-label="${progress.unread.length} 个实验新完成">${progress.unread.length > 99 ? '99+' : progress.unread.length}</span>` : ''}<button class="task-open" data-action="open-task" data-id="${esc(t.id)}"><span class="task-type">${esc(taskNames[t.type] || taskNames.other)}</span><h2>${esc(t.title)}</h2><div class="task-tile-meta"><div class="task-progress-summary">${progress.unread.length ? `<strong>${progress.unread.length} 个实验新完成</strong>` : ''}<span>${progress.running.length?progress.running.length+' 个实验进行中':issues.some(i=>i.kind!=='run')?'部分状态待确认':!(t.monitors || []).length?'尚未接入监控':'当前无进行中的实验'}</span>${issues.length || alerts ? badge({label:'有状态待查看',tone:'amber'}) : ''}</div><span>进入 →</span></div></button><div class="task-tile-footer"><button class="task-complete" data-action="complete-task" data-id="${esc(t.id)}" aria-label="${t.completed ? '取消完成' : '标记完成'}：${esc(t.title)}" aria-pressed="${t.completed}"><span>${t.completed ? '✓' : ''}</span>${t.completed ? '已完成' : '标记完成'}</button><button class="task-delete" data-action="delete-task" data-id="${esc(t.id)}" aria-label="删除子任务：${esc(t.title)}">删除</button></div></article>`;
  }).join('') || '<div class="panel pad">新建一个子任务，开始整理你的工作。</div>'}</section>
  `;
}
function progressLabel(p) {
  if (!p) return '';
  if (p.phase) return `${esc(p.phase)} · ${p.current} / ${p.total} ${esc(p.unit)}`;
  if (p.unit === 'bytes') return `${(p.current/1e9).toFixed(2)} / ${(p.total/1e9).toFixed(2)} GB 已校验`;
  return `${p.current} / ${p.total} ${p.unit === 'folds' ? '折' : p.unit === 'epochs' ? '轮' : '例'}`;
}
function metricGroups(groups) {
  return groups.map(group=>{
    const aggregations=new Set(group.items.map(m=>m.aggregation));
    const common=aggregations.size===1?metricAggregations[group.items[0].aggregation]:'';
    const heading=[group.scope,common].filter(Boolean).join(' · ');
    return `<div class="metric-group">${heading?`<p class="metric-scope">${esc(heading)}</p>`:''}<div class="monitor-metrics">${group.items.map(m=>`<span>${esc(m.label)}<b>${esc(m.text)}</b>${!common?`<small>${esc(metricAggregations[m.aggregation])}</small>`:''}</span>`).join('')}</div></div>`;
  }).join('');
}
function resultMetrics(context, profile, emptyText, detail=false) {
  const {groups,extra}=metricDisplay(context.measurements,profile);
  const grid=metricGroups(groups);
  const original=detail && extra.length ? `<details><summary>其它已记录指标</summary>
    <ul>${extra.map(m=>`<li>${esc(m.label || m.key)}${m.scope?' · '+esc(m.scope):''} · ${esc(metricAggregations[m.aggregation])} · ${esc(m.value)} ${esc(m.unit)}</li>`).join('')}</ul></details>`:'';
  return `${grid || `<p class="metric-scope">${esc(extra.length?'暂无符合项目规则的指标':emptyText)}</p>`}${original}`;
}
const updatedAt = (item, run) => item.status_updated || item.updated || item.finished || run?.endedAt;

function monitorCard(row, p, t, unread=false) {
  const x=row.item,s=row.source,progress=progressOf(x),status=observationStatus(x,s),completed=experimentCompleted(x),context=experimentContext(p,row);
  const readAt=t.completionReadAt?.[completionKey(row)];
  const key=esc(experimentEntryKey(row));
  const updated = updatedAt(x, context.run);
  const stamp = readAt || updated || x.observedAt || s.checked;
  const stampLabel = readAt ? '归档于' : updated ? '更新' : '读取';
  return `<article class="monitor-card experiment-card ${unread?'experiment-unread':''}">${unread?'<span class="experiment-unread-dot" aria-label="未读的新完成实验"></span>':''}<button class="experiment-open" data-action="open-experiment" data-task="${esc(t.id)}" data-row="${key}" aria-label="查看实验详情：${esc(context.name)}"><div class="row-between"><h3>${esc(context.name)}</h3>${badge(status)}</div>
  <p class="monitor-host">${context.versionLabel?esc(context.versionLabel):esc(s.server || context.run?.server || '本地记录')+(completed?x.best_epoch!=null?' · 最佳 epoch '+esc(x.best_epoch):' · 完成记录':x.latest_epoch!=null?' · 第 '+x.latest_epoch+' 轮':'')}</p>
  ${context.evaluation?`<p class="monitor-host">${esc(context.evaluation)}</p>`:''}
  ${!completed && progress?`<div class="monitor-numbers"><strong>${progress.percent.toFixed(1)}<small>%</small></strong><span>${progressLabel(progress)}</span></div><progress max="100" value="${progress.percent}" aria-label="运行进度"></progress>`:''}
  ${resultMetrics(context,p.metricProfile,completed && s.mode!=='record'?'运行已结束，等待同步结果指标':'暂无结果指标')}
  <p class="monitor-times">${stamp ? `${stampLabel} <time datetime="${esc(stamp)}" title="${esc(tm(stamp))}">${fmtTime(stamp)}</time>` : s.mode === 'record' ? '历史记录' : ''}</p></button><button type="button" class="delete-experiment" data-action="delete-experiment" data-task="${esc(t.id)}" data-row="${key}" aria-label="删除实验：${esc(context.name)}">删除</button></article>`;
}
export function subtaskPage(p,id,monitoring,options={}) {
  const t=p.subtasks?.find(t=>t.id===id);if(!t)return '<div class="panel pad">子任务不存在。</div>';
  const progress=taskProgress(t,monitoring?.sources || {},p.runs), order=options.order || 'desc';
  const tab=options.tab || (progress.unread.length?'new':progress.active.length?'active':progress.archived.length?'archive':'records');
  const related=relatedExperimentRows(t,p.runs,progress.rows);
  const groups={active:progress.active,new:progress.unread,archive:sortedArchive(progress.archived,t,order),records:related};
  const names={active:'未完成',new:'新完成',archive:'已完成',records:'关联实验记录'};
  const unreadKeys=new Set(progress.unread.map(completionKey));
  const rows=groups[tab] || [];
  const emptyText={active:'当前没有未完成的实验。',new:'当前没有未读的新完成实验。',archive:'查看新完成实验的详情后，会归档到这里。',records:'尚未关联实验记录。'};
  const group=taskGroup(t.type);
  return `<div class="task-back">${button('open-group','← '+taskGroups[group].title,group)}</div><section class="page-heading"><div><h1>${esc(t.title)}</h1></div><div class="heading-actions">${button('edit-task','编辑',t.id)}${button('delete-task','删除',t.id)}${t.monitors?.length?button('refresh-monitor',monitoring?.polling?'正在检查…':'立即检查','','primary'):button('monitor-settings','设置监控',t.id,'primary')}</div></section>
  ${issuePanel(taskIssues(t,monitoring?.sources || {},p.runs),t)}
  <div class="experiment-tabs" role="tablist" aria-label="实验分类">${Object.entries(names).map(([key,label])=>`<button role="tab" id="tab-${key}" aria-controls="experiment-panel" aria-selected="${key===tab}" data-action="experiment-tab" data-tab="${key}">${label}<span class="${key==='new' && progress.unread.length?'tab-unread-count':'tab-count'}">${groups[key].length}</span></button>`).join('')}</div>
  <div class="experiment-section-head"><h3>${names[tab]}</h3>${tab==='archive'?`<button class="text-button" data-action="archive-sort" aria-label="反转已完成实验排序">${order==='desc'?'最新归档在前 ↓':'最早归档在前 ↑'}</button>`:`<span class="muted">${tab==='records'?'包含准备、预检与重试记录':'每 60 秒更新'}</span>`}</div>
  <section id="experiment-panel" role="tabpanel" aria-labelledby="tab-${tab}"><div class="monitor-grid">${rows.map(row=>monitorCard(row,p,t,unreadKeys.has(completionKey(row)))).join('') || `<div class="panel pad">${emptyText[tab]}</div>`}</div></section>`;
}
function parentConfigDetails(parent, variant) {
  if (!parent || !variant) return '';
  const { algorithm, runtime, metadata } = splitConfigDiff(parent.config, variant.config);
  const total = algorithm.length + runtime.length + metadata.length;
  if (!total) return '';
  const table = changes => `<div class="table-scroll"><table class="parent-config-table"><thead><tr><th>配置</th><th>修改前</th><th>修改后</th></tr></thead>
    <tbody>${changes.map(({ key, before, after }) => `<tr><td title="${esc(key)}">${esc(configLabel(key))}</td>
      <td>${configValueHtml(before, key)}</td><td>${configValueHtml(after, key)}</td></tr>`).join('')}</tbody></table></div>`;
  const extras = (label, changes) => changes.length
    ? `<details class="config-runtime-details"><summary>${label} · ${changes.length} 项</summary>${table(changes)}</details>` : '';
  return `<details${algorithm.length ? ' open' : ''}><summary>与父方案的配置差异 · ${total} 项</summary>
    ${algorithm.length ? table(algorithm) : '<p class="muted">算法配置无差异</p>'}
    ${extras('环境与路径差异', runtime)}${extras('记录元信息差异', metadata)}
  </details>`;
}

export function experimentDetail(p,row,task) {
  const c=experimentContext(p,row),x=row.item,status=observationStatus(x,row.source);
  const readAt = task?.completionReadAt?.[completionKey(row)];
  const field=(label,value)=>`<div><dt>${esc(label)}</dt><dd>${esc(value==null || value===''?'未记录':value)}</dd></div>`;
  const changes=c.changes.map(ch=>`<div class="experiment-change"><strong>${esc(ch.area || '算法改动')}</strong><p>${esc(ch.before || '未记录')} → ${esc(ch.after || '未记录')}</p>${ch.reason?`<p>${esc(ch.reason)}</p>`:''}${ch.evidence?`<small>来自实验记录</small>`:''}</div>`).join('');
  const canImportScheme = experimentCompleted(x) && !c.variant && task;
  const rowKey = esc(experimentEntryKey(row));
  return `<div class="modal-body experiment-detail"><div class="row-between"><h2>${esc(c.name)}</h2>${badge(status)}</div>${canImportScheme?`<div class="record-notice"><p>该运行已完成，尚未加入「实验方案」和「方案对比」。</p><button type="button" class="button primary" data-action="import-monitor-run" data-task="${esc(task.id)}" data-row="${rowKey}">导入到实验方案</button></div>`:''}${row.source.mode==='record'?`<div class="record-notice"><p>这是导入时保存的运行记录，尚未接入实时监控。</p>${task && c.run?.path?.includes('/codex-work/') && MONITOR_ALIASES.includes(c.run?.server)?`<button class="button secondary" data-action="monitor-record" data-task="${esc(task.id)}" data-id="${esc(c.run.id)}">开始监控此运行</button>`:''}</div>`:''}<section><h3>算法改动核心</h3>${c.variant?.summary?`<p>${esc(c.variant.summary)}</p>`:''}${changes}${c.notes.map(note=>`<div class="experiment-change"><strong>${esc(note.label)}</strong><p>${esc(note.text)}</p><small>来自运行记录</small></div>`).join('')}${!c.variant?.summary && !changes && !c.notes.length?'<p class="muted">该运行尚未登记算法改动说明。</p>':''}${c.baseline?`<details><summary>来源基线</summary><p class="path">${esc(c.baseline)}</p></details>`:''}
  ${parentConfigDetails(c.parent, c.variant)}</section>
  <section><h3>结果指标</h3>${c.evaluation?`<p class="monitor-host">${esc(c.evaluation)}</p>`:''}${resultMetrics(c,p.metricProfile,'暂无结果指标',true)}</section>
  <section><h3>运行记录与来源</h3><dl>${field('运行编号',c.run?.name || (x.parent_run || x.run)?.split('/').at(-1))}${field('服务器',row.source.server || c.run?.server)}</dl><details class="technical-record"><summary>查看路径、命令和技术记录</summary><dl>${field('运行目录',c.runPath)}${field('RUN.md',c.recordPath)}${field('结果来源',c.resultPath)}${field('状态来源',x.status_source || (x.run?.startsWith('/')?x.run+'/logs/status.json':''))}${field('运行命令',c.run?.command || x.record_command)}${field('代码版本',c.run?.codeVersion)}${field('环境',c.run?.environment)}${field('退出码',x.exit_code ?? c.run?.exitCode ?? '未知')}${updatedAt(x, c.run) ? field('状态更新', tm(updatedAt(x, c.run))) : ''}${x.observedAt ? field('记录读取', tm(x.observedAt)) : ''}${field('来源最近连接', tm(row.source.checked))}${readAt ? field('归档时间', tm(readAt)) : ''}</dl></details>
  ${c.variant?.evidence?.length?`<details><summary>更多来源</summary>${c.variant.evidence.map(e=>`<p class="path">${esc(e.name)} · ${esc(e.path)}</p>`).join('')}</details>`:''}</section></div>`;
}
export function taskForm(p,t,group='main') {
  const category=taskGroups[group] || taskGroups.main;
  const options=t ? Object.values(taskGroups) : [category];
  const type=t?.type || (group==='other'?'other':category.types[0]);
  return `<form id="subtask-form" data-id="${esc(t?.id || '')}"><div class="modal-body form-body"><label>名称<input name="title" value="${esc(t?.title)}" placeholder="例如：公开数据复跑" maxlength="100" required autofocus></label><label>分类<select name="type">${options.map(g=>`<optgroup label="${g.title}">${g.types.map(k=>`<option value="${k}" ${k===type?'selected':''}>${g.types.length===1?g.title:taskNames[k]}</option>`).join('')}</optgroup>`).join('')}</select></label><label>说明<textarea name="description" maxlength="3000">${esc(t?.description)}</textarea></label><details><summary>关联运行与监控来源</summary><div class="task-run-picker">${p.runs.map(r=>`<label><input type="checkbox" name="runId" value="${esc(r.id)}" ${t?.runIds?.includes(r.id)?'checked':''}>${esc(p.variants.find(v=>v.id===r.variantId)?.code)} · ${esc(r.name)}</label>`).join('')}</div><p class="muted">新增一个监控目录，已有绑定保留。</p><label>服务器<select name="alias"><option value="">选择服务器</option>${MONITOR_ALIASES.map(v=>`<option>${esc(v)}</option>`).join('')}</select></label><label>运行绝对路径<input name="path" placeholder="/项目目录/codex-work/课题/运行目录"></label>${t?.monitors?.length?`<label><input type="checkbox" name="clearMonitors">移除已有 ${t.monitors.length} 个监控绑定</label>`:''}</details><p class="form-error" id="subtask-error"></p></div><div class="modal-footer">${button('close','取消')}<button class="button primary" type="submit">保存子任务</button></div></form>`;
}

export function monitorSettingsForm(task, definitions, project) {
  const aliases=MONITOR_ALIASES;
  const candidates=project?detectedMonitorRuns(project,task,definitions):[];
  const select=(name,value='')=>`<label>服务器<select name="${name}"><option value="">选择服务器</option>${aliases.map(a=>`<option ${a===value?'selected':''}>${a}</option>`).join('')}</select></label>`;
  return `<form id="monitor-settings-form" data-id="${esc(task.id)}"><div class="modal-body form-body">${candidates.length?`<section class="detected-monitors"><h3>从已有记录中选择</h3><p class="muted">已识别 ${candidates.length} 个运行，无需填写服务器和路径。</p><input type="search" placeholder="搜索运行名称…" aria-label="搜索已识别的运行" id="monitor-run-search"><div class="detected-run-list">${candidates.map(c=>`<div class="detected-run" data-search="${esc((c.title+' '+c.runName).toLowerCase())}"><label class="detected-run-choice"><input type="checkbox" name="detectedRun" value="${esc(c.id)}" ${c.bound?'checked disabled':''}><span><strong>${esc(c.title)}</strong><small>${esc(c.alias)} · ${esc(c.runName)}${c.bound?' · 已绑定':''}</small></span></label><details><summary>目录</summary><code>${esc(c.path)}</code></details></div>`).join('')}</div></section>`:'<p class="muted">还没有可识别的运行。可手动添加，或让实验对话通过 Skill 同步来源。</p>'}${(task.monitors || []).map((binding,i)=>{
    const source=definitions.find(s=>s.id===binding.sourceId);
    return `<fieldset class="monitor-binding" data-index="${i}" data-kind="${source?.kind || ''}"><legend>来源 ${i+1}</legend>${source?.kind==='run'?`${select('server-'+i,source.alias)}<label>运行目录<input name="path-${i}" value="${esc(source.path)}" maxlength="1500"></label>`:`<p>内置${source?.kind==='migration'?'迁移':'实验'}监控</p>`}<label class="inline-check"><input type="checkbox" name="remove-${i}">移除此来源</label></fieldset>`;
  }).join('')}<button type="button" class="button secondary add-source-button" data-action="toggle-monitor-source" aria-controls="manual-monitor-source" aria-expanded="${!candidates.length}">＋ 手动添加来源</button><div id="manual-monitor-source" class="manual-monitor-source" ${candidates.length?'hidden':''}>${select('new-server')}<label>运行目录<input name="new-path" placeholder="粘贴实验对话提供的运行目录" maxlength="1500"></label></div><p class="form-error" id="monitor-settings-error" role="alert"></p></div><div class="modal-footer">${button('close','取消')}<button class="button primary" type="submit">保存并检查</button></div></form>`;
}
