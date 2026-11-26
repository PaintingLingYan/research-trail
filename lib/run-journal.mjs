import path from 'node:path';
import { open, lstat, readdir } from 'node:fs/promises';
import { metricKeyValid, metricAggregationValid } from '../public/metric-profile.js';

export const validJournalId = id => typeof id === 'string' &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
export const monitorBindingId = binding => binding.journalRunId ? 'journal:' + binding.journalRunId :
  binding.alias ? `run:${binding.alias}:${binding.path}` : binding.sourceId;
export const sameMonitorBinding = (left,right) =>
  monitorBindingId(left)===monitorBindingId(right) &&
  left.alias===right.alias && left.path===right.path &&
  (left.runPrefix || '')===(right.runPrefix || '');
const string = (value, limit) => typeof value === 'string' && !!value.trim() && value.length <= limit;
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const relativeFile = value => string(value, 500) && value.split('/').every(part => part && part !== '..' && part !== '.') && !/[:\\\u0000-\u001f]/.test(value);
const invalid = () => { throw new Error('运行记录格式无效'); };

export function projectRunEvent(prior, event, runId) {
  const {schema, seq, type, data, at} = event || {};
  if (schema !== 1 || event.runId !== runId || !integer(seq,1,999999999) ||
      typeof at !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/.test(at) || !Number.isFinite(Date.parse(at)) ||
      !data || typeof data !== 'object' || Array.isArray(data)) invalid();
  if (seq <= (prior?.journalSeq || 0)) return prior;
  if (seq !== (prior?.journalSeq || 0) + 1 || (!prior !== (type === 'start'))) invalid();
  const item = {...prior, journalSeq:seq, status_updated:at};
  switch (type) {
    case 'start': {
      const {experimentCode, title, version, versionTitle, repetition, retryOf, recordId, heartbeatSeconds, changes} = data;
      if (!/^EXP\d{3,8}$/.test(experimentCode || '') || !string(title,100) ||
          !integer(version,1,99999999) || !string(versionTitle,100) || !integer(repetition,1,99999999) ||
          retryOf != null && (!validJournalId(retryOf) || retryOf === runId) ||
          recordId != null && !string(recordId,240) || heartbeatSeconds != null && !integer(heartbeatSeconds,5,86400) ||
          changes != null && !string(changes,2500)) invalid();
      Object.assign(item,{runId, experimentCode, title:title.trim(), version, versionTitle:versionTitle.trim(), repetition, retryOf,
        recordId, heartbeatSeconds, executionState:'running', heartbeatAt:at, started:at, state:'running',
        algorithm_notes:changes ? [{label:'本版改动',text:changes}] : []});
      break;
    }
    case 'heartbeat':
      if (item.executionState !== 'running') invalid();
      item.heartbeatAt = at;
      break;
    case 'progress': {
      const {current,total,unit,phase} = data;
      if (item.executionState !== 'running' || !Number.isFinite(current) || !Number.isFinite(total) ||
          current < 0 || total <= 0 || current > total || !string(unit,30) || !string(phase,70)) invalid();
      Object.assign(item,{journalProgress:{current,total,unit,phase},heartbeatAt:at});
      break;
    }
    case 'metric': {
      const {name,value,unit,scope,step,metricKey,aggregation} = data;
      if (!string(name,70) || !Number.isFinite(value) || !string(unit,30) || !string(scope,100) ||
          metricKey !== undefined && (!metricKeyValid(metricKey) || !metricAggregationValid(aggregation)) ||
          aggregation !== undefined && metricKey===undefined ||
          step != null && !integer(step,0,Number.MAX_SAFE_INTEGER)) invalid();
      const metric = {name,value,unit,scope,step,...(metricKey?{metricKey,aggregation}:{})};
      const metrics = (item.journalMetrics || []).filter(x=>x.scope!==scope ||
        (metricKey ? x.metricKey!==metricKey || x.aggregation!==aggregation : x.metricKey || x.name!==name || x.unit!==unit));
      item.journalMetrics = [...metrics.slice(-119),metric];
      break;
    }
    case 'result':
      if (!relativeFile(data.path)) invalid();
      Object.assign(item,{resultSeq:seq,resultFile:data.path,verificationState:'pending'});
      break;
    case 'finish':
      if (item.executionState !== 'running' || !integer(data.exitCode,-255,255) ||
          data.interrupted != null && typeof data.interrupted !== 'boolean' ||
          data.interrupted && data.exitCode===0) invalid();
      Object.assign(item,{executionState:data.interrupted?'interrupted':data.exitCode===0?'succeeded':'failed',
        exit_code:data.exitCode, finished:at, finishSeq:seq});
      break;
    case 'verification':
      if (data.resultSeq !== item.resultSeq || !item.resultSeq || item.executionState !== 'succeeded' ||
          !['verified','rejected'].includes(data.status)) invalid();
      item.verificationState = data.status;
      break;
    default: invalid();
  }
  const succeeded = item.executionState === 'succeeded';
  item.state = succeeded ? item.verificationState === 'verified' ? 'completed_verified' : item.resultSeq ? 'results_available' : 'ended' : item.executionState;
  item.completionId = succeeded ? `journal:${runId}:${item.resultSeq || item.finishSeq}` : undefined;
  if (succeeded && item.completionId !== prior?.completionId) item.completedObservedAt = at;
  return item;
}

export async function readLocalJournal(runPath, cursor) {
  const journal = path.join(runPath,'.research-trail');
  let names;
  try {
    if (!(await lstat(journal)).isDirectory()) invalid();
    names = await readdir(journal);
  } catch (error) {
    if (error.code === 'ENOENT') return {events:[],missing:true};
    throw error;
  }
  const latest = names.reduce((seq,name)=>/^\d{9}\.json$/.test(name)?Math.max(seq,Number(name.slice(0,-5))):seq,0);
  const events = [];
  for (let seq=cursor+1;seq<=Math.min(latest,cursor+32);seq++) {
    const file = path.join(journal,String(seq).padStart(9,'0')+'.json');
    try {
      if (!(await lstat(file)).isFile()) invalid();
      const handle = await open(file,'r');
      try {
        const buffer = Buffer.alloc(12001);
        const {bytesRead} = await handle.read(buffer,0,buffer.length,0);
        if (bytesRead > 12000) invalid();
        events.push(JSON.parse(buffer.toString('utf8',0,bytesRead)));
      } finally { await handle.close(); }
    } catch { return {events,gap:true}; }
  }
  return {events,gap:latest<cursor,more:latest>cursor+events.length};
}

export async function collectJournal(source, old, readPage, now) {
  const attemptedAt = now();
  let item = old?.items?.[0], syncState = 'waiting', connected = false;
  try {
    const page = await readPage(source,item?.journalSeq || 0);
    connected = true;
    if (!Array.isArray(page.events) || page.events.length > 32) invalid();
    for (const event of page.events) item = projectRunEvent(item,event,source.runId);
    syncState = page.gap || page.missing && item ? 'gap' : page.more ? 'backlog' : item ? 'synced' : 'waiting';
  } catch {
    syncState = connected ? 'invalid' : 'offline';
  }
  const checked = connected ? attemptedAt : old?.checked;
  const items = item ? [{...item, run:source.path || source.runId,
    observedAt:checked, status_source:source.path ? source.path+'/.research-trail/' : '本地结构化运行记录',
    metric_source:item.resultFile ? source.path ? source.path+'/'+item.resultFile : item.resultFile : undefined}] : [];
  return {mode:'journal',server:source.alias || '本地',connected,attemptedAt,checked,syncState,items};
}
