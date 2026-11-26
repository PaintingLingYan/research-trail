import { tmpdir } from 'node:os';
import './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { initializeSubtasks, saveSubtask, readSubtask, deleteSubtask, deleteTaskExperiment, monitorSources } from '../lib/subtasks.mjs';
import { createMonitor } from '../lib/monitor.mjs';
import { demoBundle } from '../lib/demo.mjs';
import { experimentDetail, subtaskPage } from '../public/workspace.js';
import { observationStatus, taskProgress, completionKey, experimentEntryKey, relatedExperimentRows, taskIssues } from '../public/monitor-domain.js';
const fixture = () => ({revision:1,events:[],projects:[{id:'test',runs:[{id:'r1'}],subtasks:[]}]});

test('removing one card survives re-observation and edits without removing siblings or other tasks',()=>{
  const state=fixture(), p=state.projects[0], server='demo-gpu-01';
  const sourcePath='/srv/codex-work/test/exp001/run1';
  const runs=p.runs=[{id:'r1',path:sourcePath+'/r1',server,state:'ended'}];
  const input={title:'成组运行',type:'experiment',monitors:[{alias:server,path:sourcePath}],runIds:['r1']};
  const task=saveSubtask(state,p.id,input).task;
  const other=saveSubtask(state,p.id,{...input,title:'另一子任务'}).task;
  const sourceId=task.monitors[0].sourceId;
  const items=[{run:runs[0].path,parent_run:sourcePath,state:'completed',completionId:'done'},
    {run:sourcePath+'/r2',parent_run:sourcePath,state:'running'}];
  const sources={[sourceId]:{server,connected:true,checked:new Date().toISOString(),items}};
  const row=taskProgress(task,sources,runs).unread[0];
  deleteTaskExperiment(state,p.id,task.id,experimentEntryKey(row),sources);
  const edited=saveSubtask(state,p.id,{...input,id:task.id,title:'改名后'}).task;
  sources[sourceId].items[0]={...items[0],completionId:'new-result'};
  const progress=taskProgress(edited,sources,runs);
  assert.equal(progress.unread.length,0);
  assert.equal(progress.running.length,1);
  assert.deepEqual(relatedExperimentRows(edited,runs,progress.rows),[]);
  assert.equal(taskProgress(other,sources,runs).unread.length,1);
  assert.equal(p.runs.length,1);
  sources[sourceId].items=[{...items[0],state:'failed'}];
  assert.deepEqual(taskIssues(edited,sources,runs),[]);
  assert.equal(taskIssues(other,sources,runs)[0].kind,'run');
});
test('recorded completion and failure never expire, while active observations retain freshness checks',()=>{
  const old={connected:true,checked:'2020-01-01T00:00:00Z'};
  for(const source of [old,{...old,connected:false},{connected:false}]) {
    assert.equal(observationStatus({state:'completed_verified'},source).label,'已校验完成');
    assert.equal(observationStatus({state:'completed'},source).label,'已结束');
    assert.equal(observationStatus({state:'results_available'},source).label,'结果已生成');
    assert.equal(observationStatus({state:'failed'},source).label,'运行失败');
    assert.equal(observationStatus({state:'completed_verified',exit_code:1},source).label,'运行失败');
  }
  assert.equal(observationStatus({state:'running'},old).label,'检查已过期');
  assert.equal(observationStatus({state:'running'},{...old,connected:false,attemptedAt:old.checked}).label,'连接失败');
});
test('same-server runs share collection; completed records keep their identity and actual check time',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(), 'monitor-batch-'));
  const state=fixture(),base='/srv/codex-work/test/';
  const {task}=saveSubtask(state,'test',{title:'成组运行',type:'experiment',monitors:[{alias:'demo-gpu-01',path:base+'a'},{alias:'demo-gpu-01',path:base+'b'}]});
  let time=Date.now(),calls=[];
  const monitor=createMonitor({getState:()=>state,dataDir:dir,clock:()=>time,collect:async source=>{
    calls.push(source);
    return {items:(source.paths || [source.path]).map(run=>({run,state:run.endsWith('a')?'completed_verified':'running',outcomeSchemaVersion:2,metrics:run.endsWith('a')?{auc:.8}:undefined,pid_alive:true}))};
  }});
  await monitor.refresh();
  assert.equal(calls.length,1);assert.equal(calls[0].kind,'runs');assert.deepEqual(calls[0].paths,[base+'a',base+'b']);
  const sourceId=task.monitors[0].sourceId,first=monitor.snapshot().sources[sourceId],key=first.items[0].completionId;
  time+=3600000;await monitor.refresh();
  assert.equal(calls.length,2);assert.equal(calls[1].path,base+'b');
  const archived=monitor.snapshot().sources[sourceId];
  assert.equal(archived.mode,'archived');assert.equal(archived.checked,first.checked);
  assert.equal(archived.items[0].completionId,key);
  assert.equal(observationStatus(archived.items[0],archived,time).label,'已校验完成');
  assert.equal(taskProgress(task,monitor.snapshot().sources).running.length,1);
});
test('subtasks save independently, deduplicate skill keys, and preserve manual completion', () => {
  const state=fixture();
  const input={title:'数据整理',type:'migration',key:'move-dataset',runIds:['r1'],monitors:[{alias:'demo-gpu-01',path:'/srv/codex-work/test/exp001/run1'}]};
  const {task}=saveSubtask(state,'test',input);
  assert.equal(saveSubtask(state,'test',input).duplicate,true);
  assert.equal(state.projects[0].subtasks.length,1);
  task.readCompletions=['already-read'];
  saveSubtask(state,'test',{...task,completed:true});
  const updated=saveSubtask(state,'test',{...input,id:task.id,title:'数据校验'}).task;
  assert.equal(updated.completed,true);
  assert.deepEqual(updated.readCompletions,['already-read']);
  assert.throws(()=>saveSubtask(state,'test',{...input,key:'bad',monitors:[{alias:'demo-gpu-01',path:'/srv/codex-work/../private'}]}));
  assert.throws(()=>saveSubtask(state,'test',{...input,key:'bad',runIds:['unknown']}));
  const before=JSON.stringify(state.projects[0].subtasks);
  initializeSubtasks(state);
  assert.equal(JSON.stringify(state.projects[0].subtasks),before);
});
test('completion badges acknowledge only viewed results, survive edits, and return for new completions', () => {
  const state=fixture();
  const {task}=saveSubtask(state,'test',{title:'验证',type:'validation'});
  task.monitors=[{sourceId:'test-source',runPrefix:''}];
  const sources={'test-source':{connected:true,items:[{run:'/r1',state:'completed',completionId:'c1'},{run:'/r2',state:'running',pid_alive:true},{run:'/failed',state:'failed'}]}};
  const first=taskProgress(task,sources);
  assert.equal(first.unread.length,1); assert.equal(first.running.length,1); assert.equal(first.active.length,2);
  const viewed=first.unread.map(completionKey);
  sources['test-source'].items[1]={run:'/r2',state:'completed',completionId:'c2'};
  readSubtask(state,'test',task.id,[...viewed,'fake'],sources);
  assert.equal(taskProgress(task,sources).unread.length,1);
  assert.deepEqual(task.readCompletions,['c1']);
  const restored=JSON.parse(JSON.stringify(state));
  const saved=restored.projects[0].subtasks[0];
  assert.equal(taskProgress(saved,sources).unread.length,1);
  readSubtask(restored,'test',saved.id,['c2'],sources);
  assert.equal(taskProgress(saved,sources).unread.length,0);
  sources['test-source'].items[0].completionId='new-attempt';
  assert.equal(taskProgress(saved,sources).unread.length,1);
});
test('deleting a subtask stops its monitor and keeps experiment records and other tasks', () => {
  const state=fixture(), input={title:'临时任务',type:'other',monitors:[{alias:'demo-gpu-01',path:'/srv/codex-work/test/run'}]};
  const {task}=saveSubtask(state,'test',input);
  saveSubtask(state,'test',{title:'保留任务',type:'other'});
  assert.equal(monitorSources(state).length,1);
  deleteSubtask(state,'test',task.id);
  assert.equal(monitorSources(state).length,0);
  assert.equal(state.projects[0].subtasks.length,1);
  assert.equal(state.projects[0].runs.length,1);
  assert.equal(state.deletedSubtasks[0].task.id,task.id);
  initializeSubtasks(state);
  assert.equal(state.projects[0].subtasks.length,1);
  assert.throws(()=>deleteSubtask(state,'wrong-project',task.id));
});
test('completed monitoring is cached while new runs are still discovered, with stable completion identities', async () => {
  const dir=await mkdtemp(path.join(tmpdir(), 'monitor-completion-'));
  const state=fixture(), run='/srv/codex-work/example/controller', sourceId='run:demo-gpu-01:'+run;
  state.projects[0].subtasks=[{id:'t',monitors:[{sourceId,alias:'demo-gpu-01',path:run}]}];
  let calls=0, skips;
  const monitor=createMonitor({getState:()=>state,dataDir:dir,collect:async source=>{
    calls++;skips=source.skip;
    return {items:calls===1?[{run:run+'/r1',parent_run:run,state:'completed',outcomeSchemaVersion:2,metrics:{auc:.8}},{run:run+'/r2',parent_run:run,state:'running'}]:[{run:run+'/r2',parent_run:run,state:'running',pid_alive:true}]};
  }});
  await monitor.refresh(); const id=monitor.snapshot().sources[sourceId].items[0].completionId;
  await monitor.refresh();
  assert.deepEqual(skips,[run+'/r1']);
  assert.equal(monitor.snapshot().sources[sourceId].items.find(i=>i.run.endsWith('r1')).completionId,id);
  state.projects[0].subtasks=[];
  await monitor.refresh();assert.equal(calls,2);
});
test('monitor keeps last successful data on connection failure and distinguishes stopped processes', async () => {
  
  const dir=await mkdtemp(path.join(tmpdir(), 'monitor-test-'));
  const state=fixture();
  saveSubtask(state,'test',{title:'训练',type:'experiment',monitors:[{alias:'demo-gpu-01',path:'/srv/codex-work/test/run'}]});
  let time=Date.now(), fail=false;
  const monitor=createMonitor({getState:()=>state,dataDir:dir,clock:()=>time,collect:async()=> {
    if(fail) throw new Error('连接失败');
    return {items:[{run:'/srv/codex-work/test/run',state:'training',pid_alive:true,latest_epoch:10}]};
  }});
  await monitor.refresh();
  let source=Object.values(monitor.snapshot().sources)[0];
  const checked=source.checked;
  assert.equal(observationStatus(source.items[0],source,time).label,'运行中');
  time+=16*60000; await monitor.refresh();
  source=Object.values(monitor.snapshot().sources)[0];
  assert.equal(observationStatus(source.items[0],source,time).label,'进度停滞待检查');
  fail=true; time+=60000; await monitor.refresh();
  source=Object.values(monitor.snapshot().sources)[0];
  assert.equal(source.items[0].latest_epoch,10);
  assert.equal(source.connected,false);
  assert.notEqual(source.checked,checked);
  assert.equal(observationStatus(source.items[0],source,time).label,'连接失败');
  assert.equal(observationStatus({state:'training',pid_alive:false,process_confirmed:true},{connected:true,checked:new Date(time).toISOString()},time).label,'进程已停止');
  assert.equal(JSON.parse(await readFile(path.join(dir,'monitor-state.json'),'utf8')).sources[Object.keys(monitor.snapshot().sources)[0]].connected,false);
});

