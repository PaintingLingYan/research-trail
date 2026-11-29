import { icon } from './icons.js';
import { browserApi, resetDemoState, STATIC_STATE_KEY } from './browser-engine.js';
import { activeReproduction, renderReproduction, renderTemplatePreview, targetFormValues } from './reproduction.js';
import { CHECK_STATES, metricUnit, reproductionPapers, targetGroup } from './reproduction-domain.js';
import { comparison, comparisonMetricRows, comparisonMetricText, latestSnapshot, fmtTime, markdownReport } from './domain.js';
import { attachGraph } from './graph.js';
import { renderEvolution, splitConfigDiff, configValueHtml, completeness, headlineMetric, snapshotMetric, configLabel, evolutionTrend } from './evolution.js';
import { chartModes, foldChartRules, renderFoldChart, renderPanorama, renderTrend, attachFoldChart, escapeHtml as esc } from './compare-visuals.js';
import { taskProgress, completionKey, experimentCompleted, findTaskExperiment, recordsOnlyProject, projectCounts } from './monitor-domain.js';
import { experimentContext } from './experiment.js';
import {baselineRule,metricAggregations,unitNames,deltaTone} from './metric-profile.js';
import { workspaceHome, taskGroupPage, subtaskPage, taskForm, experimentDetail, monitorSettingsForm } from './workspace.js';
import { taskGroup, isTaskGroup } from './task-groups.js';
import { friendlyError } from './feedback.js';
import {addDetectedMonitors, MONITOR_ALIASES, configureMonitorAliases} from './monitor-setup.js';
let monitorSetupDefinitions=[];
let monitoring = {sources:{}}, workspaceBusy = false;
let serviceOffline = false, pendingWrites = 0, writeGeneration = 0;
let standaloneRefreshPending = false;
function syncStatus(text='') {
  const node=document.querySelector('#sync-status');
  if(!node)return;
  node.hidden=!text;
  node.replaceChildren(document.createTextNode(text));
  if(text && !serviceOffline) {
    const button=document.createElement('button');button.textContent='重试同步';
    button.addEventListener('click',()=>api('sync/retry',{}).then(refreshWorkspace).catch(()=>{}));
    node.append(button);
  }
}

const $ = selector => document.querySelector(selector);
let store;
let ui = { page: 'projects', view: 'auto', query: '', filter: 'all', left: '', right: '', leftSnap: '', rightSnap: '', detailId: '', metric: 'auc', chart: 'delta', deltaReference: 'baseline', onlyChanges: true, evolutionCollapsed: false, graphOrientation: 'auto' };
const workspaceRoute = page => page === 'overview' || page.startsWith('task:') || (page.startsWith('group:') && isTaskGroup(page.slice(6)));
const canonicalPage = page => page === 'research' ? 'compare' : page;
function pageFromHash() {
  const requested = window.location.hash.slice(1);
  const page = canonicalPage(requested);
  if (page !== requested) window.history.replaceState(window.history.state, '', '#' + page);
  return page;
}
const validPage = page => workspaceRoute(page) || ['projects', 'experiments', 'compare', 'reproduction', 'notes', 'map'].includes(page);
let focusBeforeModal;
let renderedRoute;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');

function updateScrollChrome() {
  const topbar = $('.topbar');
  topbar?.classList.toggle('is-scrolled', window.scrollY > 0);
  $('.back-to-top')?.classList.toggle('is-visible', Boolean(topbar && window.scrollY > 360));
}

function animateWorkspaceEntry(app) {
  const route = JSON.stringify([project()?.id, ui.page]);
  const entering = route !== renderedRoute;
  renderedRoute = route;
  if (!entering || reducedMotion.matches || !(ui.page === 'projects' || ui.page === 'overview' || ui.page.startsWith('group:'))) return;
  app.querySelectorAll('.project-gallery-card, .task-tile').forEach((card, i) => {
    card.style.setProperty('--entry-delay', Math.min(i, 8) * 30 + 'ms');
    card.classList.add('card-enter');
  });
}

window.addEventListener('scroll', updateScrollChrome, { passive: true });
document.addEventListener('pointermove', event => {
  if (!finePointer.matches || reducedMotion.matches || event.pointerType === 'touch') return;
  const card = event.target.closest('.project-gallery-card, .task-tile, .experiment-card');
  if (!card) return;
  const bounds = card.getBoundingClientRect();
  card.style.setProperty('--spot-x', (event.clientX - bounds.left) + 'px');
  card.style.setProperty('--spot-y', (event.clientY - bounds.top) + 'px');
}, { passive: true });
const statusMap = {
  planned: ['计划中', 'neutral'], running: ['运行中', 'purple'], ended: ['已结束', 'green'],
  failed: ['失败', 'red'], interrupted: ['已中断', 'amber'], unknown: ['状态未知', 'neutral'],
};
const protocolNames = { dataset: '数据版本', split: '数据划分', preprocessing: '预处理', evaluation: '评估口径', selection: '模型选择', metricDefinition: '指标定义' };
const badge = (text, color = 'neutral', dot = false) => `<span class="badge ${color}">${dot ? '<i></i>' : ''}${esc(text)}</span>`;
const empty = (title, detail = '', action = '') => `<div class="empty-state">${icon('flask')}<h3>${esc(title)}</h3><p>${esc(detail)}</p>${action}</div>`;
const project = () => store.projects.find(p => p.id === store.activeProjectId) || store.projects[0];
const vById = id => project().variants.find(v => v.id === id);
const notesFor = vId => store.notes.filter(n => n.projectId === project().id && (!vId || n.variantId === vId));
const runState = v => {
  const runs = project().runs.filter(r => r.variantId === v.id);
  return runs.at(-1)?.state || 'planned';
};
const modeLabel = () => project().demo ? '演示课题' : '本地课题';

const staticMode = window.__RESEARCH_TRAIL_STATIC__ === true;
const companionKey = 'research-trail:companion:v1';
const defaultCompanionUrl = 'http://127.0.0.1:4317';
let companion = { enabled: false, url: defaultCompanionUrl, token: '' };
let companionSettings, connectionIssue = '';
const workspacePath = id => 'workspace?projectId=' + encodeURIComponent(id);
if (staticMode) {
  configureMonitorAliases([]);
  try {
    const saved = JSON.parse(localStorage.getItem(companionKey));
    if (saved && localCompanionUrl(saved.url) && /^[a-f0-9]{64}$/.test(saved.token)) {
      companion = { enabled: saved.enabled === true, url: saved.url, token: saved.token };
    }
  } catch {}
}

function localCompanionUrl(value) {
  if (typeof value !== 'string' || !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/?$/i.test(value.trim())) return '';
  try { return new URL(value.trim()).origin; } catch { return ''; }
}
function saveBridge(settings) {
  companion = settings;
  try { localStorage.setItem(companionKey, JSON.stringify(settings)); } catch {}
}
function companionStatus(issue) {
  if (connectionIssue === issue || connectionIssue === 'auth' && issue === 'offline') return;
  connectionIssue = issue;
  const rePair = issue === 'auth';
  const status = rePair ? '配对口令失效或站点已移出信任列表，请重新配对。' : '本地助手暂时离线，正在自动重连。';
  const source = store ? '当前显示上次读取的本机记录。' : '本机记录暂不可用，仍处于本机模式。';
  const settings = '<button type="button" data-action="companion-settings">打开连接设置</button>';
  const demo = '<button type="button" data-action="companion-disconnect">' + (rePair ? '' : '临时') + '切回在线演示</button>';
  const retry = '<button type="button" data-action="companion-retry">立即重试</button>';
  const actions = '<div class="bridge-actions">' + (rePair ? '' : retry) + settings + demo + '</div>';
  const node = $('#sync-status');
  if (node) {
    node.hidden = !issue || !store;
    node.innerHTML = issue && store ? '<span>' + status + source + '</span>' + actions : '';
  }
  if (issue && !store) {
    $('#app').innerHTML = '<main class="boot bridge-wait"><h1>' + status + '</h1><p>' + source + '</p>'
      + (rePair ? '' : '<p>若本机服务已运行，请确认本站仍在信任列表中。</p>') + actions + '</main>';
  }
  const indicator = $('.engine-indicator');
  if (indicator) indicator.outerHTML = modeButton();
}
const modeButton = () => {
  const [full, short] = !staticMode ? ['本地引擎', '本地引擎']
    : !companion.enabled ? ['在线演示 · 连接本地助手', '连本地']
    : connectionIssue === 'auth' ? ['本地助手 · 需重新配对', '重新配对']
    : connectionIssue ? ['本地助手暂时离线', '本地离线'] : ['已连本地助手', '已连本地'];
  return `<button type="button" class="local-indicator engine-indicator ${staticMode && companion.enabled && !connectionIssue ? 'engine-connected' : ''}"
    data-action="companion-settings" aria-label="${full}" title="${full}"><span class="engine-label-full">${full}</span><span class="engine-label-short">${short}</span></button>`;
};
async function remoteApi(settings, path, body, timeout = 8000) {
  // Restrict the token to loopback and prevent redirects from forwarding it.
  const url = localCompanionUrl(settings.url);
  if (!url) throw new Error('本地地址仅支持 127.0.0.1 或 localhost。');
  const headers = { 'X-Research-Trail-Token': settings.token };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(`${url}/api/${path}`, { method: body === undefined ? 'GET' : 'POST', headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(timeout) });
  } catch {
    const error = new Error('无法连接本地助手。请确认服务已运行，并把本站来源加入信任白名单。');
    error.bridge = 'offline';
    throw error;
  }
  const authError = response.status === 401 || response.status === 403;
  let data;
  try { data = await response.json(); } catch {
    const error = new Error('本地地址未返回可用的研迹助手响应。');
    error.status = response.status;
    error.bridge = authError ? 'auth' : 'offline';
    throw error;
  }
  if (!response.ok) {
    const error = new Error(data?.error || '本地助手请求失败。');
    error.status = response.status;
    error.bridge = authError ? 'auth' : response.status >= 500 ? 'offline' : '';
    throw error;
  }
  return data;
}

async function readCompanionWorkspace(settings, timeout) {
  const read = path => remoteApi(settings, path, undefined, timeout);
  const state = await read('state');
  if (!Array.isArray(state?.projects)) throw new Error('本地助手返回的项目数据无效。');
  const active = state.projects.find(p => p.id === state.activeProjectId) || state.projects[0];
  const [workspace, aliases] = await Promise.all([
    active ? read(workspacePath(active.id)) : {}, read('monitor/aliases'),
  ]);
  if (!Array.isArray(aliases)) throw new Error('本地助手返回的服务器列表无效。');
  return { state, aliases, monitor: workspace.monitor || { sources: {} } };
}
async function refreshMonitorAliases() {
  if (staticMode && !companion.enabled) return;
  try {
    const aliases = await api('monitor/aliases');
    if (Array.isArray(aliases)) configureMonitorAliases(aliases);
  } catch { /* Keep the last known aliases if the local engine cannot be reached. */ }
}

async function companionModal() {
  if (!staticMode) {
    companionSettings = await api('companion');
    const list = (items, removable) => items.map(origin => `<li><code>${esc(origin)}</code>${removable ?
      `<button class="text-button" data-action="companion-remove" data-origin="${esc(origin)}">移除</button>` : '<small>环境变量</small>'}</li>`).join('');
    showModal(modalHead('', '本地助手桥接设置') + `<div class="modal-body engine-modal"><p>本机地址 <code>${esc(location.origin)}</code></p>
      <div class="engine-token"><strong>配对口令</strong><code>${esc(companionSettings.token)}</code>
        <div class="row-between"><button type="button" class="button secondary" data-action="companion-copy-token">复制口令</button>
        <button type="button" class="text-button" data-action="companion-rotate">重置口令</button></div></div>
      <form id="companion-origin-form"><label>添加公网受信任站点（粘贴你的线上网页地址）<input type="url" name="origin" placeholder="https://xxx.qoder.zone" required></label>
        <button type="submit" class="button primary">添加</button><p class="form-error" role="alert"></p></form>
      <ul class="engine-origins">${list(companionSettings.allowedOrigins, true)}${list(companionSettings.envOrigins, false)}</ul></div>`);
  } else if (companion.enabled && !connectionIssue) {
    showModal(modalHead('', '已连接本地助手') + `<div class="modal-body engine-modal"><p><code>${esc(companion.url)}</code></p>
      <button type="button" class="button secondary" data-action="companion-disconnect">断开并切回在线演示</button></div>`);
  } else {
    showModal(modalHead('', companion.enabled ? '重新配对本地助手' : '连接本地助手') + `<div class="modal-body engine-modal">
      <ol><li>在本机研迹（<code>127.0.0.1:4317</code>）点右上角「本地引擎」。</li><li>把本站地址加入受信任站点。 <button type="button" class="text-button" data-action="companion-copy-origin">复制本站地址</button></li>
      <li>复制本机配对口令，粘贴到下方并点击测试连接。</li></ol>
      <form id="companion-connect-form" class="form-body"><label>本地地址<input type="url" name="url" value="${esc(companion.url)}" required></label>
        <label>配对口令<input type="password" name="token" autocomplete="off" required pattern="[a-f0-9]{64}" placeholder="粘贴本机 64 位配对口令"></label>
        <p class="form-error" role="alert"></p><button type="submit" class="button primary">测试并连接</button></form>
      ${companion.enabled ? '<button type="button" class="text-button" data-action="companion-disconnect">切回在线演示</button>' : '<button type="button" class="text-button" data-action="companion-reset-confirm">重置演示数据</button>'}</div>`);
  }
}
function acceptMode(next, monitor) {
  store = next;
  monitoring = monitor;
  Object.assign(ui, { left: '', right: '', leftSnap: '', rightSnap: '', detailId: '', experimentTabTask: '', query: '', filter: 'all', view: 'auto' });
  pendingImport = null;
  monitorSetupDefinitions = [];
  reproductionViews.clear();
  closeModal();
  render();
}
async function disconnectCompanion() {
  if (!staticMode) return;
  saveBridge({ enabled: false, url: companion.url, token: '' });
  configureMonitorAliases([]);
  companionStatus('');
  acceptMode(await browserApi('state'), { sources: {} });
}

