import { tmpdir } from 'node:os';
import { python } from './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {createMonitor} from '../lib/monitor.mjs';
import {taskProgress, observationStatus, monitorIssue, progressOf} from '../public/monitor-domain.js';
import {subtaskPage,experimentDetail} from '../public/workspace.js';

async function fixture() {
  const root=await mkdtemp(path.join(tmpdir(), 'collector-regression-'));
  return {root,async put(file,value) {
    const target=path.join(root,file);await mkdir(path.dirname(target),{recursive:true});
    await writeFile(target,typeof value==='string'?value:JSON.stringify(value));
  }};
}
async function collect(root) {
  const code=await readFile('scripts/experiment-metadata.py','utf8')+'\n'+await readFile('scripts/collect-run-readonly.py','utf8');
  const result=spawnSync(python,['-B','-',root],{input:code,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);assert.ok(!result.stdout.includes('PRIVATE_SENTINEL'));
  return JSON.parse(result.stdout);
}
test('results status and pipeline tail expose real extraction and fold progress; oversized inputs stay excluded',{skip: !python && '需要 Python 3'},async()=>{
  const f=await fixture();
  await f.put('results/status.json',{status:'feature_extraction',pid:999999,private:'PRIVATE_SENTINEL'});
  await f.put('logs/pipeline.log','Extraction progress completed=90 total=183\n');
  let item=(await collect(f.root)).items[0];
  assert.equal(item.state,'feature_extraction');assert.equal(item.prepared,90);assert.equal(item.total_cases,183);
  assert.ok(item.status_updated);assert.ok(item.status_source.replaceAll('\\','/').endsWith('results/status.json'));
  await f.put('results/status.json',{status:'fivefold_head_training'});
  await f.put('logs/pipeline.log','Extraction progress completed=183 total=183\nFold complete model=conch fold=0 best_epoch=10\nFold complete model=conch fold=1 best_epoch=11\n');
  item=(await collect(f.root)).items[0];
  assert.equal(item.completed_folds,2);assert.equal(progressOf(item).unit,'folds');assert.equal(progressOf(item).current,2);
  await f.put('results/fivefold_summary.json',' '.repeat(2_000_001));
  assert.equal((await collect(f.root)).items[0].metrics,undefined);
  await f.put('results/fivefold_summary.json',{folds:5,verification_status:'fivefold_complete',metrics:{auc:{mean:.72,std:.04}},private:'PRIVATE_SENTINEL'});
  item=(await collect(f.root)).items[0];assert.equal(item.state,'results_available');assert.equal(item.metrics.auc,.72);
  await f.put('results/status.json',{status:'failed',exit_code:1});
  assert.equal((await collect(f.root)).items[0].state,'failed');
});
test('multi-model controller expands independent cards, keeps fold means separate from pooled OOF and preserves failure',{skip: !python && '需要 Python 3'},async()=>{
  const f=await fixture();
  await f.put('results/status.json',{status:'training',models:{alpha:'completed_pending_review',beta:'training',gamma:'failed_training',delta:'queued'}});
  await f.put('results/alpha/status.json',{status:'completed_pending_review',exit_code:0});
  await f.put('results/alpha/summary.json',{status:'completed_pending_review',folds:5,metrics:{auc:{mean_percent:90,std_percent_ddof0:2},sensitivity:{mean_percent:85}},pooled_oof_percent:{auc:88},private:'PRIVATE_SENTINEL'});
  await f.put('results/beta/status.json',{status:'feature_extraction',done:120,total:1820,time:'2026-11-14T15:00:00+08:00'});
  await f.put('results/gamma/status.json',{status:'feature_extraction',done:3,total:1820});
  const data=await collect(f.root),[a,b,c,d]=data.items;
  assert.equal(data.items.length,4);assert.equal(a.metrics.auc,.9);assert.equal(a.pooled_metrics.auc,.88);assert.equal(a.metrics.recall,.85);
  assert.equal(a.metric_aggregation,'逐折均值');assert.equal(a.state,'results_available');assert.equal(b.prepared,120);assert.equal(c.state,'failed');assert.equal(d.state,'queued');
  assert.equal(a.parent_run,f.root);
  const task={id:'t',title:'外部验证',type:'validation',monitors:[{sourceId:'s',runPrefix:''}]};
  const state={projects:[{id:'p',runs:[],variants:[],snapshots:[],subtasks:[task]}]};
  const monitor=createMonitor({getState:()=>state,dataDir:f.root,collect:async()=>data});
  // Exercise exact-parent selection used by SSH batching.
  task.monitors=[{sourceId:'run:demo-gpu-01:'+a.parent_run,alias:'demo-gpu-01',path:a.parent_run}];
  await monitor.refresh();
  const sources=monitor.snapshot().sources,progress=taskProgress(task,sources);
  assert.equal(progress.rows.length,4);assert.equal(progress.unread.length,1);assert.equal(progress.running.length,1);
  assert.ok(subtaskPage(state.projects[0],'t',{sources},{tab:'new'}).includes('90.00%'));
  assert.ok(experimentDetail(state.projects[0],progress.unread[0]).includes('88.00%'));
  const id=progress.unread[0].item.completionId;await monitor.refresh();
  assert.equal(taskProgress(task,monitor.snapshot().sources).unread[0].item.completionId,id);
});
test('unknown states do not become stalled experiments and heartbeat timestamps are not scientific progress',{skip: !python && '需要 Python 3'},async()=>{
  const f=await fixture(),run='/srv/codex-work/test/run',task={id:'t',monitors:[{sourceId:'s',alias:'demo-gpu-01',path:run}]};
  let time=Date.now(),state='unknown';
  const monitor=createMonitor({getState:()=>({projects:[{subtasks:[task]}]}),dataDir:f.root,clock:()=>time,collect:async()=>({items:[{run,state,pid_alive:state==='training',status_updated:new Date(time).toISOString()}]})});
  await monitor.refresh();time+=16*60000;await monitor.refresh();
  let source=monitor.snapshot().sources.s,item=source.items[0];
  assert.equal(item.stalled,false);assert.equal(observationStatus({...item,stalled:true},source,time).label,'状态未知');
  assert.equal(monitorIssue(source,item,time).kind,'source');
  state='training';await monitor.refresh();time+=16*60000;await monitor.refresh();
  item=monitor.snapshot().sources.s.items[0];assert.equal(item.stalled,true);
});

test('a completed run can gain later pooled metrics without recreating its completion',{skip: !python && '需要 Python 3'},async()=>{
  const f=await fixture();
  const end=new Date().toISOString();
  const task={id:'t',title:'结果',type:'experiment',monitors:[{sourceId:'s',alias:'demo-gpu-01',path:f.root}]};
  const project={id:'p',runs:[],variants:[],subtasks:[task]};
  let time=Date.parse(end), calls=0;
  const monitor=createMonitor({getState:()=>({projects:[project]}),dataDir:f.root,clock:()=>time,collect:()=>{
    calls++;return collect(f.root);
  }});
  await f.put('status.json',{status:'completed',exit_code:0,end});
  await monitor.refresh();
  const key=monitor.snapshot().sources.s.items[0].completionId;
  task.readCompletions=[key];
  assert.match(subtaskPage(project,'t',monitor.snapshot(),{tab:'archive'}),/等待同步结果指标/);
  await f.put('summary.json',{status:'completed',end,shared_validation_evaluation:true,folds:[{fold:0},{fold:1}],
    pooled:{auc:.61,accuracy:.7,sensitivity:.8,brier:.2345},mean_fold_auc:.74,private:'PRIVATE_SENTINEL'});
  time+=60000;
  await monitor.refresh();
  assert.equal(calls,1);
  time+=60000;
  await monitor.refresh();
  const item=monitor.snapshot().sources.s.items[0];
  assert.equal(calls,2);
  assert.deepEqual(item.metrics,{auc:.61,acc:.7,recall:.8,brier:.2345});
  assert.equal(item.exit_code,0);
  assert.equal(item.completionId,key);
  assert.equal(taskProgress(task,monitor.snapshot().sources).unread.length,0);
  const cards=subtaskPage(project,'t',monitor.snapshot(),{tab:'archive'});
  assert.match(cards,/61\.00%/);
  assert.match(cards,/合并各折预测（Pooled）/);
  assert.match(cards,/74\.00%<\/b><small>逐折均值/);
  assert.match(cards,/留出折同时用于选模和评分/);
  time+=3600000;
  await monitor.refresh();
  assert.equal(calls,2);
});
