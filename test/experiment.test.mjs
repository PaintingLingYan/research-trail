import { tmpdir } from 'node:os';
import { python } from './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {taskProgress,completionKey,sortedArchive} from '../public/monitor-domain.js';
import {readSubtask,saveSubtask} from '../lib/subtasks.mjs';
import {subtaskPage,experimentDetail} from '../public/workspace.js';
import {experimentContext,metricText} from '../public/experiment.js';
import {createMonitor} from '../lib/monitor.mjs';
import {metricDisplay, normalizeMetricRules} from '../public/metric-profile.js';
import {comparisonMetricRows,comparisonMetricText} from '../public/domain.js';
const fixture=()=>{
  const task={id:'t',title:'外部验证',type:'validation',monitors:[{sourceId:'s',runPrefix:''}],runIds:[]};
  const project={id:'p',variants:[],snapshots:[],runs:[],subtasks:[task]};
  const state={revision:1,projects:[project],events:[]};
  const sources={s:{connected:true,checked:new Date().toISOString(),server:'demo-gpu-01',items:[{run:'/a',name:'实验 A',state:'completed_verified',completionId:'a',metrics:{auc:.73},algorithm_notes:[{label:'核心改动',text:'只调整分类学习率',sourcePath:'/a/RUN.md'}],metric_source:'/a/results/summary.json'},{run:'/b',name:'实验 B',state:'completed',completionId:'b',metrics:{acc:.8}}]}};
  return {task,project,state,sources};
};
test('opening a module preserves unread completions; opening one detail archives only its own result',()=>{
  const {task,project,state,sources}=fixture();
  const html=subtaskPage(project,'t',{sources},{tab:'new'});
  for(const label of ['未完成','新完成','已完成','关联实验记录'])assert.ok(html.includes(label));
  assert.equal(taskProgress(task,sources).unread.length,2);
  assert.ok(html.includes('73.00%'));assert.ok(html.includes('experiment-unread-dot'));
  const detail=experimentDetail(project,taskProgress(task,sources).unread[0]);
  assert.ok(detail.includes('只调整分类学习率'));assert.ok(detail.includes('/a/RUN.md'));assert.ok(detail.includes('/a/results/summary.json'));
  readSubtask(state,'p','t',['a'],sources);
  const progress=taskProgress(task,sources);
  assert.equal(progress.unread.length,1);assert.equal(progress.archived.length,1);
  assert.equal(progress.unread[0].item.name,'实验 B');
  assert.ok(task.completionReadAt.a);
  const archiveTime=task.completionReadAt.a;
  readSubtask(state,'p','t',['a'],sources);assert.equal(task.completionReadAt.a,archiveTime);
  const restored=JSON.parse(JSON.stringify(state));
  assert.equal(taskProgress(restored.projects[0].subtasks[0],sources).archived.length,1);
});
test('archives sort by read time, not experiment end time, in both directions',()=>{
  const {task,state,sources}=fixture();
  readSubtask(state,'p','t',['a','b'],sources);
  task.completionReadAt={a:'2026-11-12T18:00:00+08:00',b:'2026-11-12T19:00:00+08:00'};
  const rows=taskProgress(task,sources).archived;
  assert.deepEqual(sortedArchive(rows,task).map(completionKey),['b','a']);
  assert.deepEqual(sortedArchive(rows,task,'asc').map(completionKey),['a','b']);
  assert.deepEqual(rows.map(completionKey),['a','b']);
});
test('archived journal and collector AUC use one format without merging scopes or aggregations',()=>{
  const p={runs:[],variants:[]};
  const legacy={source:{},item:{metrics:{auc:.570841},metric_aggregation:'合并各折预测（Pooled）'}};
  const journal={source:{},item:{journalMetrics:[
    {name:'合并AUC',value:.570841,unit:'0–1',scope:'16对图块'},
    {name:'五折AUC均值',value:.676122,unit:'0–1',scope:'16对图块'},
    {name:'合并AUC',value:.590654,unit:'0–1',scope:'32对图块'},
  ]}};
  const values=row=>metricDisplay(experimentContext(p,row).measurements).groups;
  assert.equal(values(legacy)[0].items[0].text,'57.08%');
  assert.deepEqual(values(journal).map(g=>[g.scope,g.items.map(m=>[m.aggregation,m.text])]),[
    ['16对图块',[['pooled','57.08%'],['fold_mean','67.61%']]],['32对图块',[['pooled','59.07%']]],
  ]);
  p.metricProfile={rules:normalizeMetricRules([{key:'auc',aggregation:'pooled',unit:'ratio',decimals:3,label:'合并 AUC'}])};
  const detail=experimentDetail(p,journal);
  assert.match(detail,/0\.571/);assert.match(detail,/0\.591/);assert.doesNotMatch(detail,/67\.61%/);
  assert.match(detail,/其它已记录指标/);
});
test('custom metrics align by scope and convert declared compatible units only',()=>{
  const rule={key:'latency_p95',label:'P95 延迟',aggregation:'overall',unit:'milliseconds',decimals:1};
  const p={metricProfile:{rules:normalizeMetricRules([rule])}};
  const rows=comparisonMetricRows(p,{
    a:{measurements:[{key:rule.key,aggregation:'overall',scope:'高负载',unit:'seconds',value:0.18}]},
    b:{measurements:[
      {key:rule.key,aggregation:'overall',scope:'高负载',unit:'milliseconds',value:150},
      {key:rule.key,aggregation:'overall',scope:'低负载',unit:'count',value:140},
    ]},aligned:true,metricComparable:true
  });
  assert.equal(comparisonMetricText(rule,rows[0].left.mean,false,rows[0].left.unit),'180.0 ms');
  assert.equal(comparisonMetricText(rule,rows[0].delta,true,rows[0].deltaUnit),'-30.0 ms');
  assert.equal(rows[1].delta,null);
  assert.equal(comparisonMetricText(rule,rows[1].right.mean,false,rows[1].right.unit),'—');
});
test('imported run details use their exact snapshot and compute declared fold means without mixing runs',()=>{
  const p={variants:[{id:'v',name:'分类方案',parentId:null,summary:'增加局部编码',config:{},changes:[]}],runs:[{id:'r',variantId:'v',path:'/run',name:'r',server:'demo-gpu-01'}],snapshots:[{runId:'r',sourcePath:'/run/results.json',folds:[{metrics:{auc:.7}},{metrics:{auc:.9}}]},{runId:'other',folds:[{metrics:{auc:.1}}]}]};
  const c=experimentContext(p,{sourceId:'record',source:{},item:{recordId:'r',run:'/run'}});
  assert.equal(c.metrics.auc,.8);assert.equal(c.aggregation,'逐折均值');assert.equal(c.resultPath,'/run/results.json');
  assert.equal(metricText('brier',.22),'0.2200');assert.equal(metricText('acc',null),'—');
  const titled=experimentContext({...p,runs:[]},{source:{},item:{name:'RSNA对照 A',record_title:'重复的记录标题',run:'/a'}});
  assert.equal(titled.name,'RSNA对照 A');
});
test('legacy completed cache is enriched once without resurrecting a read completion',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(), 'enrich-outcome-'));
  const state={revision:1,events:[],projects:[{id:'p',runs:[],subtasks:[]}]};
  const {task}=saveSubtask(state,'p',{title:'监控',type:'experiment',monitors:[{alias:'demo-gpu-01',path:'/srv/codex-work/x/run'}]});
  const sourceId=task.monitors[0].sourceId,item={run:'/srv/codex-work/x/run',state:'completed_verified'};
  const oldKey=completionKey({sourceId,item});task.readCompletions=[oldKey];
  await writeFile(path.join(dir,'monitor-state.json'),JSON.stringify({sources:{[sourceId]:{connected:true,checked:'2026-01-01T00:00:00Z',items:[item]}}}));
  let calls=0;const monitor=createMonitor({getState:()=>state,dataDir:dir,collect:async()=>{calls++;return {items:[{...item,outcomeSchemaVersion:1,metrics:{auc:.7}}]};}});
  await monitor.start();try {
    await monitor.refresh();assert.equal(calls,1);
    assert.equal(taskProgress(task,monitor.snapshot().sources).unread.length,0);
    assert.equal(monitor.snapshot().sources[sourceId].items[0].metrics.auc,.7);
    await monitor.refresh();assert.equal(calls,1);
  }finally{monitor.stop();}
});
test('read-only collector returns aggregate metrics and core changes without exposing arbitrary summary content',{skip: !python && '需要 Python 3'},async()=>{
  const folder=await mkdtemp(path.join(tmpdir(), 'outcome-collector-'));
  await mkdir(path.join(folder,'logs'));await mkdir(path.join(folder,'results/main'),{recursive:true});
  await writeFile(path.join(folder,'RUN.md'),'# Learning rate ablation\nPurpose/hypothesis: Lower the learning rate only.\nVersion2: Fixed seed.\nSource baseline: /source/baseline\n');
  await writeFile(path.join(folder,'logs/status.json'),JSON.stringify({state:'completed_verified',exit_code:0}));
  await writeFile(path.join(folder,'results/main/final_summary.json'),JSON.stringify({best_epoch:4,test_metrics:{auc:.7,accuracy:.8,brier:.2},private_ids:['do-not-transfer']}));
  const code=await readFile('scripts/experiment-metadata.py','utf8')+'\n'+await readFile('scripts/collect-run-readonly.py','utf8');
  const result=spawnSync(python,['-B','-',folder],{input:code,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const item=JSON.parse(result.stdout).items[0];assert.equal(item.metrics.acc,.8);assert.equal(item.metrics.auc,.7);assert.equal(item.best_epoch,4);assert.equal(item.outcomeSchemaVersion,2);
  assert.ok(item.algorithm_notes.some(n=>n.text==='Lower the learning rate only.'));assert.ok(!result.stdout.includes('do-not-transfer'));
});