async function api(path, body) {
  const writing = body !== undefined;
  if (writing) { pendingWrites++; writeGeneration++; }
  try {
    if (staticMode) {
      if (!companion.enabled) return await browserApi(path, body);
      const current = companion;
      try {
        const data = await remoteApi(current, path, body);
        if (current !== companion) throw new Error('连接已切换，请重新操作。');
        return data;
      } catch (error) {
        if (current === companion && error.bridge) companionStatus(error.bridge);
        throw error;
      }
    }
    const response = await fetch(`/api/${path}`, writing ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : {});
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(friendlyError(data.error || '请求失败'));
      error.status = response.status;
      throw error;
    }
    return data;
  } finally {
    if (writing) pendingWrites--;
  }
}
function toast(message, error = false) {
  if (error) message = friendlyError(message);
  const node = document.createElement('div');
  node.className = `toast ${error ? 'error' : ''}`;
  node.innerHTML = `${icon(error ? 'info' : 'check')}<span>${esc(message)}</span>`;
  $('#toast-root').append(node);
  setTimeout(() => node.remove(), 4200);
}
function setDefaults() {
  const p = project();
  if (!p) { ui.page = 'projects'; return; }
  if (ui.view === 'auto') ui.view = p.variants.length > 20 ? 'list' : 'route';
  if (!p.variants.some(v => v.id === ui.left)) ui.left = p.baselineId || p.variants[0]?.id;
  const defaultRight = p.variants.find(v => v.id === 'pretrain' && v.id !== ui.left)?.id
    || p.variants.find(v => v.parentId === ui.left && v.id !== ui.left)?.id
    || p.variants.find(v => v.id !== ui.left)?.id || ui.left;
  if (!p.variants.some(v => v.id === ui.right && v.id !== ui.left)) ui.right = defaultRight;
  for (const side of ['left', 'right']) {
    const snapshotKey = side + 'Snap';
    if (ui[snapshotKey] && !p.snapshots.some(s => s.id === ui[snapshotKey] && s.variantId === ui[side])) ui[snapshotKey] = '';
  }
}
const themeKey = 'research-trail:theme:v1';
const currentTheme = () => document.documentElement?.dataset?.theme === 'purple-dark' ? 'purple-dark' : 'blue-light';
function applyTheme(theme) {
  const next = theme === 'purple-dark' ? 'purple-dark' : 'blue-light';
  if (document.documentElement?.dataset) {
    if (next === 'purple-dark') document.documentElement.dataset.theme = 'purple-dark';
    else delete document.documentElement.dataset.theme;
  }
  document.querySelector?.('meta[name="theme-color"]')?.setAttribute('content', next === 'purple-dark' ? '#222226' : '#eff5fe');
  try { localStorage.setItem(themeKey, next); } catch {}
}
try {
  if (localStorage.getItem(themeKey) === 'purple-dark') applyTheme('purple-dark');
} catch {}

function shell() {
  const p = project();
  if (!p) return `<div class="app-main empty-projects"><header class="topbar">研迹${modeButton()}</header><main id="main-content">${projectsPage()}</main></div>`;
  if (ui.page === 'map') return fullMap(p);
  const count = notesFor().filter(n => n.type === 'question').length;
  const theme = currentTheme();
  return `<aside class="sidebar" aria-label="工作台侧栏">
    <a class="brand" href="#projects" aria-label="我的项目首页"><span class="brand-mark"><b></b><b></b><b></b></span><span>研迹<span class="brand-en">RESEARCH TRAIL</span></span></a>
    <button class="project-switch" data-action="projects"><span class="project-avatar">${icon('flask')}</span><span><strong>${esc(p.name)}</strong><small>${esc(projectCounts(p))}</small></span>${icon('down')}</button>
    <nav aria-label="主导航">
      ${nav('projects', 'folder', '我的项目', '')}
      ${nav('overview', 'grid', '任务工作台', '')}
      ${nav('experiments', 'flask', '实验方案', recordsOnlyProject(p)?p.runs.length:p.variants.length)}
      ${nav('compare', 'compare', '方案对比', '')}
      ${nav('reproduction', 'paper', '论文复现', reproductionPapers(p).length || '')}
      ${nav('notes', 'note', '研究笔记', count || '')}
    </nav>
    <div class="sidebar-bottom">
      <button class="help-link" data-action="help">${icon('book')}使用指南<span>↗</span></button>
    </div>
  </aside>
  <div class="app-main${ui.page === 'reproduction' ? ' reproduction-main' : ''}">
    <header class="topbar"><div class="breadcrumb"><a class="breadcrumb-home" href="#projects">我的项目</a>${icon('chevron')}<button class="breadcrumb-project" data-action="projects"><span>${esc(p.name)}</span>${icon('down')}</button><button class="icon-button" data-action="rename-project" data-id="${esc(p.id)}" aria-label="重命名项目" title="重命名项目">${icon('note')}</button>${p.demo ? badge('演示数据', 'amber') : ''}</div>
      <div class="topbar-right">${modeButton()}<button type="button" class="icon-button theme-toggle" data-action="set-theme" data-theme="${theme === 'purple-dark' ? 'blue-light' : 'purple-dark'}" aria-label="${theme === 'purple-dark' ? '切换为蓝白主题' : '切换为紫黑主题'}" title="${theme === 'purple-dark' ? '切换为蓝白主题' : '切换为紫黑主题'}">${icon(theme === 'purple-dark' ? 'sun' : 'moon')}</button><button class="icon-button" data-action="help" aria-label="打开使用指南">${icon('info')}</button></div>
    </header>
    <main id="main-content"${workspaceRoute(ui.page)?' class="workspace-content"':ui.page === 'compare'?' class="compare-content"':ui.page === 'reproduction'?' class="reproduction-content"':''}>
      ${ui.page === 'projects' ? projectsPage() : ui.page === 'overview' ? workspaceHome(p, monitoring) : ui.page.startsWith('group:') ? taskGroupPage(p, ui.page.slice(6), monitoring) : ui.page.startsWith('task:') ? subtaskPage(p, ui.page.slice(5), monitoring, {tab:ui.experimentTab,order:ui.archiveOrder}) : ui.page === 'experiments' ? experiments() : ui.page === 'compare' ? comparePage() : ui.page === 'reproduction' ? renderReproduction(p, reproductionView()) : notesPage()}
    </main>
  </div>`;
}
function nav(page, ico, name, count) {
  return `<a href="#${page}" title="${esc(name)}" aria-label="${esc(name)}${count !== '' ? ` ${count}` : ''}" class="nav-item ${(page === 'overview' ? workspaceRoute(ui.page) : ui.page === page) ? 'active' : ''}">${icon(ico)}<span>${name}</span>${count !== '' ? `<em>${count}</em>` : ''}</a>`;
}
function heading(eyebrow, title, subtitle, buttons = '') {
  return `<section class="page-heading"><h1>${title}</h1>${buttons ? `<div class="heading-actions">${buttons}</div>` : ''}</section>`;
}
function experimentSummary(p) {
  const complete = p.variants.filter(v => {
    const s = latestSnapshot(p, v.id);
    return s && s.folds.length === s.expectedFolds;
  }).length;
  const running = p.runs.filter(r => r.state === 'running').length;
  const questions = notesFor().filter(n => n.type === 'question').length;
  const question = p.variants.find(v => v.question)?.question;
  const hypothesis = p.variants.find(v => v.hypothesis)?.hypothesis;
  const counts = [[p.variants.length, '方案'], [complete, '结果完整'], [running, '运行中'], [questions, '待验证问题']];
  return `<section class="panel experiment-overview" aria-label="课题概览">
    <ul class="experiment-counts">${counts.map(([count, label]) => `<li><strong>${count}</strong> ${label}</li>`).join('')}</ul>
    ${question || hypothesis ? `<details><summary>研究问题与假设 ${icon('chevron')}</summary><dl>
      ${question ? `<div><dt>研究问题</dt><dd>${esc(question)}</dd></div>` : ''}
      ${hypothesis ? `<div><dt>实验假设</dt><dd>${esc(hypothesis)}</dd></div>` : ''}
    </dl></details>` : ''}</section>`;
}
function fullMap(p) {
  return `<main class="map-page" aria-label="方案演化画布"><header class="map-header"><a href="#compare" class="map-back" data-action="navigate" data-page="compare">${icon('chevron')}返回</a><strong>${icon('route')}${esc(p.name)} · 研究路线</strong><label class="map-locator" ${ui.view === 'list' ? 'hidden' : ''}>定位方案<select data-locate aria-label="定位方案">${p.variants.map(v => `<option value="${esc(v.id)}" ${v.id === p.baselineId ? 'selected' : ''}>${esc(v.code)} · ${esc(v.name)}</option>`).join('')}</select></label></header>${renderEvolution(p, ui)}<footer class="map-footer">${p.variants.length} 个方案</footer></main>`;
}
function filteredVariants() {
  return project().variants.filter(v => {
    const match = `${v.name} ${v.code} ${v.summary} ${v.category}`.toLowerCase().includes(ui.query.toLowerCase());
    if (!match) return false;
    const s = latestSnapshot(project(), v.id);
    return ui.filter === 'all' || ui.filter === 'complete' && s && s.folds.length === s.expectedFolds
      || ui.filter === 'partial' && s && s.folds.length < s.expectedFolds
      || ui.filter === 'baseline' && v.id === project().baselineId;
  });
}
function experiments() {
  return `${heading('', recordsOnlyProject(project())?'历史运行记录':'实验方案', '',
    `<button class="button secondary" data-action="template">${icon('download')}下载模板</button><button class="button primary" data-action="import">${icon('plus')}导入实验</button>`)}
    ${experimentSummary(project())}<section class="panel experiments-panel"><div class="table-toolbar"><div class="filter-tabs">${[['all', '全部方案'], ['complete', '结果完整'], ['partial', '部分结果'], ['baseline', '当前基准']].map(([key, label]) => `<button class="${ui.filter === key ? 'active' : ''}" data-action="filter" data-filter="${key}">${label}</button>`).join('')}</div><label class="search">${icon('search')}<input id="experiment-search" placeholder="搜索方案、编号或改动…" value="${esc(ui.query)}" aria-label="搜索方案"><kbd>/</kbd></label></div>
    <div id="variant-results">${variantTable(filteredVariants())}</div></section>`;
}
function variantTable(variants) {
  if (!variants.length) return empty('没有匹配的方案', '试试其他关键词，或导入新的实验。');
  variants = variants.slice().sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  const p=project(),rule=headlineMetric(p);
  return `<p class="horizontal-scroll-hint">左右滑动查看完整方案表</p><div class="table-scroll" role="region" aria-label="实验方案表" tabindex="0"><table class="variant-table"><thead><tr><th>实验方案</th><th>本次变化</th><th>结果范围</th><th>${esc(rule.label)}</th><th>运行记录</th><th></th></tr></thead><tbody>${variants.map(v => {
    const s = latestSnapshot(p, v.id), runs = p.runs.filter(r => r.variantId === v.id);
    return `<tr><td><button class="table-variant" data-action="detail" data-id="${esc(v.id)}"><span class="variant-symbol">${icon('flask')}</span><span><strong>${esc(v.name)}</strong><small>${esc(v.code)} ${v.id === p.baselineId ? '· 当前基准' : ''}</small></span></button></td><td class="change-cell">${esc(v.summary || '变化尚未记录')}</td><td>${badge(completeness(s), !s ? 'neutral' : s.folds.length === s.expectedFolds ? 'green' : 'amber', true)}</td><td class="mono">${esc(snapshotMetric(s,rule))}</td><td>${runs.length} 次<span class="run-suffix">${runs.filter(r => r.state === 'failed').length ? ` · ${runs.filter(r => r.state === 'failed').length} 次失败` : ''}</span></td><td><button class="text-button" data-action="compare-with" data-id="${esc(v.id)}">对比 ${icon('arrow')}</button></td></tr>`;
  }).join('')}</tbody></table></div>`;
}
function comparePage() {
  const p = project();
  if (p.variants.length < 2) return `${heading('', '方案对比', '')}${empty('至少需要两个方案', '', '<button class="button primary" data-action="import">导入实验</button>')}`;
  const c = comparison(p, ui.left, ui.right, ui.leftSnap, ui.rightSnap);
  const rows=comparisonMetricRows(p,c);
  const chartRules = foldChartRules(p, c);
  const chartRule = chartRules.find(rule => rule.key === ui.metric) || chartRules[0];
  const conditionsAligned = c.aligned && c.metricComparable;
  const trend = ui.chart === 'trend' ? evolutionTrend(p, c, ui.metric) : null;
  const selectableRules = trend?.rules || (ui.chart === 'delta' ? chartRules : []);
  const shownRule = trend?.rule || chartRule;
  const rowTitle=m=>[m.rule.label,p.metricProfile?metricAggregations[m.rule.aggregation]:'',m.scope].filter(Boolean).join(' · ');
  const value=(m,stat)=>esc(comparisonMetricText(m.rule,stat?.mean,false,stat?.unit));
  const delta=m=>esc(comparisonMetricText(m.rule,m.delta,true,m.deltaUnit));
  const formatted=(m,stat)=>value(m,stat)+
    (Number.isFinite(stat?.sd)?' ± '+esc(comparisonMetricText(m.rule,stat.sd)):'');
  return `${heading('', '方案对比', '',
    `<button class="button secondary" data-action="export">${icon('download')}导出对比</button><button class="button primary" data-action="add-note">${icon('note')}记录判断</button>`)}
    <div class="comparison-workbench ${ui.evolutionCollapsed ? 'evolution-collapsed' : ''}">
    <aside class="panel compare-evolution" aria-labelledby="compare-evolution-heading"><div class="comparison-panel-head"><h2 id="compare-evolution-heading">方案演化</h2><div class="evolution-head-actions"><button class="text-button" data-action="navigate" data-page="map">全屏放大 ↗</button><button class="text-button" data-action="toggle-evolution" aria-expanded="${!ui.evolutionCollapsed}">${ui.evolutionCollapsed ? '展开演化' : '折叠'}</button></div></div>
    ${ui.evolutionCollapsed ? '' : renderEvolution(p, ui)}</aside>
    <div class="compare-right">
    <section class="compare-selector panel">
      ${selector('left', 'A · 对照', c.left, c.a)}
      <button class="swap-button" data-action="swap" aria-label="交换两个方案">${icon('compare')}</button>
      ${selector('right', 'B · 实验', c.right, c.b)}
    </section>
    ${protocolPanel(c)}
    <section class="panel results-panel"><div class="panel-head"><h3>${icon('grid')}结果</h3></div>
      <div class="metric-cards">${rows.filter(m => m.left || m.right).slice(0,4).map(m => {
        const selectable = selectableRules.some(rule => rule.key === m.metric);
        const selected = selectable && shownRule?.key === m.metric;
        const scope = [rowTitle(m), m.rule.definition, m.right?.aggregation || m.left?.aggregation].filter(Boolean).join(' · ');
        const tone = conditionsAligned ? deltaTone(m.metric, m.delta) : 'neutral';
        const content = `<div><b>${esc(m.rule.label)}${p.metricProfile ? ` <small>${esc({ pooled: '合并', fold_mean: '逐折', overall: '总体' }[m.rule.aggregation] || '')}</small>` : ''}</b><span class="metric-help" aria-label="${esc(scope)}">ⓘ</span></div><strong>${value(m,m.right)}</strong><span class="badge evolution-delta ${tone}">${delta(m)}</span><small>对照 ${value(m,m.left)}</small>`;
        return selectable ? `<button class="metric-card ${selected ? 'active' : ''}" title="${esc(scope)}" aria-pressed="${selected}" data-action="metric" data-metric="${esc(m.metric)}">${content}</button>` : `<div class="metric-card" title="${esc(scope)}" tabindex="0">${content}</div>`;
      }).join('')}</div>
      ${comparisonCharts(c, rows, chartRules, chartRule, trend)}
      <details class="full-metrics"><summary>全部指标与来源 ${icon('down')}</summary><div class="table-scroll"><table><thead><tr><th>指标</th><th>A 对照 · ${esc(c.left.code)}</th><th>B 实验 · ${esc(c.right.code)}</th><th>差值</th><th>纳入折</th></tr></thead><tbody>${rows.map(m=>`<tr><td>${esc(rowTitle(m))}</td><td class="mono">${formatted(m,m.left)}${m.left?.aggregation?`<small>${esc(m.left.aggregation)}</small>`:''}</td><td class="mono">${formatted(m,m.right)}${m.right?.aggregation?`<small>${esc(m.right.aggregation)}</small>`:''}</td><td class="mono">${delta(m)}</td><td>${m.foldIds.map(esc).join('、') || '无'}</td></tr>`).join('')}</tbody></table></div><div class="source-pair">${snapshotSource(c.a)}${snapshotSource(c.b)}</div></details>
      ${resultImages(c)}
    </section>
    <section class="panel algorithm-panel"><div class="panel-head"><h3>${icon('route')}方案变化</h3></div>
      <div class="flow-comparison">${flowRow(c.left, false)}${flowRow(c.right, true)}</div>
      <div class="changes-section">${configDiff(c.left, c.right)}</div>
      <details class="change-details"><summary>变更说明与来源 ${icon('down')}</summary>
      ${c.right.parentId === c.left.id ? `<div class="recorded-changes">${c.right.changes.map(ch => `<div class="change-record"><span>${esc(ch.area)}</span><div><strong>${esc(ch.before || '未知')} ${icon('arrow')} ${esc(ch.after || '未知')}</strong><p>${esc(ch.reason)}</p><small>${icon('file')}${esc(ch.evidence || '证据待核实')} ${badge(ch.kind === 'explanation' ? 'AI 解释 · 待验证' : ch.kind === 'confirmed' ? '研究者确认' : '文件记录')}</small></div></div>`).join('')}</div>` : `<div class="info-strip">${icon('info')}两套方案可并排核对流程与配置。变更记录随各自的父方案保存。</div>`}
      <div class="code-details">${c.right.parentId === c.left.id ? codeDiff(c.right) : `<p class="muted pad">请在方案详情中查看各自的代码记录。</p>`}</div></details>
    </section>
    ${notesFor(c.right.id).length ? `<section class="panel interpretation-panel"><div class="panel-head"><h3>${icon('note')}研究笔记</h3></div>${notesFor(c.right.id).slice().reverse().map(noteCard).join('')}</section>` : ''}</div></div>`;
}
function protocolPanel(c) {
  const coreAligned = c.aligned && c.metricComparable;
  const same = c.checks.filter(check => check.status === 'same');
  const different = c.checks.filter(check => check.status === 'different');
  const unknown = c.checks.filter(check => check.status === 'unknown');
  const flagged = [...different, ...unknown];
  const status = !coreAligned ? '条件未对齐' : !c.a || !c.b ? '结果尚不齐全' : c.common.length ? `共同 ${c.common.length} 折` : '无共同折';
  const statusBadge = check => badge(check.status === 'same' ? '一致' : check.status === 'different' ? '不同' : '未知',
    check.status === 'same' ? 'green' : 'amber');
  const sourceValue = value => `<span class="protocol-source" title="${esc(value || '未记录')}">${esc(value || '未记录')}</span>`;
  return `<details class="panel protocol-panel ${flagged.length ? 'conditions-warning' : ''}" id="protocol-details">
    <summary><span>比较条件</span><span>${badge(status, !flagged.length && c.a && c.b ? 'purple' : 'amber')}${different.length ? ` · ${different.length} 项不同` : ''}${unknown.length ? ` · ${unknown.length} 项未知` : ''}</span>${icon('down')}</summary>
    <div class="protocol-body">
      ${same.length ? `<ul class="protocol-matches" aria-label="一致条件">${same.map(check =>
        `<li title="${esc(check.left)}"><b aria-hidden="true">✓</b> ${protocolNames[check.key]}</li>`).join('')}</ul>` : ''}
      ${flagged.length ? `<ul class="protocol-flags" aria-label="条件差异">${flagged.map(check =>
        `<li><strong>${protocolNames[check.key]}</strong><span class="protocol-pair">${sourceValue(check.left)}<span aria-hidden="true">→</span>${sourceValue(check.right)}</span>${statusBadge(check)}</li>`).join('')}</ul>` : ''}
      <details class="protocol-raw"><summary>查看完整核验原文 ${icon('chevron')}</summary>
        <div class="table-scroll"><table class="protocol-table"><thead><tr><th>条件</th><th>A 对照 · ${esc(c.left.code)}</th><th>B 实验 · ${esc(c.right.code)}</th><th>状态</th></tr></thead>
          <tbody>${[...flagged, ...same].map(check => `<tr><td>${protocolNames[check.key]}</td><td>${esc(check.left || '未记录')}</td><td>${esc(check.right || '未记录')}</td><td>${statusBadge(check)}</td></tr>`).join('')}</tbody></table></div>
      </details>
    </div>
  </details>`;
}

