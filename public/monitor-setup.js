import { localAliases } from './local-monitor-aliases.js';
export const MONITOR_ALIASES = [...localAliases];
export function configureMonitorAliases(aliases) {
  MONITOR_ALIASES.splice(0, MONITOR_ALIASES.length, ...aliases);
}
export const validMonitorPath = value => typeof value==='string' && value.length<=1500
  && /^\/[a-zA-Z0-9_./-]+$/.test(value) && value.includes('/codex-work/') && !value.split('/').includes('..');
export function recordedAlias(server) {
  if(typeof server!=='string')return null;
  const matches=MONITOR_ALIASES.filter(alias=>server===alias || server.startsWith(alias+' ') || server.startsWith(alias+'(') || server.startsWith(alias+'·'));
  return matches.length===1?matches[0]:null;
}
const identity=(alias,path)=>JSON.stringify([alias,path]);
export function detectedMonitorRuns(project,task,definitions=[]) {
  const linked=new Set(task.runIds || []),seen=new Set();
  const bound=new Set((task.monitors || []).map(m=>{
    const source=definitions.find(s=>s.id===m.sourceId);
    return identity(m.alias || source?.alias,m.path || source?.path);
  }));
  return project.runs.filter(r=>linked.has(r.id)).slice().sort((a,b)=>(Date.parse(b.startedAt)||0)-(Date.parse(a.startedAt)||0)).flatMap(run=>{
    const alias=recordedAlias(run.server),path=run.path;
    if(!alias || !validMonitorPath(path) || seen.has(identity(alias,path)))return [];
    seen.add(identity(alias,path));
    const variant=project.variants.find(v=>v.id===run.variantId),folder=path.split('/').at(-2);
    const title=variant?.name && !/^(?:RUN|运行记录|从 RUN\.md 识别的运行记录)$/i.test(variant.name)?variant.name:folder.replaceAll('__',' · ').replaceAll('_',' ');
    return [{id:run.id,alias,path,title,runName:run.name,state:run.state,bound:bound.has(identity(alias,path))}];
  });
}
export function addDetectedMonitors(project,task,selectedIds,existing,definitions=[]) {
  const candidates=detectedMonitorRuns(project,task,definitions),monitors=existing.slice();
  const seen=new Set(monitors.map(m=>{
    const source=definitions.find(s=>s.id===m.sourceId);
    return identity(m.alias || source?.alias,m.path || source?.path);
  }));
  for(const id of new Set(selectedIds)) {
    const candidate=candidates.find(c=>c.id===id);
    if(!candidate)throw new Error('选中的运行记录已变化，请重新打开监控设置。');
    const key=identity(candidate.alias,candidate.path);
    if(!seen.has(key)) {seen.add(key);monitors.push({alias:candidate.alias,path:candidate.path});}
  }
  if(monitors.length>200)throw new Error('每个子任务最多绑定 200 个监控源。');
  return monitors;
}
