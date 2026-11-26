export const terminalStates = ['completed_verified', 'completed', 'ended', 'results_available', 'failed', 'interrupted'];
export const experimentCompleted = item => ['completed_verified','completed','ended','results_available'].includes(item.state)
  && !(item.exit_code != null && item.exit_code !== 0);
export const completionKey = row => row.item.completionId || JSON.stringify([row.sourceId,row.item.run,'completed']);
export const observationKey = row => JSON.stringify([row.sourceId,row.item.run]);
export function experimentEntryKey(row) {
  if (row.source.mode==='record') return JSON.stringify(['record',row.item.recordId]);
  if (row.source.mode==='journal') return JSON.stringify(['journal',row.item.runId]);
  if (row.source.server && row.item.run) return JSON.stringify(['run',row.source.server,row.item.run]);
  return observationKey(row);
}
function runsAtLocation(runs, server, path) {
  if (!server || !path) return [];
  return runs.filter(run=>run.path===path && (recordedAlias(run.server) || run.server)===server);
}
function linkedRun(row, runs) {
  const byId=runs.find(run=>run.id===(row.item.recordId || row.item.runId));
  if (byId || row.source.mode==='record') return byId;
  const matches=runsAtLocation(runs,row.source.server,row.item.run);
  return matches.length===1 ? matches[0] : undefined;
}
export function experimentEntryKeys(row, runs) {
  const keys = [experimentEntryKey(row)];
  const run=linkedRun(row,runs);
  if (run && row.source.mode!=='record') keys.push(experimentEntryKey(recordObservation(run)));
  if (run && row.source.mode==='record') {
    const alias=recordedAlias(run.server);
    if (runsAtLocation(runs,alias,run.path).length===1) keys.push(JSON.stringify(['run',alias,run.path]));
  }
  return keys;
}
export function relatedExperimentRows(task, runs, rows) {
  const excluded = new Set(task.excludedExperiments);
  const byRun = new Map(rows.map(row=>[linkedRun(row,runs)?.id,row]));
  const linked = runs.filter(run=>task.runIds?.includes(run.id) &&
      !experimentEntryKeys(recordObservation(run),runs).some(key=>excluded.has(key)))
    .sort((a,b)=>(Date.parse(b.startedAt)||0)-(Date.parse(a.startedAt)||0))
    .map(run=>byRun.get(run.id) || recordObservation(run));
  const linkedKeys = new Set(linked.map(experimentEntryKey));
  const journals = rows.filter(row=>row.source.mode==='journal' && !linkedKeys.has(experimentEntryKey(row)));
  return [...journals.sort((a,b)=>Date.parse(b.item.started)-Date.parse(a.item.started)), ...linked];
}
export function findTaskExperiment(task, sources, runs, key) {
  const {rows} = taskProgress(task,sources,runs);
  return rows.find(row=>experimentEntryKey(row)===key) ||
    relatedExperimentRows(task,runs,rows).find(row=>experimentEntryKey(row)===key);
}
// Legacy discovery packages have an exact provenance marker, so old imports can
// be recognized without guessing from experiment names or rewriting their data.
export const isDiscoveryRun = run => run.recordOrigin === 'discovery' || run.reason === '状态来自 RUN.md；未推断算法关系或结果指标。';
export const recordsOnlyProject = p => p.runs.length>0 && p.runs.every(isDiscoveryRun) && !p.snapshots?.length;
export const projectCounts = p => recordsOnlyProject(p) ? `${p.runs.length} 条历史运行记录` : `${p.variants.length} 个方案 · ${p.runs.length} 次运行`;
export function sortedArchive(rows, task, order='desc') {
  const time=row=>[task.completionReadAt?.[completionKey(row)],row.item.completedObservedAt,row.item.finished,row.item.status_updated,row.item.endedAt]
    .map(Date.parse).find(Number.isFinite) || 0;
  return rows.slice().sort((a,b)=>(time(a)-time(b))*(order==='asc'?1:-1));
}
export function taskProgress(task, sources, runs = []) {
  const rows = taskObservations(task,sources);
  if (!(task.monitors || []).length) for (const run of runs.filter(r=>task.runIds?.includes(r.id))) {
    rows.push(recordObservation(run));
  }
  const excluded = new Set(task.excludedExperiments);
  const visible = excluded.size ? rows.filter(row=>!experimentEntryKeys(row,runs).some(key=>excluded.has(key))) : rows;
  const completed = visible.filter(r=>!r.item.historyOnly && experimentCompleted(r.item));
  const unread = completed.filter(r=>!(task.readCompletions || []).includes(completionKey(r)));
  const archived = completed.filter(r=>(task.readCompletions || []).includes(completionKey(r)));
  const retried = new Set(rows.map(r=>r.item.retryOf).filter(Boolean));
  const active = visible.filter(r=>!r.item.historyOnly && !experimentCompleted(r.item) &&
    !(['failed','interrupted'].includes(r.item.state) && retried.has(r.item.runId)));
  const running = active.filter(r=>r.source.mode!=='record' && r.item.state && !['failed','interrupted','unknown','planned','queued','pending'].includes(r.item.state)
    && (r.source.mode!=='journal' || !journalIssue(r.source,r.item,Date.now()))
    && !r.item.state.startsWith('waiting') && r.item.pid_alive !== false && !(r.item.exit_code != null && r.item.exit_code !== 0));
  return {rows:visible,completed,unread,archived,active,running};
}
function journalIssue(source,item,now) {
  if (source.syncState==='gap' || source.syncState==='invalid') return {kind:'source',reason:'运行记录有缺失或格式有误',suggestion:'请核对原运行记录，已读取的进度会保留。'};
  if (source.syncState==='offline') return {kind:'connection',reason:'同步暂时断开',suggestion:'来源恢复后会继续补传已保存的记录。'};
  if (source.syncState==='waiting') return {kind:'source',reason:'等待首条运行记录',suggestion:'运行记录写入后会自动显示。'};
  if (source.syncState==='backlog') return {kind:'source',reason:'正在补传运行记录',suggestion:'稍后可看到最新进度。'};
  if (now-Date.parse(source.checked || '')>150000) return {kind:'stale',reason:'同步检查过期',suggestion:'可以立即检查同步状态。'};
  const heartbeatWindow=(item?.heartbeatSeconds || 60)*3000;
  if (item?.executionState==='running' && item.heartbeatAt &&
      now-Date.parse(item.heartbeatAt)>heartbeatWindow)
    return {kind:'stale',reason:'运行心跳超时',suggestion:'运行状态待确认，上次进度仍保留。'};
  if (item?.executionState==='running' && !item.heartbeatAt && !item.heartbeatSeconds)
    return {kind:'unconfirmed',reason:'运行状态待确认',suggestion:'当前展示已记录的进度。'};
  return null;
}
export function recordObservation(run) {
  return {sourceId:'record',source:{mode:'record',server:run.server,connected:true,checked:run.checkedAt || run.endedAt},item:{run:run.path || run.id,recordId:run.id,name:run.name,state:run.state,historyOnly:isDiscoveryRun(run),exit_code:run.exitCode,endedAt:run.endedAt,completionId:'record:'+run.id}};
}
export function observationStatus(item, source, now = Date.now()) {
  if (source?.mode === 'record') {
    if (item.state === 'failed' || item.exit_code != null && item.exit_code !== 0) return {label:'历史失败记录',tone:'neutral'};
    if (item.state === 'interrupted') return {label:'历史中断记录',tone:'neutral'};
    if (experimentCompleted(item)) return {label:'记录为已结束',tone:'green'};
    return {label:item.state==='running'?'记录为运行中':'历史记录 · 状态待核实',tone:'neutral'};
  }
  // A recorded outcome remains valid when collection stops or a later connection fails.
  if (item.state === 'interrupted') return { label: '已中断', tone: 'red' };
  if (item.state === 'failed' || item.exit_code != null && item.exit_code !== 0) return { label: '运行失败', tone: 'red' };
  if (item.verificationState==='rejected') return {label:'核验未通过',tone:'amber'};
  if (experimentCompleted(item)) return { label: item.state === 'results_available' ? '结果已生成' : item.verified || item.state === 'completed_verified' ? '已校验完成' : '已结束', tone: 'green' };
  if (source?.mode==='journal') {
    const issue=journalIssue(source,item,now);
    return issue ? {label:issue.reason,tone:'amber'} : {label:'运行中',tone:'purple'};
  }
  const checkedAge = now - Date.parse(source?.checked || '');
  if (!source?.connected) return { label: source?.attemptedAt ? '连接失败' : '等待首次检查', tone: 'amber' };
  if (!Number.isFinite(checkedAge) || checkedAge > 150000) return { label: '检查已过期', tone: 'amber' };
  if (item.process_confirmed && item.pid_alive === false) return { label: '进程已停止', tone: 'red' };
  if (item.pid_alive === false && item.state !== 'unknown') return { label: '未发现运行进程', tone: 'amber' };
  if (item.state === 'unknown' || !item.state) return { label: '状态未知', tone: 'neutral' };
  if (item.stalled) return {label:'进度停滞待检查',tone:'amber'};
  if (item.state.startsWith('waiting') || ['pending','planned','queued'].includes(item.state)) return {label:'排队等待',tone:'neutral'};
  const phase={feature_extraction:'提取特征中',starting_extraction:'准备提取特征',fivefold_head_training:'五折训练中',environment_preparation:'准备环境中',preflight_or_waiting_data:'准备数据中'}[item.state];
  if(phase)return {label:phase,tone:'purple'};
  if(['training','running'].includes(item.state))return {label:'运行中',tone:'purple'};
  return { label: item.pid_alive ? '运行中' : '等待运行', tone: 'purple' };
}
export function taskObservations(task, sources) {
  const seen = new Set(), out = [];
  for (const binding of task.monitors || []) {
    const source = sources[binding.sourceId];
    for (const item of source?.items || []) {
      const key = binding.sourceId + item.run;
      if (seen.has(key) || binding.runPrefix && !item.run?.startsWith(binding.runPrefix)) continue;
      seen.add(key); out.push({ item, source, sourceId: binding.sourceId });
    }
  }
  return out;
}
export function progressOf(item) {
  if (item.journalProgress) {
    const {current,total,unit,phase}=item.journalProgress;
    return {current,total,unit,phase,percent:current/total*100};
  }
  const pair = item.expected_bytes > 0 ? [item.verified_bytes || 0, item.expected_bytes, 'bytes']
    : item.total_folds > 0 && item.training_phase==='fold_training' ? [item.completed_folds || 0,item.total_folds,'folds']
    : item.total_cases > 0 && item.prepared != null ? [item.prepared, item.total_cases, 'cases']
    : item.total_folds > 0 ? [item.completed_folds || 0, item.total_folds, 'folds']
    : item.total_epochs > 0 && item.latest_epoch != null ? [item.latest_epoch, item.total_epochs, 'epochs'] : null;
  return pair && { current: pair[0], total: pair[1], unit: pair[2], percent: Math.max(0, Math.min(100, pair[0] / pair[1] * 100)) };
}