function comparisonCharts(c, rows, chartRules, chartRule, trend) {
  const rules = ui.chart === 'trend' ? trend.rules : chartRules;
  const selected = ui.chart === 'trend' ? trend.rule : chartRule;
  const selector = ui.chart !== 'panorama' && rules.length ? `<label>选择指标 <select id="fold-metric">${rules.map(rule =>
    `<option value="${esc(rule.key)}" ${rule.key === selected?.key ? 'selected' : ''}>${esc(rule.label)}</option>`).join('')}</select></label>` : '';
  const tabs = Object.entries(chartModes).map(([mode, label]) =>
    `<button data-action="fold-mode" data-mode="${mode}" aria-pressed="${ui.chart === mode}">${label}</button>`).join('');
  const plot = ui.chart === 'panorama' ? renderPanorama(c, rows) : ui.chart === 'trend' ? renderTrend(trend) : renderFoldChart(c, chartRule);
  return `<div class="fold-chart"><div class="fold-controls"><div class="evolution-tabs" role="group" aria-label="比较图表">${tabs}</div>${selector}</div>${plot}</div>`;
}

function selector(side, label, variant, snap) {
  const p = project();
  return `<div class="selector-side"><label class="mini-label">${label}</label><div class="variant-select"><span class="variant-symbol">${icon(side === 'left' ? 'star' : 'flask')}</span><select id="${side}-variant" aria-label="${label}">${p.variants.slice().sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '')).map(v => `<option value="${esc(v.id)}" ${v.id === variant.id ? 'selected' : ''}>${esc(v.code)} · ${esc(v.name)}</option>`).join('')}</select>${icon('down')}</div><div class="snapshot-select">${icon('clock')}<select id="${side}-snapshot" aria-label="${label}的结果快照">${p.snapshots.filter(s => s.variantId === variant.id).length ? p.snapshots.filter(s => s.variantId === variant.id).map(s => `<option value="${esc(s.id)}" ${snap?.id === s.id ? 'selected' : ''}>${esc(s.label || '结果快照')} · ${completeness(s)} · ${fmtTime(s.createdAt)}</option>`).join('') : '<option value="">暂无结果快照</option>'}</select></div></div>`;
}
function flowRow(v, highlight) {
  return `<div class="flow-row"><span class="flow-code">${esc(v.code)}</span><div class="flow-nodes">${v.flow.length ? v.flow.map((f, n) => `${n ? icon('arrow', 'flow-arrow') : ''}<span class="flow-chip ${highlight && f.changed ? 'changed' : ''}">${highlight && f.changed ? icon('plus') : ''}${esc(f.label)}</span>`).join('') : '<span class="muted">流程尚未记录</span>'}</div></div>`;
}
function configDiff(a, b) {
  const { algorithm, runtime, metadata } = splitConfigDiff(a.config, b.config);
  const chips = changes => `<div class="config-chips">${changes.map(({ key, before, after }) =>
    `<span class="config-chip"><b title="${esc(key)}">${esc(configLabel(key))}</b>${configValueHtml(before, key)} → ${configValueHtml(after, key)}</span>`).join('')}</div>`;
  const extras = (label, changes) => changes.length
    ? `<details class="config-runtime-details"><summary>${label} · ${changes.length} 项</summary>${chips(changes)}</details>` : '';
  return `${algorithm.length ? `<div class="config-changes"><h4>算法配置差异</h4>${chips(algorithm)}</div>` : '<small>算法配置无差异</small>'}
    ${extras('环境与路径差异', runtime)}${extras('记录元信息差异', metadata)}`;
}
function codeDiff(v) {
  if (!v.codeDiff.length) return '<p class="muted pad">未导入代码差异。请在证据中提供运行时快照，或使用导入模板中的 codeDiff 字段。</p>';
  return v.codeDiff.map(d => `<div class="diff-file"><div>${icon('file')}${esc(d.file)}${project().demo ? badge('演示伪代码', 'amber') : ''}</div><pre>${d.lines.map(l => `<span class="diff-line ${l.type}"><b>${l.type === 'add' ? '+' : l.type === 'remove' ? '−' : ' '}</b>${esc(l.text)}</span>`).join('')}</pre></div>`).join('');
}
function snapshotSource(s) {
  return `<div><strong>${esc(s?.label || '暂无快照')}</strong><p class="path">${esc(s?.sourcePath || '来源未记录')}</p><small>${esc(s?.verificationNote || '未核验')}<br>原聚合记录：${esc(s?.aggregation || '未知')}</small></div>`;
}
function resultImages(c) {
  if (!(c.a?.images?.length || c.b?.images?.length)) return '';
  return `<div class="result-images"><h4>导入的结果图</h4><div class="result-image-columns">${[c.a, c.b].map((s, i) => `<div><span class="mini-label">${esc(i === 0 ? c.left.code : c.right.code)} · ${esc(s?.label || '无快照')}</span>${s?.images?.length ? s.images.map((im, n) => `<button class="result-image-card" data-action="image" data-id="${esc(s.id)}" data-index="${n}">${im.dataUrl ? `<img src="${esc(im.dataUrl)}" alt="${esc(im.title)}" loading="lazy">` : '<span class="image-unavailable">图片内容未导入</span>'}<strong>${esc(im.title)}</strong><small>${esc(im.caption || im.sourcePath || '说明未记录')}</small></button>`).join('') : '<p class="muted">该快照没有导入图片。</p>'}</div>`).join('')}</div></div>`;
}
function imageModal(snapshotId, index) {
  const snapshot = project().snapshots.find(s => s.id === snapshotId);
  const image = snapshot?.images?.[index];
  if (!image) return;
  showModal(`${modalHead('RESULT ARTIFACT', esc(image.title), esc(`${snapshot.label} · ${completeness(snapshot)}`))}
    <div class="modal-body"><p class="path">${esc(image.sourcePath || image.fileName || '来源路径未记录')}</p>${image.dataUrl ? `<img class="result-image-full" src="${esc(image.dataUrl)}" alt="${esc(image.title)}">` : empty('图片内容未导入', '重新导入实验包时一并选择对应图片。')}<p class="muted">${esc(image.caption || '未记录图像解释。产品不自动推断图中结论。')}</p></div><div class="modal-footer"><button class="button secondary" data-action="close">关闭</button></div>`);
}
function notesPage() {
  return `${heading('', '研究笔记', '',
    '<button class="button primary" data-action="add-note">'+icon('plus')+'写一条笔记</button>')}
    <section class="notes-feed">${notesFor().length ? notesFor().slice().reverse().map(noteCard).join('') : empty('暂无笔记')}</section>`;
}
function noteCard(n) {
  const typeName = { observation: '实验观察', question: '待验证问题', decision: '研究决定' }[n.type] || '研究笔记';
  return `<article class="note-card"><div class="note-head">${badge(typeName, n.type === 'question' ? 'amber' : n.type === 'decision' ? 'green' : 'purple')}<time>${fmtTime(n.createdAt)}</time></div><p>${esc(n.body).replaceAll('\n', '<br>')}</p><div class="note-meta"><button class="note-variant" data-action="detail" data-id="${esc(n.variantId)}">${icon('flask')}${esc(vById(n.variantId)?.name || n.variantId)}</button><span>${icon('file')}${n.snapshotIds.length} 份依据快照${n.revisesId ? ' · 修订记录' : ''}</span><button class="text-button" data-action="revise-note" data-id="${esc(n.id)}">修订</button></div>${n.snapshotIds.length ? `<details class="note-snapshots"><summary>查看依据快照</summary>${n.snapshotIds.map(id => { const s = project().snapshots.find(s => s.id === id); return `<div class="path">${esc(s ? `${s.id} · ${s.label} · ${completeness(s)}` : `${id} · 来源不可用`)}</div>`; }).join('')}</details>` : ''}</article>`;
}

