import { demoBundle, templateBundle } from './demo-fixture.js';
import { createProjectModel, stamp } from './project-model.js';
import { randomUUID } from './record-id.js';
import { applyReproductionOperation } from './reproduction-store.js';
import { saveSubtask, deleteSubtask, readSubtask, deleteTaskExperiment } from './task-store.js';

export const STATIC_STATE_KEY = 'research-trail:static-state:v1';
const bridgeNeeded = '实时 SSH 监控与自动识别需连接本地助手。';

// Browser-local fingerprints are used for import deduplication, not authentication.
function fingerprint(value) {
  const input = JSON.stringify(value);
  let a = 0x243f6a88, b = 0x85a308d3, c = 0x13198a2e, d = 0x03707344;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    a = Math.imul(a ^ ch, 0x9e3779b1);
    b = Math.imul(b ^ ch, 0x85ebca77);
    c = Math.imul(c ^ ch, 0xc2b2ae3d);
    d = Math.imul(d ^ ch, 0x27d4eb2f);
  }
  return [a, b, c, d].map(word => (word >>> 0).toString(16).padStart(8, '0')).join('');
}
const { validateBundle, mergeImport, saveMetricProfile, renameProject, deleteProject, restoreProject, editVariant } =
  createProjectModel(fingerprint, randomUUID);
const monitorState = () => ({ sources: {}, polling: false });
function initializeTasks(project) {
  if (Array.isArray(project.subtasks)) return;
  const now = stamp();
  const task = (id, title, type, runIds) => ({
    id, title, type, runIds, monitors: [], completed: false, description: '', createdAt: now, updatedAt: now,
  });
  project.subtasks = [task('main-experiments', '主实验迭代', 'experiment', project.runs.map(run => run.id))];
  if (project.demo) project.subtasks.push(task('external-validation', '外部验证', 'validation', []));
}

function demoState() {
  const project = validateBundle(demoBundle());
  initializeTasks(project);
  const state = { schemaVersion: 1, projectLayoutVersion: 2, revision: 1, activeProjectId: project.id, projects: [project],
    imports: [], events: [], notes: [
      { id: 'demo-stage-note', projectId: project.id, variantId: 'pretrain', type: 'observation',
        body: '示例观察：纳入第五折之后，预训练方案的优势减弱。继续核对分折结果。', snapshotIds: ['s-pre-full'],
        createdAt: '2025-11-08T10:00:00Z', author: '演示记录' },
      { id: 'demo-protocol-note', projectId: project.id, variantId: 'low-lr', type: 'question',
        body: '示例问题：需要补齐低学习率方案的预处理记录。', snapshotIds: [], createdAt: '2025-11-08T10:00:00Z', author: '演示记录' },
    ] };
  const at = '2025-11-08T10:00:00Z';
  const apply = (operation, fields) => applyReproductionOperation(state, operation, { projectId: project.id, ...fields }, at);
  const { reproductionId } = apply('save', { title: 'MultiModal-Net', year: 2025, sourceLabel: '虚构论文 · 演示用' });
  for (const [name, metric, paperValue, variantId, measuredValue] of [
    ['Table 1 · 主实验五折 · AUC','auc',.722,'base'],
    ['Table 1 · 热图预训练 · AUC','auc',.75,'pretrain'],
    ['Table 1 · 低学习率阶段 · AUC','auc',.76,'low-lr'],
    ['Table 1 · 多中心宏平均 · AUC','auc',.81,'',.8107],
    ['Table 2 · 外部队列 · AP','ap',.63,'low-lr'],
    ['Table 2 · 独立队列 · AUC','auc',.70,''],
  ]) apply('target', { reproductionId, name, metric, paperValue, variantId, measuredValue,
    ...(measuredValue ? { measuredSource: '多中心汇总示例' } : {}) });
  const paper = project.reproductions[0];
  paper.checks = [
    ['数据与划分','患者分组','demo-patient-5fold-seed42','','pending','protocol.split'],
    ['训练与随机性','随机种子','42','','pending','seed'],
    ['训练与随机性','起始学习率','0.0002','','pending','learning_rate'],
    ['模型与代码','融合方式','门控融合','直接融合','bad',''],
    ['数据与划分','缺失模态处理','','排除缺失病例','unknown',''],
    ['评估与环境','聚合方式','逐折均值','逐折均值','good',''],
    ['评估与环境','外部队列来源','独立中心','','pending',''],
  ].map(([group,name,paperValue,ownValue,status,configKey], index) => ({ id: 'demo-check-' + index, key: 'demo-check-' + index,
    group,name,paperValue,ownValue,status,configKey,targetId:'',source:'ai',manualLocked:false,updatedAt:at }));
  return state;
}
function getStorage() { try { return globalThis.localStorage; } catch { return undefined; } }

