import { saveSubtask as saveTask } from '../public/task-store.js';
export { TASK_TYPES, deleteSubtask, readSubtask, deleteTaskExperiment } from '../public/task-store.js';
import {MONITOR_ALIASES,configureMonitorAliases,validMonitorPath} from '../public/monitor-setup.js';
import {validJournalId, monitorBindingId} from './run-journal.mjs';

import { loadSSHAliases } from './ssh-aliases.mjs';

export const SSH_ALIASES = MONITOR_ALIASES;
export function refreshSSHAliases() {
  configureMonitorAliases(loadSSHAliases());
  return SSH_ALIASES;
}
refreshSSHAliases();
export function initializeSubtasks(state) {
  let changed = false;
  for (const p of state.projects) {
    if (Array.isArray(p.subtasks)) continue;
    const task = (id, title, type, runIds, monitors = []) => ({
      id, title, type, description: '', completed: false, runIds, monitors,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    p.subtasks = [task('main-experiments', '主实验迭代', 'experiment', p.runs.map(r => r.id))];
    changed = true;
  }
  return changed;
}

export function saveSubtask(state, projectId, input) {
  return saveTask(state, projectId, input, resolveBindings);
}
function resolveBindings(state, _project, existing, monitors) {
  refreshSSHAliases();
  const bindings = monitors.map(m => {
    if (m.journalRunId !== undefined) {
      if (!validJournalId(m.journalRunId) || (m.alias != null || m.path != null) &&
          (!SSH_ALIASES.includes(m.alias) || !validMonitorPath(m.path))) throw new Error('结构化运行编号或监控目录无效。');
      return {sourceId:monitorBindingId(m),journalRunId:m.journalRunId,
        ...(m.alias ? {alias:m.alias,path:m.path} : {}),runPrefix:''};
    }
    if (!SSH_ALIASES.includes(m.alias) || !validMonitorPath(m.path)) {
      throw new Error('请选择已配置的服务器，并填写 codex-work 下的运行绝对路径。');
    }
    return { sourceId: `run:${m.alias}:${m.path}`, alias: m.alias, path: m.path, runPrefix: '' };
  });
  for (const m of bindings.filter(m=>m.journalRunId)) {
    const existingSource=state.projects.flatMap(project=>(project.subtasks || [])
      .filter(t=>t!==existing).flatMap(t=>t.monitors || [])).find(x=>x.sourceId===m.sourceId);
    if (existingSource && (existingSource.alias!==m.alias || existingSource.path!==m.path) ||
        bindings.some(x=>x.sourceId===m.sourceId && (x.alias!==m.alias || x.path!==m.path)))
      throw new Error('此运行编号已用于其他目录，请先核对原有绑定。');
  }
  return bindings;
}

export function monitorSources(state) {
  const sources = new Map();
  for (const p of state.projects) for (const t of p.subtasks || []) for (const m of t.monitors || []) {
    if (m.journalRunId) sources.set(m.sourceId,{id:m.sourceId,kind:'journal',runId:m.journalRunId,alias:m.alias,path:m.path});
    else if (m.alias && m.path) sources.set(m.sourceId, { id: m.sourceId, alias: m.alias, path: m.path, kind: 'run' });
  }
  return [...sources.values()];
}