function render() {
  setDefaults();
  if(ui.page.startsWith('task:')) {
    const id=ui.page.slice(5),key=project().id+'/'+id;
    if(ui.experimentTabTask!==key) {
      const task=project().subtasks?.find(t=>t.id===id);
      const progress=task?taskProgress(task,monitoring?.sources || {},project().runs):null;
      ui.experimentTab=progress?.unread.length?'new':progress?.active.length?'active':progress?.archived.length?'archive':'records';
      ui.experimentTabTask=key;
    }
  }
  const active = document.activeElement;
  const app = $('#app');
  const keepFocus = active?.closest('.comparison-workbench, .evolution-view, .rp-page');
  const oldTree = $('.evolution-table-scroll');
  const oldProtocol = $('#protocol-details')?.open;
  app.innerHTML = shell();
  updateScrollChrome();
  animateWorkspaceEntry(app);
  document.querySelectorAll('.graph-viewport').forEach(attachGraph);
  document.querySelectorAll('.fold-chart').forEach(attachFoldChart);
  const tree = $('.evolution-table-scroll');
  if (oldTree && tree) { tree.scrollLeft = oldTree.scrollLeft; tree.scrollTop = oldTree.scrollTop; }
  const protocol = $('#protocol-details');
  if (oldProtocol && protocol) protocol.open = true;
  if (keepFocus) {
    const target = active.id ? document.getElementById(active.id) : [...app.querySelectorAll('button[data-action]')].find(button =>
      button.className.split(' ')[0] === active.className.split(' ')[0] && Object.keys(active.dataset).length &&
      Object.entries(active.dataset).every(([key, value]) => key === 'reproGroupOpen' || button.dataset[key] === value));
    target?.focus({ preventScroll: true });
  }
  if (standaloneRefreshPending) queueMicrotask(refreshStandalone);
}
function navigate(page) {
  closeModal();
  ui.page = canonicalPage(page);
  window.location.hash = ui.page;
  render();
  window.scrollTo(0, 0);
}
function showModal(content, drawer = false, label = '') {
  focusBeforeModal = document.activeElement;
  $('#modal-root').innerHTML = `<div class="modal-backdrop ${drawer ? 'drawer-backdrop' : ''}"><section class="${drawer ? 'drawer' : 'modal'}" role="dialog" aria-modal="true" aria-label="${esc(label || (drawer ? '方案详情' : '操作窗口'))}" tabindex="-1">${content}</section></div>`;
  document.body.classList.add('modal-open');
  $('#modal-root').querySelector('[autofocus], input, select, textarea, button')?.focus();
}
function closeModal() {
  $('#modal-root').innerHTML = '';
  document.body.classList.remove('modal-open');
  if (focusBeforeModal?.isConnected) focusBeforeModal.focus();
  if (standaloneRefreshPending) queueMicrotask(refreshStandalone);
}
const modalHead = (eyebrow, title, subtitle = '') => `<div class="modal-head"><div><h2>${title}</h2>${subtitle ? `<p>${subtitle}</p>` : ''}</div><button class="icon-button" data-action="close" aria-label="关闭">${icon('x')}</button></div>`;
function detail(id) {
  const p = project(), v = vById(id);
  if (!v) return;
  ui.detailId = id;
  const runs = p.runs.filter(r => r.variantId === id), snaps = p.snapshots.filter(s => s.variantId === id);
  const parent = vById(v.parentId);
  const rule = headlineMetric(p);
  const notes = notesFor(id);
  showModal(`${modalHead(v.code + ' · 方案详情', esc(v.name), esc(v.summary))}
    <div class="drawer-body">${p.demo ? '<div class="detail-demo">演示记录 · 内容与路径均为虚构</div>' : ''}
      <div class="detail-top-badges">${badge(v.category, 'purple')}${id === p.baselineId ? badge('当前基准', 'green') : ''}${badge(completeness(latestSnapshot(p, id)), 'neutral')}</div>
      ${v.question || v.hypothesis ? `<div class="detail-section"><h3>${v.question ? '研究问题' : '实验假设'}</h3>
        ${v.question ? `<p>${esc(v.question)}</p>` : ''}${v.hypothesis ? `<p>${v.question ? '假设 · ' : ''}${esc(v.hypothesis)}</p>` : ''}</div>` : ''}
      <div class="detail-section"><div class="row-between"><h3>方案来源</h3><button class="text-button" data-action="edit-parent" data-id="${esc(id)}">确认 / 修改</button></div><p>${parent ? `${esc(parent.code)} · ${esc(parent.name)} ${icon('arrow')} ${esc(v.code)}` : '未指定父方案；可能是基线或来源待确认。'}</p></div>
      ${v.flow.length || v.changes.length ? `<div class="detail-section"><h3>流程与改动</h3>${v.flow.length ? flowRow(v, true) : ''}
        ${v.changes.map(ch => `<div class="detail-change"><b>${esc(ch.area)}</b><p>${esc(ch.before || '未知')} → ${esc(ch.after || '未知')}</p>${ch.evidence ? `<small>${esc(ch.evidence)}</small>` : ''}</div>`).join('')}</div>` : ''}
      <div class="detail-section"><h3>结果快照 <span>${snaps.length}</span></h3>${snaps.length ? snaps.map(s => `<div class="snapshot-card"><div><strong>${esc(s.label || s.id)}</strong>${badge(completeness(s), s.folds.length === s.expectedFolds ? 'green' : 'amber')}</div><p>${esc(rule.label)} <b class="mono">${esc(snapshotMetric(s,rule))}</b><span>${fmtTime(s.createdAt)}</span></p><small>${esc(s.verificationNote || '未核验')}</small></div>`).join('') : '<p class="muted">暂无结果快照。</p>'}</div>
      ${runs.length ? `<div class="detail-section"><h3>运行尝试 <span>${runs.length}</span></h3>${runs.map(runCard).join('')}</div>` : ''}
      ${v.evidence.length ? `<div class="detail-section"><h3>实现证据</h3>${v.evidence.map((e, n) => `<button class="evidence-row" data-action="evidence" data-id="${esc(id)}" data-index="${n}">${icon(e.kind === 'code' ? 'code' : 'file')}<span><strong>${esc(e.name)}</strong><small class="path">${esc(e.path || '路径未记录')}</small></span>${icon('chevron')}</button>`).join('')}</div>` : ''}
      ${notes.length ? `<div class="detail-section"><h3>研究笔记</h3>${notes.toReversed().map(noteCard).join('')}</div>` : ''}
    </div><div class="drawer-footer"><button class="button secondary" data-action="edit-variant" data-id="${esc(id)}">${icon('note')}编辑名称</button><button class="button secondary" data-action="baseline" data-id="${esc(id)}">${icon('star')}设为基准</button><button class="button primary" data-action="compare-with" data-id="${esc(id)}">${icon('compare')}对比此方案</button></div>`, true);
}
function editVariantModal(id) {
  const v = vById(id);
  if (!v) return;
  showModal(`${modalHead(v.code, '编辑方案')}
    <form id="variant-edit-form" data-id="${esc(id)}"><div class="modal-body form-body">
      <label>方案名称<input name="name" value="${esc(v.name)}" placeholder="例如：固定划分并改成分层采样" maxlength="200" required autofocus></label>
      <label>本次变化<textarea name="summary" rows="4" maxlength="12000" placeholder="记录相对上一版本改了什么">${esc(v.summary)}</textarea></label>
      <label>来源方案<select name="parentId"><option value="">未指定</option>${project().variants.filter(x => x.id !== id).map(x => `<option value="${esc(x.id)}" ${x.id === v.parentId ? 'selected' : ''}>${esc(x.code)} · ${esc(x.name)}</option>`).join('')}</select></label>
      <p id="variant-edit-error" class="form-error" role="alert"></p></div><div class="modal-footer"><button class="button secondary" type="button" data-action="detail" data-id="${esc(id)}">查看记录</button><button class="button primary" type="submit">保存</button></div></form>`);
}
function runCard(r) {
  const [label, color] = statusMap[r.state];
  return `<details class="run-card"><summary><span class="run-state-icon ${color}">${icon(r.state === 'failed' ? 'x' : r.state === 'running' ? 'clock' : 'check')}</span><span><strong>${esc(r.name)}</strong><small>${esc(r.gpu || 'GPU 未知')} · ${fmtTime(r.checkedAt)}</small></span>${badge(label, color)}${icon('down')}</summary><div class="run-detail">${r.reason ? `<p class="run-reason">${esc(r.reason)}</p>` : ''}
    <dl><dt>运行 ID</dt><dd>${esc(r.id)}</dd><dt>目录</dt><dd class="path">${esc(r.path || '未知')}</dd><dt>运行记录</dt><dd class="path">${esc(r.recordPath || '未知')}</dd><dt>服务器</dt><dd>${esc(r.server || '未知')}</dd><dt>代码版本</dt><dd>${esc(r.codeVersion || '未知')}</dd><dt>环境</dt><dd>${esc(r.environment || '未知')}</dd><dt>种子 / 退出码</dt><dd>${esc(r.seed ?? '未知')} / ${esc(r.exitCode ?? '未知')}</dd><dt>开始 / 结束</dt><dd>${fmtTime(r.startedAt)} / ${r.endedAt ? fmtTime(r.endedAt) : '未记录'}</dd>${r.parentRunId ? `<dt>接续来源</dt><dd>${esc(r.parentRunId)}</dd>` : ''}</dl>
    <pre class="command">${esc(r.command || '命令未记录')}</pre>${r.foldSources.length ? `<h4>每折结果来源</h4>${r.foldSources.map(f => `<div class="fold-source"><span>第 ${esc(f.fold)} 折</span>${badge(f.reused ? '复用历史' : '本次运行', f.reused ? 'amber' : 'green')}<code>${esc(f.runId || '来源未知')}</code><p class="path">${esc(f.path)}</p></div>`).join('')}` : ''}${r.events.length ? `<h4>运行事件</h4>${r.events.map(e => `<p class="run-event"><time>${fmtTime(e.time)}</time>${esc(friendlyError(e))}</p>`).join('')}` : ''}</div></details>`;
}
function evidence(id, index) {
  const e = vById(id)?.evidence[index];
  if (!e) return;
  showModal(`${modalHead('', esc(e.name))}<div class="modal-body"><div class="evidence-path path">${esc(e.path || '路径未记录')}</div>${e.fingerprint ? `<p class="muted">${esc(e.fingerprint)}</p>` : ''}${e.content ? `<pre class="evidence-content">${esc(e.content)}</pre>` : empty('未包含内容快照')}</div><div class="modal-footer"><button class="button secondary" data-action="detail" data-id="${esc(id)}">返回方案</button><button class="button primary" data-action="copy-path" data-path="${esc(e.path)}">${icon('copy')}复制来源路径</button></div>`);
}
function addNote(revisesId = '') {
  const previous = store.notes.find(n => n.id === revisesId);
  const selected = previous?.variantId || (ui.page === 'compare' ? ui.right : ui.detailId || project().baselineId);
  const snapshots = previous?.snapshotIds || (ui.page === 'compare'
    ? [ui.leftSnap || latestSnapshot(project(), ui.left)?.id, ui.rightSnap || latestSnapshot(project(), ui.right)?.id].filter(Boolean)
    : [latestSnapshot(project(), selected)?.id].filter(Boolean));
  showModal(`${modalHead('', previous ? '修订笔记' : '记录判断')}
    <form id="note-form" data-revises="${esc(revisesId)}"><div class="modal-body form-body"><label>关联方案<select name="variantId" id="note-variant">${project().variants.map(v => `<option value="${esc(v.id)}" ${v.id === selected ? 'selected' : ''}>${esc(v.code)} · ${esc(v.name)}</option>`).join('')}</select></label><label>记录类型<select name="type"><option value="observation" ${previous?.type === 'observation' ? 'selected' : ''}>实验观察</option><option value="question" ${previous?.type === 'question' ? 'selected' : ''}>待验证问题</option><option value="decision" ${previous?.type === 'decision' ? 'selected' : ''}>研究决定</option></select></label>
      <label>内容<textarea name="body" rows="6" maxlength="12000" required placeholder="我观察到……&#10;目前还不能确定……&#10;下一步想验证……" autofocus>${esc(previous?.body || '')}</textarea></label>
      <fieldset class="snapshot-checks"><legend>关联结果快照</legend>${project().snapshots.length ? project().snapshots.map(s => `<label><input type="checkbox" name="snapshot" value="${esc(s.id)}" ${snapshots.includes(s.id) ? 'checked' : ''}><span>${esc(vById(s.variantId)?.code)} · ${esc(s.label || s.id)}<small>${completeness(s)} · ${fmtTime(s.createdAt)}</small></span></label>`).join('') : '<p class="muted">暂无结果快照，可先记录问题。</p>'}</fieldset>
      <p id="note-error" class="form-error" role="alert"></p></div><div class="modal-footer"><button class="button secondary" type="button" data-action="close">取消</button><button class="button primary" type="submit">${icon('check')}保存${previous ? '修订' : '记录'}</button></div></form>`);
}
function importModal() {
  showModal(`${modalHead('', '导入实验')}<div class="modal-body import-choices"><button data-action="auto-import"><span>${icon('search')}</span><strong>自动识别${staticMode && !companion.enabled ? badge('需本机助手', 'neutral') : ''}</strong><p>发现任务区的新运行和 Skill 候选包</p></button><button data-action="manual-import"><span>${icon('upload')}</span><strong>手动导入</strong><p>选择 JSON 实验包和结果图</p></button></div>`);
}
let autoScanGeneration=0;
async function autoImportModal() {
  const generation = ++autoScanGeneration;
  if (staticMode && !companion.enabled) {
    showModal(`${modalHead('', '自动识别')}<div class="modal-body"><p>自动识别需连接本机助手。你也可以手动上传 JSON 实验包。</p></div>
      <div class="modal-footer auto-import-actions"><button class="button secondary" data-action="companion-settings">连接本地助手</button>
      <button class="button primary" data-action="manual-import">改用手动导入</button></div>`);
    return;
  }
  showModal(`${modalHead('', '自动识别')}<div class="modal-body"><div class="row-between"><p class="muted">只读发现运行记录，选择后添加。</p><button class="button secondary add-source-button" data-action="discovery-source">${icon('plus')} 添加来源</button></div><div id="discovery-results" aria-live="polite"><p class="pad muted">正在识别…</p></div></div><div class="modal-footer"><button class="button secondary" data-action="close">关闭</button><button class="button secondary" data-action="auto-import">重新识别</button></div>`);
  try {
    const result=await api('discovery');
    if(generation!==autoScanGeneration || !$('#discovery-results'))return;
    $('#discovery-results').innerHTML=result.candidates.map(c=>`<article class="discovery-card" data-candidate="${esc(c.id)}"><h3>${esc(c.name)}</h3><details><summary>实验来源</summary><p class="path">${esc(c.source)}</p></details><p>${c.kind==='records'?c.runs+' 条历史运行记录':c.runs+' 次运行 · '+c.variants+' 个方案'}${c.snapshots ? ' · '+c.snapshots+' 份结果' : ' · 指标待导入'}</p><details><summary>查看运行记录</summary>${c.preview.slice(0,30).map(r=>`<p class="path">${esc(r.name)} · ${esc(r.state)}<br>${esc(r.path)}</p>`).join('')}${c.preview.length>30?'<p>仅展示前 30 次运行</p>':''}</details><label>添加到<select data-candidate-target="${esc(c.id)}"><option value="__new__" ${c.targetProjectId?'':'selected'}>新建独立项目</option>${store.projects.filter(p=>!p.demo).map(p=>`<option value="${esc(p.id)}" ${c.targetProjectId===p.id?'selected':''}>合并到：${esc(p.name)}</option>`).join('')}</select></label><button class="button primary" data-action="add-discovered" data-id="${esc(c.id)}">添加实验</button></article>`).join('') || '<p class="pad muted">没有发现未添加的实验。可添加来源或改用手动导入。</p>';
    if(result.warnings.length)$('#discovery-results').insertAdjacentHTML('beforeend',`<details class="discovery-warnings"><summary>${result.warnings.length} 个来源需检查</summary>${result.warnings.map(w=>`<p>${esc(friendlyError(w))}</p>`).join('')}</details>`);
    if(!result.sources.length)$('#discovery-results').insertAdjacentHTML('beforeend','<p class="muted">尚未配置任务区。可以添加服务器来源，也可让 Skill 提交候选包。</p>');
  }catch(e){if($('#discovery-results'))$('#discovery-results').innerHTML=`<p class="form-error">${esc(friendlyError(e))}</p>`;}
}
function discoverySourceModal() {
  autoScanGeneration++;
  showModal(`${modalHead('', '添加实验来源')}<form id="discovery-source-form"><div class="modal-body form-body"><label>项目名称<input name="name" required maxlength="100"></label><label>服务器<select name="alias">${MONITOR_ALIASES.map(v=>`<option>${esc(v)}</option>`).join('')}</select></label><label>课题任务区<input name="root" required placeholder="/项目目录/codex-work/课题名"></label><p class="muted">只读查找 RUN.md，不执行训练。</p><p id="source-error" class="form-error"></p></div><div class="modal-footer"><button class="button secondary" data-action="auto-import" type="button">返回</button><button class="button primary" type="submit">保存并识别</button></div></form>`);
}
function projectsPage() {
  return `${heading('', '我的项目', '', '<button class="button primary" data-action="import">'+icon('plus')+'导入实验</button>')}<section class="project-gallery">${store.projects.map(p=>`<article class="panel project-gallery-card"><button data-action="switch-project" data-id="${esc(p.id)}"><span class="project-avatar">${icon('flask')}</span><h2>${esc(p.name)}</h2><p>${p.subtasks?.length || 0} 个子任务 · ${esc(projectCounts(p))}${p.demo?' · 演示':''}</p><span>打开项目 →</span></button><div class="project-card-actions"><button class="text-button" data-action="rename-project" data-id="${esc(p.id)}">重命名</button><button class="text-button" data-action="metric-profile" data-id="${esc(p.id)}">指标规则</button><button class="text-button danger-text" data-action="delete-project" data-id="${esc(p.id)}" aria-label="删除项目：${esc(p.name)}">删除</button></div></article>`).join('') || '<div class="panel pad">还没有项目，导入一个实验开始吧。</div>'}</section>${deletedProjectsPanel()}`;
}
function deletedProjectsPanel() {
  const entries=store.deletedProjects || [];
  return entries.length?`<details class="deleted-projects panel pad"><summary>已删除项目 · ${entries.length}</summary>${entries.map(e=>`<div class="row-between"><span>${esc(e.project.name)}</span><button class="button secondary" data-action="restore-project" data-id="${esc(e.id)}">恢复项目</button></div>`).join('')}</details>`:'';
}
function manualImportModal() {
  showModal(`${modalHead('', '导入实验')}
    <div class="modal-body">
    <label class="dropzone" id="dropzone">${icon('upload')}<strong>选择或拖入实验记录</strong><span>一个标准 JSON，可一并选择关联的 PNG / JPG / WebP 图片</span><input type="file" accept=".json,.png,.jpg,.jpeg,.webp" multiple id="import-file" aria-label="选择实验 JSON 文件及结果图"></label>
    <div class="import-help"><div>${icon('file')}<strong>标准实验包 · JSON</strong><button class="text-button" data-action="template">下载模板 ${icon('download')}</button></div>
    <details><summary>如何整理服务器实验？</summary><p>让AI按模板把RUN.md、配置和逐折指标整理成JSON，再导入这里。</p></details></div>
    <div id="import-preview"></div><p id="import-error" class="form-error" role="alert"></p></div>
    <div class="modal-footer"><button class="button secondary" data-action="close">关闭</button></div>`);
  const zone = $('#dropzone');
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragging'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragging'));
  zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove('dragging'); prepareImport([...e.dataTransfer.files]); });
}
let pendingImport = null;
async function prepareImport(files) {
  const error = $('#import-error'), preview = $('#import-preview');
  error.textContent = ''; preview.innerHTML = ''; pendingImport = null;
  if (!files?.length) return;
  try {
    const jsons = files.filter(f => f.name.toLowerCase().endsWith('.json'));
    if (jsons.length !== 1) throw new Error('请选择一个标准 JSON 实验包，可同时选择它引用的结果图。');
    if (files.reduce((sum, f) => sum + f.size, 0) > 11 * 1024 * 1024) throw new Error('文件合计超过 11 MB，请减少图片或按课题分批导入。');
    const file = jsons[0];
    const data = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
    if (data.schemaVersion !== 1 || !data.project || !Array.isArray(data.project.variants)) throw new Error('格式不匹配，请先下载导入模板。');
    for (const snap of Array.isArray(data.project.snapshots) ? data.project.snapshots : []) {
      for (const image of Array.isArray(snap.images) ? snap.images : []) {
        if (!image.dataUrl && image.fileName) {
          const match = files.find(f => f !== file && f.name === image.fileName);
          if (match) {
            if (!/^image\/(png|jpeg|webp)$/.test(match.type) || match.size > 3 * 1024 * 1024) throw new Error(`图片 ${match.name} 需要为不大于 3 MB 的 PNG / JPEG / WebP。`);
            image.dataUrl = await new Promise((resolve, reject) => {
              const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('读取图片失败')); reader.readAsDataURL(match);
            });
          }
        }
      }
    }
    pendingImport = data;
    const p = data.project;
    const matching = store.projects.find(x => x.id === p.id || x.aliases?.includes(p.id));
    preview.innerHTML = `<div class="import-preview"><h3>${esc(p.name || '未命名项目')}</h3><div class="import-counts"><span><b>${p.variants.length}</b>方案</span><span><b>${Array.isArray(p.runs) ? p.runs.length : 0}</b>运行</span><span><b>${Array.isArray(p.snapshots) ? p.snapshots.length : 0}</b>结果快照</span></div><label class="import-target">导入到<select id="import-target" aria-label="导入到项目"><option value="">自动识别项目</option>${store.projects.filter(x => x.demo === (p.demo === true)).map(x => `<option value="${esc(x.id)}" ${matching?.id === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label><button class="button primary full" data-action="confirm-import">${icon('check')}导入</button></div>`;
  } catch (e) { error.textContent = e instanceof SyntaxError ? '文件不是有效 JSON。请检查内容或使用模板。' : friendlyError(e); }
}
function projectsModal() {
  showModal(`${modalHead('', '我的项目')}<div class="modal-body">${store.projects.map(p => `<div class="project-row"><button class="project-option" data-action="switch-project" data-id="${esc(p.id)}"><span class="project-avatar">${icon('flask')}</span><span><strong>${esc(p.name)}</strong><small>${esc(recordsOnlyProject(p)?p.runs.length+' 条历史运行记录':p.variants.length+' 个方案')}${p.demo ? ' · 演示' : ''}</small></span>${p.id === project()?.id ? icon('check') : icon('chevron')}</button><button class="icon-button" data-action="rename-project" data-id="${esc(p.id)}" data-return="projects" aria-label="重命名 ${esc(p.name)}" title="重命名">${icon('note')}</button></div>`).join('')}</div><div class="modal-footer"><button class="button primary" data-action="import">${icon('plus')}导入实验</button></div>`);
}
function renameProjectModal(id, returnTo = '') {
  const p = store.projects.find(x => x.id === id);
  if (!p) return;
  showModal(`${modalHead('', '重命名项目')}<form id="project-name-form" data-id="${esc(p.id)}" data-return="${esc(returnTo)}"><div class="modal-body form-body"><label>项目名称<input name="name" value="${esc(p.name)}" maxlength="100" required autofocus></label><p id="project-name-error" class="form-error" role="alert"></p></div><div class="modal-footer"><button class="button secondary" type="button" data-action="close">取消</button><button class="button primary" type="submit">保存</button></div></form>`);
}
function metricRuleFields(rule={}) {
  const options=Object.entries(metricAggregations).filter(([key])=>key!=='unknown').map(([key,name])=>
    `<option value="${key}" ${(rule.aggregation || 'overall')===key?'selected':''}>${name}</option>`).join('');
  return `<div class="metric-rule">
    <label>编号<input name="key" placeholder="如 auc" value="${esc(rule.key)}" required pattern="[a-z][a-z0-9_]{0,39}" maxlength="40"></label>
    <label>显示名称<input name="label" placeholder="如合并 AUC" value="${esc(rule.label)}" required maxlength="60"></label>
    <label>汇总口径<select name="aggregation">${options}</select></label>
    <label>显示单位<input name="unit" list="metric-unit-options" required value="${esc(rule.unit || 'unitless')}" maxlength="30"></label>
    <label>小数位<input name="decimals" type="number" min="0" max="8" value="${rule.decimals ?? 2}" required></label>
    <button type="button" class="text-button danger-text" data-action="remove-metric-rule" aria-label="移除此指标规则">移除</button>
    <label class="metric-definition">定义（可选）<input name="definition" value="${esc(rule.definition)}" maxlength="300" placeholder="例如固定负载下请求延迟的第 95 百分位"></label>
  </div>`;
}
function metricProfileModal(id) {
  const p=store.projects.find(item=>item.id===id);
  if (!p) return;
  const classification=p.snapshots.some(s=>s.summaryMetrics?.auc || s.folds.some(f=>f.metrics?.auc!=null));
  const proposal=classification ? [
    {...baselineRule('auc','pooled'),label:'合并 AUC'},
    {...baselineRule('auc','fold_mean'),label:'逐折平均 AUC'},
    ...['acc','recall','specificity','brier'].map(key=>baselineRule(key,'pooled')),
  ] : [{}];
  const profile=p.metricProfile;
  showModal(`${modalHead('', '项目指标规则', esc(p.name))}<form id="metric-profile-form" data-id="${esc(p.id)}" data-revision="${profile?.revision || 0}">
    <div class="modal-body form-body"><p class="muted">${profile?'当前规则第 '+profile.revision+' 版。保存后按这里的顺序显示。':classification?'根据已有评估提供了一套建议，可编辑后确认。':'添加本项目要关注的指标，例如耗时、吞吐量或误差。'}</p>
    <datalist id="metric-unit-options">${Object.entries(unitNames).map(([v,label])=>`<option value="${v}">${label}</option>`).join('')}</datalist>
    <div id="metric-rule-list">${(profile?.rules || proposal).map(metricRuleFields).join('')}</div>
    <button class="button secondary" type="button" data-action="add-metric-rule">添加指标</button>
    <p class="form-error" id="metric-profile-error" role="alert"></p></div>
    <div class="modal-footer"><button class="button secondary" type="button" data-action="close">取消</button><button class="button primary" type="submit">确认规则</button></div>
  </form>`,false,'项目指标规则');
}
function helpModal() {
  showModal(`${modalHead('A LITTLE CLARITY, EVERY DAY', '3 分钟上手研迹科研实验工作台')}
    <div class="modal-body help-body"><div><span>01</span><section><h3>零安装直接体验，或导入你自己的实验</h3><p>在线版内置完整演示课题（含多模态演化树与论文复现案例），所有改动保存在浏览器本地。想记录自己的实验，点击「下载导入模板」填写 JSON，再点「导入实验」即可立即使用。</p></section></div><div><span>02</span><section><h3>对比方案演化，追踪论文复现</h3><p>在「方案对比」中并排对比 A 对照与 B 实验的逐折差值、多指标全景与演化趋势；在「论文复现」中按 Table 跟踪复现进度，并用 4 列核对表排查种子、划分与超参差异。</p></section></div><div><span>03</span><section><h3>下载本地版，连上你的服务器和 AI</h3><ol class="help-steps"><li>下载 <a href="https://github.com/PaintingLingYan/research-trail/releases/latest" target="_blank" rel="noopener noreferrer">Windows 免安装便携包</a> 解压并双击 <code>启动研迹.bat</code>（免装 Node；Mac/Linux 见 <a href="https://github.com/PaintingLingYan/research-trail" target="_blank" rel="noopener noreferrer">开源仓库</a>），启动后即可使用服务器训练监控与 AI 自动同步。</li><li>如需在当前公网网页中直连本机，先点右上角「连接本地助手」，点击「复制本站地址」。</li><li>切到本机研迹页面（<code>127.0.0.1:4317</code>），点右上角「本地引擎」，粘贴公网地址点「添加」，再点「复制口令」。</li><li>回到当前公网弹窗，粘贴配对口令并点「测试并连接」，即可直接管理本机数据，科研记录全程不上传云端。</li></ol></section></div><div class="help-shortcuts"><a href="https://github.com/PaintingLingYan/research-trail" target="_blank" rel="noopener noreferrer">开源仓库</a> · <a href="https://github.com/PaintingLingYan/research-trail/releases/latest" target="_blank" rel="noopener noreferrer">下载 Windows 免装 Node 便携包</a></div><div class="help-shortcuts"><kbd>/</kbd> 搜索实验方案 <kbd>Esc</kbd> 关闭窗口</div></div>
    <div class="modal-footer"><button type="button" class="button secondary" data-action="template">下载导入模板</button><button type="button" class="button primary" data-action="close">开始探索 ${icon('arrow')}</button></div>`);
}
function parentModal(id) {
  const v = vById(id);
  showModal(`${modalHead('', '方案来源')}<form id="parent-form" data-id="${esc(id)}"><div class="modal-body form-body"><label>“${esc(v.name)}”从哪个方案演化而来？<select name="parentId"><option value="">未指定</option>${project().variants.filter(x => x.id !== id).map(x => `<option value="${esc(x.id)}" ${x.id === v.parentId ? 'selected' : ''}>${esc(x.code)} · ${esc(x.name)}</option>`).join('')}</select></label><p class="form-error" id="parent-error"></p></div><div class="modal-footer"><button class="button secondary" type="button" data-action="close">取消</button><button class="button primary" type="submit">保存关系</button></div></form>`);
}
function download(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob), anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function selectComparisonSide(side, id) {
  if (ui[side] === id) return;
  const other = side === 'left' ? 'right' : 'left';
  if (ui[other] === id) { ui[other] = ui[side]; ui[other + 'Snap'] = ui[side + 'Snap']; }
  ui[side] = id;
  ui[side + 'Snap'] = '';
}

const reproductionViews = new Map();
function reproductionView() {
  const id = project().id;
  if (!reproductionViews.has(id)) reproductionViews.set(id, { filter: 'all', group: 'all' });
  return reproductionViews.get(id);
}
const activePaper = () => activeReproduction(project(), reproductionView());
const openedTargetGroups = () => new Set([...document.querySelectorAll('[data-repro-group-open="true"]')].map(group => group.dataset.value));
function resetReproductionPaper(view, paperId) {
  Object.assign(view, { paperId, targetId: '', filter: 'all', group: 'all', showAligned: false, editor: null,
    targetSearch: '', targetGroups: undefined, targetNotes: undefined, checkDetails: undefined, checkStatus: 'all' });
}
function toggleReproductionItem(items, value) {
  if (items.has(value)) items.delete(value);
  else items.add(value);
}

async function reproductionRequest(operation, input, view = reproductionView()) {
  if (view.pending) return null;
  view.pending = true;
  try {
    const result = await api('reproductions/' + operation, { projectId: project().id, ...input });
    if (result.state.revision >= store.revision) store = result.state;
    return result;
  } finally { view.pending = false; }
}

async function reproductionAction(button) {
  const { action, value, kind, id } = button.dataset;
  const view = reproductionView(), paper = activePaper();
  if (view.pending) return;
  switch (action) {
    case 'repro-paper':
      resetReproductionPaper(view, value);
      break;
    case 'repro-target': view.targetId = value; break;
    case 'repro-filter': view.filter = value; view.targetGroups = undefined; break;
    case 'repro-target-groups': view.targetGroups = value === 'open' ? 'all' : new Set(); break;
    case 'repro-target-group': {
      view.targetGroups = view.targetGroups instanceof Set ? view.targetGroups : openedTargetGroups();
      toggleReproductionItem(view.targetGroups, value);
      break;
    }
    case 'repro-target-note': toggleReproductionItem(view.targetNotes ||= new Set(), value); break;
    case 'repro-check-detail': toggleReproductionItem(view.checkDetails ||= new Set(), value); break;
    case 'repro-check-status': view.checkStatus = value; view.showAligned = false; break;
    case 'repro-group': view.group = value; break;
    case 'repro-aligned': view.showAligned = !view.showAligned; break;
    case 'repro-edit': view.editor = { kind, id }; break;
    case 'repro-cancel': view.editor = null; break;
    case 'repro-copy-prompt': {
      const p = project();
      const prompt = `请读取当前课题的论文与已有复现文件/实验记录，先对照研迹项目「${p.name}」（projectId: ${p.id}）中已有的实验方案，自动识别并绑定已经复现的实验、留空尚未复现的目标实验，并把原文设定与实际实现的差异（含随机种子、数据划分、学习率及原文未写明项）通过 sync-reproduction.mjs 同步到研迹的「论文复现」看板。`;
      await navigator.clipboard.writeText(prompt);
      toast('已复制 AI 同步指令，可直接粘贴到实验对话框');
      return;
    }
    case 'repro-cycle': {
      const states = Object.keys(CHECK_STATES);
      const status = states[(states.indexOf(value) + 1) % states.length];
      await reproductionRequest('check', { reproductionId: paper.id, id, status });
      break;
    }
    case 'repro-delete': {
      const label = { paper: '论文', target: '目标实验', check: '核对项' }[kind];
      const impact = kind === 'paper' ? '将移除这篇论文及其目标实验和核对项。' :
        kind === 'target' ? '将移除此目标及其专属核对项。' : '将移除此核对项。';
      showModal(modalHead('', '删除' + label) + `<div class="modal-body"><p>${impact}</p></div>
        <div class="modal-footer"><button class="button secondary" data-action="close">取消</button><button class="button danger"
        data-action="repro-confirm-delete" data-kind="${kind}" data-id="${esc(id)}" data-paper="${esc(paper.id)}">确认删除</button></div>`);
      return;
    }
    case 'repro-confirm-delete':
      await reproductionRequest(kind === 'paper' ? 'delete' : kind, { reproductionId: button.dataset.paper, id, delete: true });
      if (kind === 'paper') resetReproductionPaper(view, '');
      else view.editor = null;
      closeModal();
      break;
    default: return;
  }
  render();
  if (action === 'repro-edit') $('#repro-form')?.querySelector('input,select')?.focus();
  if (action === 'repro-cycle') {
    const next = [...document.querySelectorAll('[data-action="repro-cycle"]')].find(node => node.dataset.id === id);
    (next || $('.rp-aligned'))?.focus({ preventScroll: true });
  }
}

async function reproductionChange(input) {
  if (input.hasAttribute('data-repro-template')) {
    input.form.querySelector('[data-repro-preview]').innerHTML = renderTemplatePreview(input.value);
    return;
  }
  if (input.hasAttribute('data-repro-metric') || input.hasAttribute('data-repro-unit')) {
    const fields = input.form.elements;
    if (input.name === 'metric') fields.unit.value = metricUnit(project(), input.value);
    const percent = fields.unit.value === 'percent';
    for (const [field, example] of [[fields.paperValue, '如 72.00'], [fields.measuredValue, '如 81.07']]) {
      for (const [attr, value] of [['min', '0'], ['max', '100'], ['placeholder', example]]) {
        if (percent) field.setAttribute(attr, value);
        else field.removeAttribute(attr);
      }
    }
    return;
  }
  const paper = activePaper(), view = reproductionView();
  const id = input.dataset.reproBind;
  if (view.pending) {
    input.value = id ? paper.targets.find(t => t.id === id)?.variantId || '' : paper.tolerance;
    return;
  }
  input.disabled = true;
  try {
    if (id) {
      await reproductionRequest('target', { reproductionId: paper.id, id, variantId: input.value });
      view.targetId = id;
      if (view.filter !== 'all') {
        view.filter = 'all';
        if (view.targetGroups !== 'all') view.targetGroups = openedTargetGroups();
      }
    } else await reproductionRequest('save', { reproductionId: paper.id, tolerance: Number(input.value) });
  } catch (error) { toast(error.message, true); }
  finally { render(); }
  const select = id ? [...document.querySelectorAll('[data-repro-bind]')].find(node => node.dataset.reproBind === id) : $('[data-repro-tolerance]');
  select?.focus({ preventScroll: true });
}

async function submitReproduction(form) {
  const kind = form.dataset.kind, view = reproductionView();
  if (view.pending) return;
  const submitted = Object.fromEntries(new FormData(form));
  const prior = kind === 'target' && activePaper()?.targets.find(target => target.id === form.dataset.id);
  const fields = kind === 'target' ? targetFormValues(submitted, prior) : submitted;
  const operation = { paper: 'save', template: 'apply-template', target: 'target', check: 'check' }[kind];
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const result = await reproductionRequest(operation, { ...fields,
      reproductionId: kind === 'paper' ? form.dataset.id : form.dataset.paper, id: form.dataset.id });
    if (!result) return;
    if (kind === 'paper' && !form.dataset.id) {
      resetReproductionPaper(view, result.reproductionId);
    }
    if (kind === 'target') {
      view.targetId = result.itemId || view.targetId;
      view.filter = 'all';
      view.targetSearch = '';
      if (view.targetGroups !== 'all') {
        view.targetGroups = openedTargetGroups();
        view.targetGroups.add(targetGroup(fields.name));
      }
    }
    if (kind === 'check') {
      view.group = 'all';
      view.checkStatus = 'all';
      if (fields.status === 'good') view.showAligned = true;
      if (fields.targetId) { view.targetId = fields.targetId; view.filter = 'all'; }
    }
    view.editor = null;
    render();
    if (operation === 'apply-template') toast(result.added ? `已追加 ${result.added} 项核对` : '模板中的核对项已存在');
  } catch (error) {
    form.querySelector('.form-error').textContent = friendlyError(error);
  } finally { submit.disabled = false; }
}

async function handleAction(button) {
  const action = button.dataset.action;
  try {
    if (action === 'set-theme') {
      applyTheme(button.dataset.theme);
      render();
      return;
    }
    if (action === 'import-monitor-run') {
      const p = project(), task = p.subtasks.find(t => t.id === button.dataset.task);
      if (!task) throw new Error('子任务不存在。');
      const row = findTaskExperiment(task, monitoring?.sources || {}, p.runs, button.dataset.row);
      if (!row) throw new Error('运行记录暂不可用，请刷新。');
      const c = experimentContext(p, row), x = row.item;
      const slug = (x.experimentCode || x.runId || x.run || c.name || 'run').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(-40) || 'run';
      const variantId = `${p.id}-${slug.toLowerCase()}`;
      const runId = `${variantId}-run`;
      const snapshotId = `${variantId}-snap`;
      const summaryMetrics = {};
      for (const [k, v] of Object.entries(c.metrics || {})) {
        if (Number.isFinite(v)) summaryMetrics[k] = { value: v, aggregation: c.aggregation || '监控结果' };
      }
      const totalFolds = Number.isInteger(x.total_folds) && x.total_folds > 0 ? x.total_folds : (Number.isInteger(x.completed_folds) && x.completed_folds > 0 ? x.completed_folds : 5);
      const folds = Array.isArray(x.folds) ? x.folds.filter(f => f && f.metrics).map((f, i) => ({ id: 'fold-' + String(f.fold ?? i + 1), metrics: f.metrics })) : [];
      const bundle = {
        schemaVersion: 1,
        targetProjectId: p.id,
        preserveActiveProject: true,
        project: {
          id: p.id, name: p.name,
          variants: [{
            id: variantId,
            code: x.experimentCode || (x.run?.split('/').at(-2)?.split('__')[0] || slug.slice(0, 18)),
            name: c.name,
            summary: c.notes?.[0]?.text || task.description || '从任务工作台已完成监控导入。',
            parentId: null,
            category: 'experiment',
            createdAt: x.status_updated || x.observedAt || new Date().toISOString(),
            changes: (c.notes || []).slice(0, 6).map(n => ({ area: n.label || '记录说明', before: '', after: n.text, reason: '来自运行记录', evidence: n.sourcePath || c.recordPath || '', kind: 'file' })),
          }],
          runs: [{
            id: runId, variantId, name: (x.parent_run || x.run)?.split('/').at(-1) || c.name,
            state: 'ended', server: row.source.server || '', path: c.runPath || '',
            recordPath: c.recordPath || '', exitCode: x.exit_code ?? 0,
            endedAt: x.status_updated || x.observedAt || new Date().toISOString(),
          }],
          snapshots: [{
            id: snapshotId, variantId, runId,
            label: c.aggregation || '已完成监控结果',
            expectedFolds: totalFolds,
            folds,
            summaryMetrics,
            measurements: c.measurements || [],
            sourcePath: c.resultPath || c.runPath || '',
            createdAt: x.status_updated || x.observedAt || new Date().toISOString(),
          }],
        },
      };
      button.disabled = true;
      try {
        const res = await api('import', bundle);
        store = res.state;
        closeModal();
        toast(res.duplicate ? '该实验已在实验方案中' : '已导入到实验方案，可在方案对比中查看');
        render();
      } finally { button.disabled = false; }
      return;
    }
    if (action === 'companion-settings') { await companionModal(); return; }
    if (action === 'companion-retry') { await refreshWorkspace(); return; }
    if (action === 'companion-disconnect') { await disconnectCompanion(); return; }
    if (action === 'companion-copy-origin' || action === 'companion-copy-token') {
      await navigator.clipboard.writeText(action === 'companion-copy-origin' ? location.origin : companionSettings.token);
      toast('已复制'); return;
    }
    if (action === 'companion-remove') {
      await api('companion/origins', { action:'remove', origin:button.dataset.origin }); await companionModal(); return;
    }
    if (action === 'companion-rotate') {
      showModal(modalHead('', '重置配对口令') + '<div class="modal-body">现有公网连接需重新配对。</div><div class="modal-footer"><button class="button secondary" data-action="companion-settings">返回</button><button class="button danger" data-action="companion-rotate-confirm">确认重置</button></div>');
      return;
    }
    if (action === 'companion-rotate-confirm') { await api('companion/rotate', {}); await companionModal(); return; }
    if (action === 'companion-reset-confirm') {
      showModal(modalHead('', '重置演示数据') + '<div class="modal-body">此浏览器保存的演示修改和导入记录将被清除。</div><div class="modal-footer"><button class="button secondary" data-action="companion-settings">返回</button><button class="button danger" data-action="companion-reset">确认重置</button></div>');
      return;
    }
    if (action === 'companion-reset' && staticMode && !companion.enabled) {
      const demo = resetDemoState();
      companionStatus('');
      acceptMode(demo, { sources: {} });
      return;
    }
    if (staticMode && !companion.enabled && ['discovery-source','monitor-settings','refresh-monitor','monitor-record'].includes(action)) {
      toast('实时 SSH 监控与自动识别需连接本地助手。');
      await companionModal(); return;
    }
    if (action.startsWith('repro-')) { await reproductionAction(button); return; }
    if (action === 'reload-page') location.reload();
    else if (action === 'back-to-top') {
      const title = $('#main-content h1');
      title?.setAttribute('tabindex', '-1');
      title?.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: reducedMotion.matches ? 'instant' : 'smooth' });
    }
    else if (action === 'open-group' && isTaskGroup(button.dataset.id)) navigate('group:' + button.dataset.id);
    else if (action === 'open-task') { ui.experimentTabTask='';navigate('task:' + button.dataset.id); }
    else if(action === 'experiment-tab') {ui.experimentTab=button.dataset.tab;render();}
    else if(action === 'archive-sort') {ui.archiveOrder=ui.archiveOrder==='asc'?'desc':'asc';render();}
    else if(action === 'monitor-record') {
      const task=project().subtasks.find(t=>t.id===button.dataset.task);
      const run=project().runs.find(r=>r.id===button.dataset.id && task?.runIds.includes(r.id));
      if(!run)throw new Error('运行记录不存在。');
      const binding={alias:run.server,path:run.path};
      const monitors=[...(task.monitors || [])];
      if(!monitors.some(m=>m.alias===binding.alias && m.path===binding.path))monitors.push(binding);
      button.disabled=true;
      store=(await api('subtasks',{...task,projectId:project().id,monitors})).state;
      closeModal();ui.experimentTab='active';render();toast('已加入监控，正在读取服务器状态');
    }
    else if(action === 'open-experiment' || action === 'delete-experiment') {
      const p=project(), task=p.subtasks.find(t=>t.id===button.dataset.task);
      if(!task)throw new Error('子任务不存在。');
      const row=findTaskExperiment(task,monitoring?.sources || {},p.runs,button.dataset.row);
      if(!row)throw new Error('运行记录暂不可用，请刷新。');
      if(action==='delete-experiment') {
        const name=experimentContext(p,row).name || '此实验';
        showModal(modalHead('', '删除单条实验') + `<div class="modal-body"><p>从当前子任务删除“${esc(name)}”？这会移除卡片和提醒，服务器文件和运行会保留。</p></div><div class="modal-footer"><button class="button secondary" data-action="close">取消</button><button class="button danger" data-action="confirm-delete-experiment" data-task="${esc(task.id)}" data-row="${esc(button.dataset.row)}">确认删除</button></div>`,false,'删除单条实验');
        return;
      }
      showModal(modalHead('', '实验详情')+experimentDetail(p,row,task),true,'实验详情');
      if(!row.item.historyOnly && experimentCompleted(row.item)) {
        store=await api('subtasks/read',{projectId:p.id,id:task.id,keys:[completionKey(row)]});
        render();
      }
    }
    else if(action === 'confirm-delete-experiment') {
      button.disabled=true;
      try {
        store=await api('subtasks/experiments/delete',{projectId:project().id,id:button.dataset.task,key:button.dataset.row});
        closeModal();render();toast('已从当前子任务删除');
      } finally { button.disabled=false; }
    }
    else if (action === 'delete-task') {
      const task = project().subtasks.find(t=>t.id===button.dataset.id);
      showModal(modalHead('', '删除子任务') + `<div class="modal-body"><p>删除“${esc(task.title)}”后，将不再监控该子任务，请确认。</p></div><div class="modal-footer"><button class="button secondary" data-action="close">取消</button><button class="button danger" data-action="confirm-delete-task" data-id="${esc(task.id)}">确认删除</button></div>`);
    } else if (action === 'confirm-delete-task') {
      button.disabled=true;
      const task=project().subtasks.find(t=>t.id===button.dataset.id);
      store=await api('subtasks/delete',{projectId:project().id,id:button.dataset.id});
      navigate('group:' + taskGroup(task?.type)); toast('子任务已删除，不再监控');
    }
    else if (action === 'back-workspace') navigate('overview');
    else if (action === 'navigate-research') navigate('compare');
    else if (action === 'add-task' || action === 'edit-task') {
      const task = project().subtasks?.find(t => t.id === button.dataset.id);
      showModal(modalHead('', task ? '编辑子任务' : '新建子任务') + taskForm(project(), task, task ? taskGroup(task.type) : button.dataset.id));
      
    } else if (action === 'monitor-settings') {
      await refreshMonitorAliases();
      const task=project().subtasks.find(t=>t.id===button.dataset.id);
      const definitions=await api('monitor/sources');
      monitorSetupDefinitions=definitions;
      showModal(modalHead('', '选择监控来源')+monitorSettingsForm(task,definitions,project()));
    } else if (action === 'toggle-monitor-source') {
      const panel=$('#manual-monitor-source');
      panel.hidden=!panel.hidden;
      button.setAttribute('aria-expanded',String(!panel.hidden));
      if(!panel.hidden)panel.querySelector('select')?.focus();
    } else if (action === 'complete-task') {
      const task = project().subtasks.find(t => t.id === button.dataset.id);
      const result = await api('subtasks', {...task, projectId:project().id, completed:!task.completed});
      store = result.state; render();
    } else if (action === 'refresh-monitor') {
      const result = await api('monitor/refresh', {}); monitoring = result.monitor; render(); toast('已开始读取服务器状态');
    } else if (action === 'navigate') navigate(button.dataset.page);
    else if (action === 'view') { ui.view = button.dataset.view; render(); }
    else if (action === 'graph-orientation') { ui.graphOrientation = button.dataset.orientation; render(); }
    else if (action === 'filter') { ui.filter = button.dataset.filter; render(); }
    else if (action === 'metric') { ui.metric = button.dataset.metric; render(); }
    else if (action === 'fold-mode') { ui.chart = button.dataset.mode; render(); }
    else if (action === 'toggle-evolution') { ui.evolutionCollapsed = !ui.evolutionCollapsed; render(); }
    else if (action === 'evolution-pick') { selectComparisonSide(button.dataset.side, button.dataset.id); render(); }
    else if (action === 'evolution-edge') {
      const variant = vById(button.dataset.id);
      if (!variant || !vById(variant.parentId)) return;
      if (ui.left !== variant.parentId) ui.leftSnap = '';
      if (ui.right !== variant.id) ui.rightSnap = '';
      ui.left = variant.parentId; ui.right = variant.id;
      if (ui.page === 'compare') render();
      else { ui.evolutionCollapsed = false; navigate('compare'); }
    }
    else if (action === 'detail') detail(button.dataset.id);
    else if (action === 'edit-variant') editVariantModal(button.dataset.id);
    else if (action === 'close') closeModal();
    else if (action === 'projects') projectsModal();
    else if (action === 'metric-profile') metricProfileModal(button.dataset.id);
    else if (action === 'add-metric-rule') {
      const list=$('#metric-rule-list');
      if(list.children.length>=30) throw new Error('最多设置 30 条指标规则。');
      list.insertAdjacentHTML('beforeend',metricRuleFields());
      list.lastElementChild.querySelector('input').focus();
    } else if (action === 'remove-metric-rule') {
      const row=button.closest('.metric-rule');
      if(row.parentElement.children.length===1) throw new Error('至少设置一条指标规则。');
      row.remove();
      $('#metric-profile-form [data-action="add-metric-rule"]').focus();
    }
    else if (action === 'rename-project') renameProjectModal(button.dataset.id, button.dataset.return || '');
    else if (action === 'delete-project') {
      const p = store.projects.find(p => p.id === button.dataset.id);
      if (!p) throw new Error('项目不存在。');
      showModal(`${modalHead('', '删除项目')}<div class="modal-body"><p>删除“${esc(p.name)}”后，将停止监控其全部子任务。项目可在“已删除项目”中恢复。</p></div><div class="modal-footer"><button class="button secondary" data-action="close">取消</button><button class="button danger" data-action="confirm-delete-project" data-id="${esc(p.id)}">确认删除</button></div>`);
    }
    else if (action === 'confirm-delete-project') {
      button.disabled = true;
      store = await api('projects/delete', {projectId:button.dataset.id});
      ui.left='';ui.right='';ui.experimentTabTask='';
      navigate('projects'); toast('项目已删除，已停止监控');
    }
    else if (action === 'restore-project') {
      store = await api('projects/restore', {id:button.dataset.id});
      render(); toast('项目已恢复');
    }
    else if (action === 'import') importModal();
    else if (action === 'manual-import') {autoScanGeneration++;manualImportModal();}
    else if (action === 'auto-import') await autoImportModal();
    else if (action === 'discovery-source') { await refreshMonitorAliases(); discoverySourceModal(); }
    else if (action === 'add-discovered') {
      button.disabled=true;
      try {
        const target=$('[data-candidate-target="'+button.dataset.id+'"]')?.value || '__new__';
        const result=await api('discovery/import',{id:button.dataset.id,targetProjectId:target==='__new__'?'':target,createNewProject:target==='__new__'});store=result.state;render();
        const card=button.closest('.discovery-card');card.innerHTML='<h3>已添加</h3><p>'+esc(store.projects.find(p=>p.id===result.projectId)?.name)+'</p><button class="button secondary" data-action="switch-project" data-id="'+esc(result.projectId)+'">打开项目</button>';
        toast('实验已添加');
      }catch(e){toast(e.message,true);button.disabled=false;}
    }
    else if (action === 'help' || action === 'guide') helpModal();
    else if (action === 'add-note') addNote();
    else if (action === 'revise-note') addNote(button.dataset.id);
    else if (action === 'edit-parent') parentModal(button.dataset.id);
    else if (action === 'conditions') { const d = $('#protocol-details'); d.open = !d.open; }
    else if (action === 'evidence') evidence(button.dataset.id, Number(button.dataset.index));
    else if (action === 'image') imageModal(button.dataset.id, Number(button.dataset.index));
    else if (action === 'compare-with') {
      ui.right = button.dataset.id;
      const v = vById(ui.right);
      ui.left = v.parentId || project().baselineId;
      if (ui.left === ui.right) ui.left = project().variants.find(v => v.id !== ui.right)?.id || ui.right;
      ui.leftSnap = ''; ui.rightSnap = '';
      navigate('compare');
    } else if (action === 'swap') {
      [ui.left, ui.right] = [ui.right, ui.left]; [ui.leftSnap, ui.rightSnap] = [ui.rightSnap, ui.leftSnap]; render();
    } else if (action === 'baseline') {
      store = await api('settings', { projectId: project().id, baselineId: button.dataset.id });
      ui.left = button.dataset.id; ui.leftSnap = ''; render(); detail(button.dataset.id);
      toast('已设为基准');
    } else if (action === 'switch-project') {
      store = await api('settings', { projectId: button.dataset.id });
      ui.left = ''; ui.right = ''; ui.leftSnap = ''; ui.rightSnap = ''; ui.query = ''; ui.filter = 'all'; ui.detailId = ''; ui.view = 'auto';
      navigate('overview');
    } else if (action === 'template') {
      const data = await api('template');
      download('研迹_实验导入模板.json', JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
      toast('已下载导入模板');
    } else if (action === 'confirm-import') {
      if (!pendingImport) return;
      button.disabled = true; button.textContent = '正在校验并保存…';
      try {
        const existing=new Set(store.projects.map(p=>p.id));
        const result = await api('import', { ...pendingImport, targetProjectId: $('#import-target')?.value || '' });
        store = result.state;
        if (result.duplicate && store.activeProjectId !== result.projectId) store = await api('settings', { projectId: result.projectId });
        ui.left = ''; ui.right = ''; ui.leftSnap = ''; ui.rightSnap = ''; ui.detailId = ''; ui.view = 'auto';
        pendingImport = null; navigate('overview');
        toast(result.duplicate ? '已打开已有记录' : '实验已导入项目');
        if (!existing.has(result.projectId)) metricProfileModal(result.projectId);
      } catch (e) { $('#import-error').textContent = friendlyError(e); button.disabled = false; button.textContent = '重试导入'; }
    } else if (action === 'export') {
      const c = comparison(project(), ui.left, ui.right, ui.leftSnap, ui.rightSnap);
      download(`研迹_${c.left.code}_${c.right.code}_对比.md`, markdownReport(project(), c, store.notes), 'text/markdown;charset=utf-8');
      toast('对比已导出');
    } else if (action === 'copy-path') {
      await navigator.clipboard.writeText(button.dataset.path); toast('来源路径已复制');
    }
  } catch (e) { toast(e.message, true); }
}
document.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (button && !button.disabled) {
    event.preventDefault();
    if (button.dataset.action.startsWith('evolution-')) event.stopPropagation();
    return handleAction(button);
  }
  else if (event.target.classList.contains('modal-backdrop')) closeModal();
  else if (!event.target.closest('select, input, textarea, button, a, label')) {
    const row = event.target.closest('[data-repro-row]');
    if (row && ui.page === 'reproduction') {
      reproductionView().targetId = row.dataset.reproRow;
      render();
    }
  }
});
document.addEventListener('change', event => {
  const t = event.target;
  if (t.matches('[data-repro-bind], [data-repro-tolerance], [data-repro-template], [data-repro-metric], [data-repro-unit]')) {
    reproductionChange(t);
  } else if (t.matches('[data-locate]')) document.querySelector('[data-graph-control="center"]')?.click();
  else if (t.id === 'evolution-reference') { ui.deltaReference = t.value; render(); }
  else if (t.id === 'evolution-changes') { ui.onlyChanges = t.checked; render(); }
  else if (t.id === 'fold-metric') { ui.metric = t.value; render(); }
  else if (t.id === 'import-file') prepareImport([...t.files]);
  else if (['left-variant', 'right-variant'].includes(t.id)) {
    const side = t.id.startsWith('left') ? 'left' : 'right';
    selectComparisonSide(side, t.value);
    render();
  } else if (t.id === 'left-snapshot' || t.id === 'right-snapshot') {
    ui[t.id.startsWith('left') ? 'leftSnap' : 'rightSnap'] = t.value; render();
  }
});
function searchReproductionTargets(input) {
  const view = reproductionView();
  if (view.targetSearch === input.value) return;
  const [start, end] = [input.selectionStart, input.selectionEnd];
  view.targetGroups = undefined;
  view.targetSearch = input.value;
  render();
  const search = $('#rp-target-search');
  search?.focus({ preventScroll: true });
  if (search && start !== null && end !== null) search.setSelectionRange(start, end);
}
document.addEventListener('compositionend', event => {
  if (event.target.id === 'rp-target-search') searchReproductionTargets(event.target);
});
document.addEventListener('input', event => {
  if (event.target.id === 'rp-target-search' && !event.isComposing) searchReproductionTargets(event.target);
  if(event.target.id==='monitor-run-search') {
    const query=event.target.value.trim().toLowerCase();
    document.querySelectorAll('.detected-run').forEach(row=>{row.hidden=!row.dataset.search.includes(query);});
  }
  if (event.target.id === 'experiment-search') { ui.query = event.target.value; $('#variant-results').innerHTML = variantTable(filteredVariants()); }
});
document.addEventListener('submit', async event => {
  event.preventDefault();
  if (event.target.id === 'repro-form') { await submitReproduction(event.target); return; }
  const form = event.target, fd = new FormData(form), submit = form.querySelector('button[type="submit"], [type="submit"], button:not([type])');
  if (form.id === 'companion-connect-form' || form.id === 'companion-origin-form') {
    const errorBox = form.querySelector('.form-error');
    if (errorBox) errorBox.textContent = '';
    if (submit) submit.disabled = true;
    try {
      if (form.id === 'companion-origin-form') {
        await api('companion/origins', { action: 'add', origin: fd.get('origin') });
        await companionModal();
        toast('已添加受信任站点');
      } else {
        const candidate = { enabled: true, url: localCompanionUrl(fd.get('url')), token: String(fd.get('token')).trim() };
        const health = await remoteApi(candidate, 'health');
        if (health.application !== 'research-trail' || !health.companion || !health.authenticated) throw new Error('配对口令无效，请在本机研迹重新复制。');
        const { state, monitor, aliases } = await readCompanionWorkspace(candidate);
        if (!form.isConnected) return;
        saveBridge(candidate);
        configureMonitorAliases(aliases);
        companionStatus('');
        acceptMode(state, monitor);
        toast('已连接本地助手');
      }
    } catch (error) { if (errorBox) errorBox.textContent = error.message; }
    finally { if (submit) submit.disabled = false; }
  } else if (form.id === 'metric-profile-form') {
    submit.disabled=true;
    try {
      const names=['key','label','aggregation','unit','decimals','definition'];
      const values=Object.fromEntries(names.map(name=>[name,fd.getAll(name)]));
      const rules=values.key.map((key,i)=>({key,label:values.label[i],
        aggregation:values.aggregation[i],unit:values.unit[i],decimals:Number(values.decimals[i]),definition:values.definition[i]}));
      store=await api('projects/metric-profile',{projectId:form.dataset.id,revision:Number(form.dataset.revision),rules});
      closeModal();render();toast('项目指标规则已确认');
    } catch(e) { $('#metric-profile-error').textContent=friendlyError(e);submit.disabled=false; }
  } else if (form.id === 'monitor-settings-form') {
    submit.disabled=true;
    try {
      const task=project().subtasks.find(t=>t.id===form.dataset.id);
      let monitors=[];
      for(const field of form.querySelectorAll('[data-index]')) {
        const i=Number(field.dataset.index);
        if(fd.has('remove-'+i))continue;
        monitors.push(field.dataset.kind==='run'?{alias:fd.get('server-'+i),path:fd.get('path-'+i)}:task.monitors[i]);
      }
      monitors=addDetectedMonitors(project(),task,fd.getAll('detectedRun'),monitors,monitorSetupDefinitions);
      if(!$('#manual-monitor-source').hidden && (fd.get('new-server') || fd.get('new-path')))monitors.push({alias:fd.get('new-server'),path:fd.get('new-path')});
      store=(await api('subtasks',{...task,projectId:project().id,monitors})).state;
      closeModal();render();toast('监控来源已保存，正在重新检查');
    }catch(e){$('#monitor-settings-error').textContent=friendlyError(e);submit.disabled=false;}
  } else if (form.id === 'discovery-source-form') {
    submit.disabled=true;
    try {await api('discovery/sources',{name:fd.get('name'),alias:fd.get('alias'),root:fd.get('root')});autoImportModal();}
    catch(e){$('#source-error').textContent=friendlyError(e);submit.disabled=false;}
  } else if (form.id === 'subtask-form') {
    submit.disabled = true;
    try {
      const previous = project().subtasks?.find(t => t.id === form.dataset.id);
      const monitors = fd.has('clearMonitors') ? [] : [...(previous?.monitors || [])];
      if (fd.get('alias') || fd.get('path')) monitors.push({alias:fd.get('alias'),path:fd.get('path')});
      const result = await api('subtasks', {projectId:project().id, ...(previous ? {id:previous.id} : {}), title:fd.get('title'),type:fd.get('type'),description:fd.get('description'),runIds:fd.getAll('runId'),monitors});
      store = result.state;
      if(previous && taskGroup(previous.type)===taskGroup(result.task.type)) { closeModal(); render(); }
      else navigate('group:' + taskGroup(result.task.type));
      toast('子任务已保存');
    } catch(e) { $('#subtask-error').textContent = friendlyError(e); submit.disabled = false; }
  } else if (form.id === 'project-name-form') {
    submit.disabled = true;
    try {
      store = await api('projects/rename', { projectId: form.dataset.id, name: fd.get('name') });
      const returnTo = form.dataset.return;
      closeModal(); render();
      if (returnTo === 'projects') projectsModal();
      toast('项目名称已更新');
    } catch (e) { $('#project-name-error').textContent = friendlyError(e); submit.disabled = false; }
  } else if (form.id === 'note-form') {
    submit.disabled = true;
    try {
      store = await api('notes', { projectId: project().id, variantId: fd.get('variantId'), type: fd.get('type'), body: fd.get('body'), snapshotIds: fd.getAll('snapshot'), revisesId: form.dataset.revises || null });
      closeModal(); render(); toast('笔记已保存');
    } catch (e) { $('#note-error').textContent = friendlyError(e); submit.disabled = false; }
  } else if (form.id === 'parent-form') {
    submit.disabled = true;
    try {
      store = await api('parent', { projectId: project().id, variantId: form.dataset.id, parentId: fd.get('parentId') || null });
      closeModal(); render(); toast('方案来源已更新');
    } catch (e) { $('#parent-error').textContent = friendlyError(e); submit.disabled = false; }
  } else if (form.id === 'variant-edit-form') {
    submit.disabled = true;
    try {
      store = await api('variants/edit', { projectId: project().id, variantId: form.dataset.id,
        name: fd.get('name'), summary: fd.get('summary'), parentId: fd.get('parentId') || null });
      closeModal(); render();
      toast('方案已保存');
    } catch (e) { $('#variant-edit-error').textContent = friendlyError(e); submit.disabled = false; }
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeModal();
  if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) && !$('#modal-root').children.length) {
    event.preventDefault(); navigate('experiments'); $('#experiment-search')?.focus();
  }
  const modal = $('#modal-root').querySelector('[role="dialog"]');
  if (event.key === 'Tab' && modal) {
    const focusable = [...modal.querySelectorAll('button:not([disabled]), input, select, textarea, summary, [tabindex="0"]')].filter(el => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0], last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});
window.addEventListener('hashchange', async () => {
  const page = pageFromHash();
  if (validPage(page) && ui.page !== page) {
    ui.page = page; ui.experimentTabTask = '';
    if (store) { closeModal(); render(); window.scrollTo(0, 0); }
  }
});
function canRefreshView() {
  return !pendingWrites && !$('#modal-root')?.children?.length && !$('#repro-form')
    && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
}
function renderAfterRefresh() {
  const position = window.scrollY;
  const details = workspaceRoute(ui.page) ? [...document.querySelectorAll('#main-content details')].map(node => node.open) : [];
  render();
  document.querySelectorAll('#main-content details').forEach((node, index) => { if (details[index]) node.open = true; });
  window.scrollTo(0, position);
}

async function refreshStandalone() {
  if (!standaloneRefreshPending || !store || !staticMode || companion.enabled || !canRefreshView()) return;
  const session = companion, generation = writeGeneration;
  const next = await browserApi('state');
  if (!standaloneRefreshPending || session !== companion || generation !== writeGeneration || !canRefreshView()) return;
  standaloneRefreshPending = false;
  store = next;
  renderAfterRefresh();
}
window.addEventListener('storage', event => {
  if (!staticMode || companion.enabled || event.key !== STATIC_STATE_KEY) return;
  standaloneRefreshPending = true;
  return refreshStandalone();
});
document.addEventListener('focusout', () => {
  if (standaloneRefreshPending) setTimeout(refreshStandalone, 0);
});

async function refreshWorkspace() {
  if (staticMode && !companion.enabled) return refreshStandalone();
  if (workspaceBusy || staticMode && connectionIssue === 'auth') return;
  const session = companion;
  const previous = store, generation = writeGeneration;
  const current = () => session === companion && store === previous && generation === writeGeneration;
  workspaceBusy = true;
  try {
    if (staticMode && (!store || connectionIssue)) {
      const { state, monitor, aliases } = await readCompanionWorkspace(session, 4500);
      if (current() && (!previous || canRefreshView())) {
        store = state;
        monitoring = monitor;
        configureMonitorAliases(aliases);
        companionStatus('');
        renderAfterRefresh();
      }
      return;
    }
    if (!store) {
      await api('health');
      location.reload();
      return;
    }
    const id = project()?.id;
    const result = id ? await api(workspacePath(id)).catch(error => {
      if (error.status !== 404) throw error;
      return null;
    }) : null;
    if (!current() || staticMode && connectionIssue) return;
    serviceOffline = false;
    if (result) {
      const pending = result.sync?.pending;
      syncStatus(pending ? `${pending} 个接入请求正在重试${result.sync.events.some(e => e.status === 'pending' && e.error) ? '，请核对项目或来源设置' : ''}` : '');
      if (result.monitor) monitoring = result.monitor;
    } else syncStatus();
    if (!canRefreshView()) return;
    if (!result || result.revision > store.revision) {
      const latest = await api('state');
      if (current() && canRefreshView() && latest.revision > store.revision) {
        store = latest;
        renderAfterRefresh();
      }
      return;
    }
    if (result.revision === store.revision) {
      if (Array.isArray(result.subtasks)) project().subtasks = result.subtasks;
      if (result.metricProfile) project().metricProfile = result.metricProfile;
    }
    if (workspaceRoute(ui.page)) renderAfterRefresh();
  } catch (error) {
    if (session !== companion) return;
    if (staticMode) {
      if (error.bridge || !store || connectionIssue) companionStatus(error.bridge || 'offline');
      return;
    }
    serviceOffline = true;
    syncStatus('本机服务暂时断开，正在自动重连；当前显示上次读取的记录。');
  } finally { workspaceBusy = false; }
}

try {
  const page = pageFromHash();
  if (validPage(page)) ui.page = page;
  if (staticMode && companion.enabled) {
    await refreshWorkspace();
  } else {
    const next = await api('state');
    const active = next.projects.find(p => p.id === next.activeProjectId) || next.projects[0];
    if (active) monitoring = (await api(workspacePath(active.id))).monitor;
    if (!staticMode) await refreshMonitorAliases();
    store = next;
    render();
  }
} catch (error) {
  $('#app').innerHTML = `<main class="boot">${icon('info')}<h2>无法打开本地工作台</h2><p>${esc(friendlyError(error))}</p><p>请重新启动研迹，再刷新此页。</p><button class="button secondary" data-action="reload-page">重新连接</button></main>`;
}
setInterval(refreshWorkspace, 5000);