export function monitorIssue(source, item, now = Date.now()) {
  if (source?.mode === 'record') return null;
  if (source?.mode === 'journal') {
    const issue=journalIssue(source,item,now);
    if (issue && (!item || !terminalStates.includes(item.state) || ['gap','invalid','backlog'].includes(source.syncState))) return issue;
    if (item?.verificationState==='rejected') return {kind:'verification',reason:'结果核验未通过',suggestion:'可打开实验详情，查看结果来源。'};
  }
  if (item && experimentCompleted(item)) return null;
  if (item?.state === 'interrupted' || item?.process_confirmed && item.pid_alive === false) return {kind:'run', reason:'实验已停止', suggestion:'请查看实验详情，确认停止原因；网页不会自动重启实验。'};
  if (item?.state === 'failed' || item?.exit_code != null && item.exit_code !== 0) return {kind:'run', reason:'实验运行失败', suggestion:'请查看实验详情，核对运行记录后再决定是否重跑。'};
  if (source?.connected === false && source.attemptedAt) {
    const error = source.error || '';
    if (/身份验证|permission denied|publickey|identity/i.test(error)) return {kind:'auth', reason:'服务器身份验证未通过', suggestion:'请先在本机确认该服务器能正常登录；服务器选错时可修改监控来源。'};
    if (/无法启动|not found|ENOENT/i.test(error)) return {kind:'ssh', reason:'本机 SSH 未能启动', suggestion:'请检查本机是否已安装并启用 OpenSSH，然后重试。'};
    if (/格式|状态读取|未返回|响应超过/i.test(error)) return {kind:'source', reason:'暂时无法读取实验状态', suggestion:'重试后仍失败，请核对监控目录，或联系维护者检查状态采集器。'};
    return {kind:'connection', reason:/超时|timeout/i.test(error)?'读取服务器超时':'暂时连不上服务器', suggestion:'请检查网络或 VPN 后重试；上次记录仍会保留。'};
  }
  if (source?.connected && now-Date.parse(source.checked || '')>150000) return {kind:'stale', reason:'状态尚未更新', suggestion:'可重新检查；若持续无更新，请确认本地研迹服务仍在运行。'};
  if (item?.stalled && item.state && item.state!=='unknown') return {kind:'stalled', reason:'实验进度较长时间未变化', suggestion:'可先重新检查，再查看实验详情确认运行情况。'};
  if (source?.connected && item?.state==='unknown') return {kind:'source',reason:'已连接，暂未识别到运行状态',suggestion:'请核对是否绑定本次运行目录；仍无状态时，可让实验对话补充状态记录。'};
  return null;
}

export function taskIssues(task, sources, runs=[]) {
  const progress=taskProgress(task,sources,runs), issues=[];
  const observed = task.excludedExperiments?.length ? new Set(taskObservations(task,sources).map(r=>r.sourceId)) : new Set();
  for (const binding of task.monitors || []) {
    const source=sources[binding.sourceId];
    const rows=progress.active.filter(r=>r.sourceId===binding.sourceId);
    const all=progress.rows.filter(r=>r.sourceId===binding.sourceId);
    if (!all.length && observed.has(binding.sourceId)) continue;
    if (!source && binding.journalRunId && !issues.some(i=>i.kind==='source')) {
      issues.push({kind:'source',reason:'等待首条运行记录',suggestion:'研迹将在下一次检查时读取。',server:''});
    }
    for (const row of rows.length?rows:all.length?(source?.mode==='journal'?all.filter(r=>experimentCompleted(r.item)):[]):[{item:undefined}]) {
      const issue=monitorIssue(source,row.item);
      if (issue && !issues.some(i=>i.kind===issue.kind && i.server===source?.server)) issues.push({...issue,server:source?.server || ''});
    }
  }
  return issues;
}
import {recordedAlias} from './monitor-setup.js';

