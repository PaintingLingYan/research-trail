import { spawn } from 'node:child_process';
import { readFile, writeFile, rename, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { monitorSources } from './subtasks.mjs';
import { terminalStates, experimentCompleted, completionKey } from '../public/monitor-domain.js';
import { randomUUID } from 'node:crypto';
import { collectJournal, readLocalJournal } from './run-journal.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hasMetrics = metrics => Object.values(metrics || {}).some(Number.isFinite);
function canReuseOutcome(item, source, at) {
  if (!experimentCompleted(item) || !item.outcomeSchemaVersion) return false;
  if ([item.metrics,item.pooled_metrics,item.fold_mean_metrics].some(hasMetrics) || item.expected_bytes>0) return true;
  // Refresh older empty outcomes once with the new reader, then back off.
  if (item.outcomeSchemaVersion<2) return false;
  const ended = Date.parse(item.completedObservedAt || item.status_updated) || at;
  const age = at-ended, day = 86400000;
  const interval = age>=day ? day : age>=3600000 ? 600000 : 120000;
  return at-Date.parse(source.attemptedAt || source.checked)<interval;
}

function mergeObservation(prior,item) {
  if (!experimentCompleted(prior || {})) return item;
  const next={...item};
  if (!terminalStates.includes(item.state)) Object.assign(next,{state:prior.state,
    exit_code:prior.exit_code,verified:prior.verified,status_updated:prior.status_updated,status_source:prior.status_source});
  if (!experimentCompleted(next)) return next;
  if (!hasMetrics(next.metrics) && hasMetrics(prior.metrics)) Object.assign(next,{
    metrics:prior.metrics,metric_source:prior.metric_source,metric_aggregation:prior.metric_aggregation});
  for (const key of ['pooled_metrics','fold_mean_metrics']) {
    if (!hasMetrics(next[key]) && hasMetrics(prior[key])) next[key]=prior[key];
  }
  return next;
}
export async function collectSSH(source) {
  const program = (await readFile(path.join(root,'scripts/experiment-metadata.py'),'utf8'))+'\n'+await readFile(path.join(root, 'scripts', 'collect-run-readonly.py'), 'utf8');
  const argument = source.kind === 'runs' ? JSON.stringify(source.paths) : source.path;
  const selection=JSON.stringify({prefixes:source.prefixes || [''],skip:source.skip || []});
  return readOverSSH(source.alias,program,[argument,selection],value=>Array.isArray(value.items));
}
export async function readJournalSSH(source,cursor) {
  const program=await readFile(path.join(root,'scripts','read-run-journal.py'),'utf8');
  return readOverSSH(source.alias,program,[source.path,String(cursor)],value=>Array.isArray(value.events));
}
function readOverSSH(alias,program,args,valid) {
  const argumentsJson=Buffer.from(JSON.stringify(['collector',...args])).toString('base64');
  const bootstrap = `import sys,json,base64;sys.argv=json.loads(base64.b64decode("${argumentsJson}"));exec(compile(sys.stdin.read(),'readonly_collector','exec'))`;
  const encoded = Buffer.from(bootstrap).toString('base64');
  const command = `python3 -B -c 'import base64;exec(base64.b64decode("${encoded}"))'`;
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=5',
      '-o', 'ServerAliveCountMax=1', alias, command], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', diagnostic = '', size = 0, finished = false;
    const stop = (err, value) => { if (finished) return; finished = true; clearTimeout(timer); err ? reject(err) : resolve(value); };
    const timer = setTimeout(() => { child.kill(); stop(new Error('读取超时')); }, 30000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', data => { size += Buffer.byteLength(data); if (size > 1500000) { child.kill(); stop(new Error('状态响应超过限制')); } else output += data; });
    // Server errors can contain paths or credentials. Return a fixed connection diagnostic only.
    child.stderr.on('data', data => { diagnostic = (diagnostic + data).slice(-3000); });
    child.on('error', () => stop(new Error('SSH 无法启动')));
    child.on('close', code => {
      if (code !== 0) return stop(new Error(/no such identity|Permission denied/i.test(diagnostic) ? 'SSH 身份验证失败，请检查本机密钥配置' : 'SSH 读取失败'));
      try {
        const value = JSON.parse(output);
        if (!valid(value)) throw new Error();
        stop(null, value);
      } catch { stop(new Error('服务器状态格式无效')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(program);
  });
}

export function createMonitor({ getState, dataDir, collect = collectSSH, readJournal = readJournalSSH, intervalMs = 60000, clock = () => Date.now() }) {
  let cache = { intervalSeconds: intervalMs / 1000, polling: false, sources: {} }, timer, inFlight;
  const observations = new Map();
  const now = () => new Date(clock()).toISOString();
  async function persist(next) {
    const file = path.join(dataDir, 'monitor-state.json'), temp = file + '.tmp';
    await writeFile(temp, JSON.stringify(next, null, 2), {flush:true});
    await rename(temp, file);
    cache = next;
    await appendFile(path.join(dataDir, 'monitor-history.jsonl'), JSON.stringify(next) + '\n');
  }
  function refresh() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      cache.polling = true;
      const sources = monitorSources(getState());
      const journalSources = {};
      const jobs = [], grouped = new Map();
      for (const source of sources) {
        const old=cache.sources[source.id];
        if (source.kind==='journal') {
          jobs.push({journal:source});
          continue;
        }
        source.prefixes=[...new Set(getState().projects.flatMap(p=>(p.subtasks || []).flatMap(t=>(t.monitors || []).filter(m=>m.sourceId===source.id).map(m=>m.runPrefix || ''))))];
        source.skip=(old?.items || []).filter(i=>canReuseOutcome(i,old,clock())).map(i=>i.run);
        if(source.kind==='run' && old?.items?.length && source.skip.length===old.items.length) {
          cache.sources[source.id]={...old,mode:'archived'};
          continue;
        }
        if(source.kind==='run') {
          if(!grouped.has(source.alias)) grouped.set(source.alias,[]);
          grouped.get(source.alias).push(source);
        } else jobs.push({request:source,sources:[source]});
      }
      // One SSH session reads the active run directories on each server.
      for(const [alias,group] of grouped) {
        for(let offset=0;offset<group.length;offset+=100) {
          const chunk=group.slice(offset,offset+100);
          jobs.push({request:chunk.length===1?chunk[0]:{id:'batch:'+alias,kind:'runs',alias,paths:chunk.map(s=>s.path)},sources:chunk});
        }
      }
      for (let start = 0; start < jobs.length; start += 3) {
        await Promise.allSettled(jobs.slice(start,start+3).map(async job=>{
          if (job.journal) {
            const source=job.journal;
            const reader=source.alias ? readJournal : (_,cursor)=>readLocalJournal(path.join(dataDir,'run-journal',source.runId),cursor);
            let next=cache.sources[source.id];
            for(let page=0;page<4;page++) {
              next=await collectJournal(source,next,reader,now);
              if(next.syncState!=='backlog') break;
            }
            if(monitorSources(getState()).some(s=>s.id===source.id && s.path===source.path && s.alias===source.alias))
              journalSources[source.id]=next;
            return;
          }
          const attemptedAt=now();
          try {
            const data=await collect(job.request);
            if(!Array.isArray(data.items)) throw new Error('服务器状态格式无效');
            for(const source of job.sources) {
              if(!monitorSources(getState()).some(s=>s.id===source.id))continue;
              const old=cache.sources[source.id];
              const selected=source.kind==='run'?data.items.filter(i=>i.run===source.path || i.parent_run===source.path):data.items;
              if(source.kind==='run' && (!selected.length || selected.some(i=>i.collection_error))) {
                cache.sources[source.id]={...old,connected:false,mode:'live',server:source.alias,attemptedAt,error:selected.length?'该运行状态读取失败':'未返回该运行的状态',items:old?.items || []};
                continue;
              }
              const items=selected.map(observation=>{
                const prior=old?.items?.find(i=>i.run===observation.run);
                const item=mergeObservation(prior,observation);
                const identity=source.id+item.run;
                const signature=JSON.stringify([item.state,item.prepared,item.completed_folds,item.verified_bytes,item.latest_epoch,item.training_phase,item.log_updated]);
                const previous=observations.get(identity);
                const changedAt=previous?.signature===signature?previous.changedAt:clock();
                observations.set(identity,{signature,changedAt});
                const completionId=experimentCompleted(item)?experimentCompleted(prior || {}) ? completionKey({sourceId:source.id,item:prior}) : randomUUID():undefined;
                return {...item,completionId,observedAt:now(),completedObservedAt:experimentCompleted(item)?prior?.completedObservedAt || prior?.status_updated || item.finished || item.status_updated || now():undefined,stalled:!!item.state && item.state!=='unknown' && !terminalStates.includes(item.state) && clock()-changedAt>15*60000};
              });
              for(const previous of old?.items || []) if(experimentCompleted(previous) && !items.some(i=>i.run===previous.run))items.push(previous);
              cache.sources[source.id]={connected:true,mode:source.kind==='run' && items.every(experimentCompleted)?'archived':'live',server:source.alias,checked:now(),sourceChecked:data.checked,attemptedAt,items};
            }
          }catch(error) {
            for(const source of job.sources) {
              if(!monitorSources(getState()).some(s=>s.id===source.id))continue;
              const old=cache.sources[source.id];
              cache.sources[source.id]={...old,connected:false,mode:'live',server:source.alias,attemptedAt,error:error.message,items:old?.items || []};
            }
          }
        }));
      }
      await persist({...cache,sources:{...cache.sources,...journalSources},polling:false,lastCycleAt:now()});
    })().finally(() => { cache.polling = false; inFlight = null; });
    return inFlight;
  }
  return {
    snapshot: () => structuredClone(cache),
    refresh,
    async start() {
      try { cache = { ...JSON.parse(await readFile(path.join(dataDir, 'monitor-state.json'), 'utf8')), polling: false, intervalSeconds: intervalMs / 1000 }; } catch {}
      timer = setInterval(() => refresh().catch(console.error), intervalMs); timer.unref();
      refresh().catch(console.error);
    },
    stop() { clearInterval(timer); },
  };
}