export function createBrowserEngine(storage = getStorage()) {
  let memory;
  function read() {
    try {
      const raw = storage?.getItem(STATIC_STATE_KEY);
      if (raw) {
        const value = JSON.parse(raw);
        if (Array.isArray(value.projects) && Array.isArray(value.notes) && Array.isArray(value.events)) return value;
      }
    } catch {}
    return memory ||= demoState();
  }
  function persist(next) {
    storage?.setItem(STATIC_STATE_KEY, JSON.stringify(next));
    memory = next;
  }
  const resetDemoState = () => { const next = demoState(); persist(next); return structuredClone(next); };
  async function browserApi(route, body) {
    const [endpoint, query = ''] = route.split('?');
    const params = new URLSearchParams(query);
    let state = structuredClone(read());
    const project = state.projects.find(p => p.id === (body?.projectId || params.get('projectId') || state.activeProjectId));
    const requireProject = () => { if (!project) throw new Error('项目不存在。'); };
    switch (endpoint) {
      case 'state': return state;
      case 'health': return { application: 'research-trail', version: '0.1.0' };
      case 'workspace':
        requireProject();
        return { projectId: project.id, revision: state.revision, subtasks: project.subtasks || [], metricProfile: project.metricProfile,
          monitor: monitorState(), sync: { pending: 0, applied: 0, events: [] } };
      case 'template': return templateBundle();
      case 'demo': return { schemaVersion: 1, project: demoState().projects[0] };
      case 'monitor/sources': case 'monitor/aliases': return [];
      case 'monitor/refresh': case 'discovery': case 'discovery/sources': case 'discovery/import': throw new Error(bridgeNeeded);
    }
    if (!body || typeof body !== 'object') throw new Error('请求格式无效。');
    let result;
    if (/^reproductions\/(save|delete|apply-template|target|check)$/.test(endpoint)) {
      result = applyReproductionOperation(state, endpoint.split('/')[1], body);
    } else switch (endpoint) {
      case 'settings':
        requireProject();
        if (body.baselineId && !project.variants.some(v => v.id === body.baselineId)) throw new Error('基准方案不存在。');
        if (body.baselineId) {
          state.events.push({ id: randomUUID(), type: 'baseline', projectId: project.id, at: stamp(), before: project.baselineId, after: body.baselineId });
          project.baselineId = body.baselineId;
        }
        state.activeProjectId = project.id;
        state.revision++;
        break;
      case 'notes': {
        requireProject();
        if (!project.variants.some(v => v.id === body.variantId)) throw new Error('关联方案不存在。');
        const text = typeof body.body === 'string' ? body.body.trim() : '';
        if (!text || text.length > 12000) throw new Error('判断内容需要 1—12000 个字符。');
        const snapshotIds = Array.isArray(body.snapshotIds) ? body.snapshotIds : [];
        if (snapshotIds.some(id => !project.snapshots.some(snapshot => snapshot.id === id))) throw new Error('关联快照不存在。');
        if (body.revisesId && !state.notes.some(note => note.id === body.revisesId && note.projectId === project.id && note.variantId === body.variantId)) {
          throw new Error('原判断记录不存在。');
        }
        state.notes.push({ id: randomUUID(), projectId: project.id, variantId: body.variantId, body: text, snapshotIds,
          type: ['observation','question','decision'].includes(body.type) ? body.type : 'observation',
          createdAt: stamp(), author: '我', revisesId: body.revisesId || null });
        state.revision++;
        break;
      }
      case 'projects/rename': state = renameProject(state, body.projectId, body.name); break;
      case 'projects/delete': state = deleteProject(state, body.projectId); break;
      case 'projects/restore': state = restoreProject(state, body.id); break;
      case 'projects/metric-profile': saveMetricProfile(state, body.projectId, body); break;
      case 'variants/edit': state = editVariant(state, body.projectId, body.variantId, body); break;
      case 'parent': {
        const variant = project?.variants.find(v => v.id === body.variantId);
        state = editVariant(state, body.projectId, body.variantId, { name: variant?.name, summary: variant?.summary || '', parentId: body.parentId });
        break;
      }
      case 'import': {
        const previous = state.activeProjectId;
        const merged = mergeImport(state, body, body.targetProjectId || '');
        state = merged.state;
        for (const p of state.projects) initializeTasks(p);
        if (body.preserveActiveProject) state.activeProjectId = previous;
        result = { projectId: merged.projectId, duplicate: merged.duplicate, enriched: merged.enriched };
        break;
      }
      case 'subtasks':
        result = saveSubtask(state, body.projectId, body, (_state, _project, _existing, monitors) => {
          if (monitors.length) throw new Error(bridgeNeeded);
          return [];
        });
        break;
      case 'subtasks/delete': deleteSubtask(state, body.projectId, body.id); break;
      case 'subtasks/read': readSubtask(state, body.projectId, body.id, body.keys, {}); break;
      case 'subtasks/experiments/delete': deleteTaskExperiment(state, body.projectId, body.id, body.key, {}); break;
      default: throw new Error('在线演示不支持此操作。');
    }
    persist(state);
    return structuredClone(result ? { ...result, state } : state);
  }
  return { browserApi, resetDemoState };
}
let standalone;
const engine = () => standalone ||= createBrowserEngine();
export const browserApi = (...args) => engine().browserApi(...args);
export const resetDemoState = () => engine().resetDemoState();
