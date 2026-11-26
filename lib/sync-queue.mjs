import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, readdir } from 'node:fs/promises';
import path from 'node:path';
import { validateReproductionSync } from './reproductions.mjs';
export { applyReproductionSync } from './reproductions.mjs';
import { saveSubtask } from './subtasks.mjs';
import { sameMonitorBinding } from './run-journal.mjs';

export async function writeJSON(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  await writeFile(temp, JSON.stringify(value, null, 2));
  await rename(temp, file);
}
export async function enqueueSync(dataDir, kind, input) {
  if (!['subtask', 'discovery-source', 'discovery-candidate', 'reproduction'].includes(kind)) throw new Error('同步类型无效。');
  if (kind === 'reproduction') validateReproductionSync(input);
  const payload = structuredClone(input);
  delete payload.completed;
  const id = createHash('sha256').update(JSON.stringify([kind, payload])).digest('hex');
  const folder = path.join(dataDir, 'sync-outbox');
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, id + '.json');
  const event = { id, kind, input: payload, status: 'pending', attempts: 0, createdAt: new Date().toISOString() };
  try {return JSON.parse(await readFile(file,'utf8'));} catch(e) {if(e.code!=='ENOENT')throw e;}
  // A writer only publishes its own unique file, so sandboxed callers need no
  // hardlink privileges and can never overwrite a concurrently saved receipt.
  const submission=path.join(folder,id+'.'+randomUUID()+'.json');
  await writeJSON(submission,event);
  return event;
}
export async function readSyncEvent(dataDir,id) {
  if(!/^[a-f0-9]{64}$/.test(id))throw new Error('同步编号无效。');
  const folder=path.join(dataDir,'sync-outbox');
  try{return JSON.parse(await readFile(path.join(folder,id+'.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  const name=(await readdir(folder)).find(n=>n.startsWith(id+'.') && n.endsWith('.json'));
  if(!name)throw new Error('同步请求尚未保存。');
  return JSON.parse(await readFile(path.join(folder,name),'utf8'));
}
export function applySubtaskSync(state, event) {
  const input = event.input, p = state.projects.find(p => p.id === input.projectId);
  if (!p) throw new Error('项目不存在，请核对接入项目。');
  if (state.deletedSubtasks?.some(t => t.projectId === p.id && (t.task.id === input.id || input.key && t.task.key === input.key)))
    throw new Error('该子任务已删除，请重新选择接入位置。');
  const task = input.id ? p.subtasks.find(t => t.id === input.id) : p.subtasks.find(t => t.key === input.key);
  if (input.id && !task) throw new Error('子任务不存在。');
  // A replay after an interrupted acknowledgement must be a no-op.
  if (state.events.some(e => e.syncEventId === event.id)) return { task, duplicate: true };
  const monitors = [...(task?.monitors || [])];
  for (const m of input.monitors || []) if (!monitors.some(x=>sameMonitorBinding(x,m))) monitors.push(m);
  const { completed, ...metadata } = input;
  const result = saveSubtask(state, p.id, {
    ...metadata, ...(task ? {title:task.title,type:task.type,description:task.description} : {}), id: task?.id, monitors,
    runIds: [...new Set([...(task?.runIds || []), ...(input.runIds || [])])],
  });
  state.events.at(-1).syncEventId = event.id;
  return result;
}
export function createSyncQueue({ dataDir, apply, intervalMs = 5000, clock = () => Date.now() }) {
  let flight, timer;
  const folder = path.join(dataDir, 'sync-outbox');
  async function entries() {
    await mkdir(folder, { recursive: true });
    const files = (await readdir(folder)).filter(n => /^[a-f0-9]{64}(?:\.[a-f0-9-]{36})?\.json$/.test(n)).sort();
    const result = new Map();
    for (const name of files) {
      try {
        const event=JSON.parse(await readFile(path.join(folder,name),'utf8'));
        if(!result.has(event.id) || name===event.id+'.json')
          result.set(event.id,{file:path.join(folder,event.id+'.json'),event});
      }
      catch { /* A writer interrupted mid-create cannot affect the service. */ }
    }
    return [...result.values()];
  }
  function drain() {
    if (flight) return flight;
    flight = (async () => {
      for (const {file, event} of await entries()) {
        if (event.status !== 'pending' || Date.parse(event.nextAttemptAt || '') > clock()) continue;
        try {
          const receipt = await apply(event);
          await writeJSON(file, { ...event, status: 'applied', attempts: event.attempts + 1,
            appliedAt: new Date(clock()).toISOString(), receipt, error: undefined });
        } catch (error) {
          const attempts = event.attempts + 1;
          await writeJSON(file, { ...event, attempts, error: String(error.message).slice(0, 150),
            nextAttemptAt: new Date(clock() + Math.min(60000, 1000 * 2 ** Math.min(attempts, 6))).toISOString() });
        }
      }
    })().finally(() => { flight = null; });
    return flight;
  }
  return {
    drain,
    async snapshot() {
      const events = (await entries()).map(({event}) => event);
      return { pending: events.filter(e => e.status === 'pending').length,
        applied: events.filter(e => e.status === 'applied').length,
        events: events.map(({id, status, error, appliedAt, createdAt, receipt}) => ({id, status, error, appliedAt, createdAt, receipt})) };
    },
    start() { timer = setInterval(() => drain().catch(console.error), intervalMs); timer.unref(); return drain(); },
    stop() { clearInterval(timer); },
  };
}