test('monitor cards use a compact timestamp and keep full times and config evidence in detail', () => {
  const { project } = demoBundle();
  const variant = project.variants.find(v => v.id === 'pretrain');
  Object.assign(variant.config, { learning_rate: .00015, dataDir: '/runs/example/input', expected_parameters: 1234 });
  const run = project.runs.find(r => r.variantId === variant.id);
  const time = '2026-11-26T14:20:00+08:00';
  const item = { runId: run.id, run: run.path, state: 'completed', completionId: 'done', updated: time, observedAt: time };
  const source = { connected: true, checked: time, items: [item] };
  const task = { id: 'test', title: '检查实验', type: 'experiment',
    monitors: [{ sourceId: 'source', runPrefix: '' }], readCompletions: ['done'], completionReadAt: { done: time } };
  project.subtasks = [task];
  const archive = subtaskPage(project, task.id, { sources: { source } }, { tab: 'archive' });
  assert.match(archive, /class="monitor-times">归档于 <time[^>]+>11\/26 14:20<\/time><\/p>/);
  assert.match(archive, /data-action="open-experiment"/);
  assert.doesNotMatch(archive, /查看详情 →|本次记录读取/);
  const detail = experimentDetail(project, { item, source, sourceId: 'source' }, task);
  assert.match(detail, /<details open><summary>与父方案的配置差异/);
  assert.match(detail, /title="learning_rate">学习率/);
  assert.match(detail, /title="0\.00015">1\.5e-4/);
  assert.match(detail, /<details class="config-runtime-details"><summary>环境与路径差异 · 1 项/);
  assert.match(detail, /记录元信息差异 · 1 项/);
  assert.match(detail, /\/runs\/example\/input/);
  assert.match(detail, /<dt>记录读取<\/dt>/);
  assert.match(detail, /<dt>来源最近连接<\/dt>/);
  assert.match(detail, /<dt>归档时间<\/dt>/);
});
