import './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {deleteProject,restoreProject} from '../lib/model.mjs';
import {monitorSources} from '../lib/subtasks.mjs';
import {workspaceHome,taskGroupPage,subtaskPage,monitorSettingsForm,experimentDetail} from '../public/workspace.js';
import {monitorIssue,taskIssues,taskProgress,recordObservation,observationStatus,projectCounts} from '../public/monitor-domain.js';
import {friendlyError} from '../public/feedback.js';

test('project deletion preserves history, stops monitoring, restores notes and leaves input untouched',()=>{
  const p={id:'p',name:'测试',aliases:['old-p'],runs:[],subtasks:[{id:'task',monitors:[{alias:'demo-gpu-01',path:'/srv/codex-work/p/run',sourceId:'run:p'}]}]};
  const state={projects:[p],notes:[{id:'note',projectId:'p'}],imports:[{projectId:'p',fingerprint:'x'}],events:[],revision:1,activeProjectId:'p'};
  const before=structuredClone(state),removed=deleteProject(state,'old-p');
  assert.deepEqual(state,before);assert.equal(removed.activeProjectId,null);assert.equal(monitorSources(removed).length,0);
  assert.deepEqual(removed.deletedProjects[0].project,p);assert.equal(removed.notes.length,0);
  const restored=restoreProject(removed,removed.deletedProjects[0].id);
  assert.deepEqual(restored.projects,state.projects);assert.deepEqual(restored.notes,state.notes);assert.deepEqual(restored.imports,state.imports);
  assert.equal(monitorSources(restored).length,1);
  assert.throws(()=>restoreProject({...removed,projects:[{id:'old-p'}]},removed.deletedProjects[0].id),/同来源/);
});

test('fixed project containers keep monitor diagnostics in subtask details',()=>{
  const task={id:'t',title:'主实验',type:'experiment',description:'Completion verified /secret/project/results.json 0.6910903426791277',monitors:[{sourceId:'s'}],runIds:[]};
  const p={id:'p',name:'项目',runs:[],subtasks:[task,{id:'validation',title:'独立测试',type:'validation'},{id:'migration',title:'迁移样本',type:'migration'}]};
  const sources={s:{connected:false,attemptedAt:new Date().toISOString(),error:'SSH 身份验证失败，请检查本机密钥配置',server:'demo-gpu-01',items:[]}};
  const home=workspaceHome(p,{sources}), main=taskGroupPage(p,'main',{sources}), detail=subtaskPage(p,'t',{sources});
  assert.deepEqual([...home.matchAll(/data-action="open-group" data-id="([^"]+)"/g)].map(m=>m[1]),['main','validation','other']);
  assert.doesNotMatch(home,/data-action="open-task"|重试检查|独立测试|迁移样本/);
  assert.match(main,/data-action="open-task" data-id="t"|部分状态待确认/);
  assert.doesNotMatch(main,/独立测试|迁移样本|重试检查/);
  assert.match(taskGroupPage(p,'validation',{sources}),/独立测试/);
  assert.match(taskGroupPage(p,'other',{sources}),/迁移样本/);
  assert.doesNotMatch(detail,/\/secret\//);
  assert.match(detail,/服务器身份验证未通过/);assert.match(detail,/重试检查/);assert.match(detail,/修改监控来源/);
  assert.equal(taskIssues(task,sources).length,1);
  const form=monitorSettingsForm(task,[{id:'s',kind:'run',alias:'demo-gpu-01',path:'/srv/codex-work/p/run'}]);
  assert.match(form,/name="server-0"/);assert.match(form,/name="path-0"/);assert.match(form,/保存并检查/);
});

test('diagnostics distinguish runtime outcomes from transport failures without displaying raw exceptions',()=>{
  const source={connected:false,attemptedAt:'2026-11-12T00:00:00Z',error:'Traceback /private/token SSH 读取失败'};
  assert.equal(monitorIssue(source,{state:'completed_verified'}),null);
  assert.equal(monitorIssue(source,{state:'failed',exit_code:1}).kind,'run');
  assert.equal(monitorIssue({...source,error:'读取超时'}).reason,'读取服务器超时');
  assert.equal(monitorIssue({...source,error:'服务器状态格式无效'}).kind,'source');
  assert.ok(!JSON.stringify(monitorIssue(source)).includes('/private/'));
  assert.equal(friendlyError('名称不能为空。'),'名称不能为空。');
  for(const error of ['Traceback /private/secret: Error: foo','失败: /srv/codex-work/long/path', '错误'.repeat(100)]) {
    const message=friendlyError(error);assert.ok(message.length<85);assert.ok(!message.includes('/'));assert.match(message,/[\u4e00-\u9fff]/);
  }
});

test('legacy RUN.md discovery records stay in history instead of producing live failures, expiry or completions',()=>{
  const runs=['failed','unknown','interrupted','running','ended'].map((state,i)=>({id:'r'+i,variantId:'v'+i,name:'记录'+i,state,server:'demo-gpu-02',path:'/srv/codex-work/p/run'+i,reason:'状态来自 RUN.md；未推断算法关系或结果指标。'}));
  const task={id:'t',type:'experiment',title:'主实验',monitors:[],runIds:runs.map(r=>r.id)};
  const p={id:'p',name:'课题',variants:runs.map(r=>({id:r.variantId,name:r.name})),runs,snapshots:[],subtasks:[task]};
  const before=structuredClone(p),progress=taskProgress(task,{},runs);
  assert.equal(progress.rows.length,5);assert.equal(progress.active.length,0);assert.equal(progress.unread.length,0);assert.equal(progress.running.length,0);
  for(const row of progress.rows)assert.ok(!observationStatus(row.item,row.source).label.includes('过期'));
  assert.equal(observationStatus(progress.rows[0].item,progress.rows[0].source).label,'历史失败记录');
  const html=subtaskPage(p,'t',{sources:{}});
  assert.match(html,/aria-selected="true" data-action="experiment-tab" data-tab="records"/);
  assert.match(html,/历史失败记录/);assert.ok(!html.includes('检查已过期'));assert.ok(!html.includes('来源最近连接 尚未读取'));
  assert.equal(projectCounts(p),'5 条历史运行记录');
  assert.deepEqual(p,before);
  const detail=experimentDetail(p,progress.rows[0],task);
  assert.match(detail,/开始监控此运行/);
});

test('binding a discovered run activates only the observed run and keeps its other attempts historical',()=>{
  const run={id:'r',name:'训练',state:'failed',recordOrigin:'discovery',path:'/srv/codex-work/p/run',server:'demo-gpu-02'};
  const task={monitors:[{sourceId:'s'}],runIds:['r']};
  const sources={s:{connected:true,checked:new Date().toISOString(),server:'demo-gpu-02',items:[{run:run.path,state:'running',pid_alive:true}]}};
  assert.equal(taskProgress(task,sources,[run]).running.length,1);
  assert.equal(observationStatus(recordObservation(run).item,recordObservation(run).source).label,'历史失败记录');
  const staticRunning=recordObservation({...run,recordOrigin:undefined,state:'running'});
  assert.equal(observationStatus(staticRunning.item,staticRunning.source).label,'记录为运行中');
  assert.equal(taskProgress({runIds:['r'],monitors:[]},{},[{...run,recordOrigin:undefined,state:'running'}]).running.length,0);
});
