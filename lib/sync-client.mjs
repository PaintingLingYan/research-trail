import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { delay } from './service.mjs';
import {readSyncEvent} from './sync-queue.mjs';
import {monitorBindingId,sameMonitorBinding} from './run-journal.mjs';

export async function submitSync({dataDir,eventId,port=4317,timeoutMs=15000}) {
  const base=`http://127.0.0.1:${port}`;
  try { await fetch(base+'/api/sync/retry',{method:'POST',signal:AbortSignal.timeout(2000)}); } catch {}
  const began=Date.now();
  let event;
  do {
    event=await readSyncEvent(dataDir,eventId);
    if(event.status==='applied')break;
    await delay(250);
  }while(Date.now()-began<timeoutMs);
  if(event.status!=='applied')return {status:'pending',queued:true,eventId,error:event.error || '本机服务暂不可用，恢复后自动接入。'};
  if(event.kind!=='subtask')return {status:'applied',eventId,...event.receipt};
  try {
    let w;
    try {
      const r=await fetch(base+'/api/workspace?projectId='+encodeURIComponent(event.input.projectId),{signal:AbortSignal.timeout(2500)});
      if(!r.ok)throw new Error();
      w=await r.json();
    } catch {
      // Sandboxed chats can write the outbox but may not connect to localhost.
      // The service's atomic state and monitor cache are equivalent read-back evidence.
      const state=JSON.parse(await readFile(path.join(dataDir,'state.json'),'utf8'));
      let monitor={sources:{}};
      try {monitor=JSON.parse(await readFile(path.join(dataDir,'monitor-state.json'),'utf8'));}catch{}
      w={subtasks:state.projects.find(p=>p.id===event.input.projectId)?.subtasks || [],monitor};
    }
    const t=w.subtasks.find(t=>t.id===event.receipt.taskId);
    const bindings=event.input.monitors || [];
    if(!t || bindings.some(m=>!t.monitors.some(x=>sameMonitorBinding(x,m))))throw new Error();
    const observed=bindings.filter(m=>{
      const source=w.monitor.sources[monitorBindingId(m)];
      return source?.connected && source.items?.some(i=>!i.collection_error && (m.path?i.run===m.path || i.parent_run===m.path:true));
    }).length;
    const structured=bindings.filter(m=>m.journalRunId);
    const progressSynced=structured.length>0 && structured.every(m=>w.monitor.sources[monitorBindingId(m)]?.syncState==='synced');
    return {status:'applied',eventId,projectId:event.input.projectId,taskId:t.id,bindingVerified:true,
      observed,expected:bindings.length,remoteReadVerified:bindings.length>0 && observed===bindings.length,
      ...(structured.length ? {progressSynced} : {}),
      message:!bindings.length?'子任务已保存。':structured.length && !progressSynced?'已接入，等待可补传的运行记录。':
        observed===bindings.length?'已接入并成功读取实验状态。':'已接入，等待下一次服务器读取。'};
  } catch { return {status:'pending',queued:true,eventId,message:'绑定已保存，等待服务恢复后核对。'}; }
}
