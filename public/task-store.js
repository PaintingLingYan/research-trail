import { randomUUID } from './record-id.js';
import { taskProgress, completionKey, findTaskExperiment, experimentEntryKeys } from './monitor-domain.js';

export const TASK_TYPES = ['experiment', 'validation', 'migration', 'analysis', 'other'];
export function saveSubtask(state, projectId, input, resolveBindings) {
  const p = state.projects.find(p => p.id === projectId);
  if (!p) throw new Error('项目不存在。');
  p.subtasks ||= [];
  const existing = input.id ? p.subtasks.find(t => t.id === input.id) : null;
  if (input.id && !existing) throw new Error('子任务不存在。');
  if (typeof input.title !== 'string' || !input.title.trim() || input.title.trim().length > 100) throw new Error('子任务名称需要 1—100 个字符。');
  if (!TASK_TYPES.includes(input.type)) throw new Error('子任务类型无效。');
  if (input.description != null && (typeof input.description !== 'string' || input.description.length > 3000)) throw new Error('说明最多 3000 个字符。');
  const runIds = input.runIds ?? existing?.runIds ?? [];
  if (!Array.isArray(runIds) || runIds.some(id => !p.runs.some(r => r.id === id))) throw new Error('关联运行不属于当前项目。');
  const monitors = input.monitors ?? existing?.monitors ?? [];
  if (!Array.isArray(monitors) || monitors.length > 200) throw new Error('每个子任务最多绑定 200 个监控源。');
  const bindings = resolveBindings(state, p, existing, monitors);
  const key = typeof input.key === 'string' ? input.key.trim().slice(0, 160) : existing?.key || '';
  const keyed = key && p.subtasks.find(t => t.key === key && t.id !== existing?.id);
  if (keyed) return { task: keyed, duplicate: true };
  const now = new Date().toISOString();
  const task = { id: existing?.id || randomUUID(), key, title: input.title.trim(), type: input.type,
    description: input.description ?? existing?.description ?? '', runIds: [...new Set(runIds)],
    monitors: [...new Map(bindings.map(m=>[m.sourceId+'\n'+m.runPrefix,m])).values()], completed: input.completed === undefined ? existing?.completed || false : input.completed === true,
    readCompletions: existing?.readCompletions || [],
    completionReadAt: existing?.completionReadAt || {},
    excludedExperiments: existing?.excludedExperiments || [],
    createdAt: existing?.createdAt || now, updatedAt: now };
  if (existing) p.subtasks[p.subtasks.indexOf(existing)] = task;
  else p.subtasks.push(task);
  state.revision++;
  state.events.push({ id: randomUUID(), type: 'subtask-save', projectId, taskId: task.id, at: now,
    before: existing ? structuredClone(existing) : null, after: structuredClone(task) });
  return { task, duplicate: false };
}

export function deleteSubtask(state, projectId, taskId) {
  const p=state.projects.find(p=>p.id===projectId), task=p?.subtasks?.find(t=>t.id===taskId);
  if(!task) throw new Error('子任务不存在。');
  const at=new Date().toISOString();
  state.deletedSubtasks ||= [];
  state.deletedSubtasks.push({projectId,task:structuredClone(task),deletedAt:at});
  p.subtasks=p.subtasks.filter(t=>t.id!==taskId);
  state.events.push({id:randomUUID(),type:'subtask-delete',projectId,taskId,at});
  state.revision++;
}
export function readSubtask(state, projectId, taskId, keys, sources) {
  const p=state.projects.find(p=>p.id===projectId), task=p?.subtasks?.find(t=>t.id===taskId);
  if(!task) throw new Error('子任务不存在。');
  if(!Array.isArray(keys) || keys.length>10000 || keys.some(k=>typeof k!=='string')) throw new Error('已读标识无效。');
  const valid=new Set(taskProgress(task,sources,p.runs).completed.map(completionKey));
  const next=[...new Set([...(task.readCompletions || []),...keys.filter(k=>valid.has(k))])];
  if(next.length!==(task.readCompletions || []).length) {
    const at=new Date().toISOString(),before=new Set(task.readCompletions || []);
    task.completionReadAt ||= {};
    for(const key of next)if(!before.has(key))task.completionReadAt[key]=at;
    task.readCompletions=next;state.revision++;
  }
}

export function deleteTaskExperiment(state, projectId, taskId, key, sources) {
  const p=state.projects.find(p=>p.id===projectId), task=p?.subtasks?.find(t=>t.id===taskId);
  if(!task) throw new Error('子任务不存在。');
  if(typeof key!=='string' || !key || key.length>8192) throw new Error('实验标识无效。');
  if(task.excludedExperiments?.includes(key)) return;
  const row=findTaskExperiment(task,sources,p.runs,key);
  if(!row) throw new Error('运行记录暂不可用，请刷新。');
  task.excludedExperiments=[...new Set([...(task.excludedExperiments || []),...experimentEntryKeys(row,p.runs)])];
  state.revision++;
  state.events.push({id:randomUUID(),type:'subtask-experiment-delete',projectId,taskId,key,at:new Date().toISOString()});
}
