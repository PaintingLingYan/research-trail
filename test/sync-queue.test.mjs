import { tmpdir } from 'node:os';
import './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { enqueueSync, createSyncQueue, applySubtaskSync } from '../lib/sync-queue.mjs';
import { saveSubtask, deleteSubtask } from '../lib/subtasks.mjs';
const input={projectId:'p',key:'main',title:'实验',type:'experiment',monitors:[{alias:'demo-gpu-02',path:'/srv/codex-work/p/exp001__a/20261115_120000__v1__r01'}]};
const makeState=()=>({projects:[{id:'p',runs:[],subtasks:[]}],events:[],revision:1});

test('offline submissions survive queue recreation, replay safely, and concurrent duplicates keep one receipt',async()=>{
  const dataDir=await mkdtemp(path.join(tmpdir(), 'test-outbox-'));
  const events=await Promise.all(Array.from({length:8},()=>enqueueSync(dataDir,'subtask',input)));
  assert.ok(events.every(e=>e.id===events[0].id));
  const state=makeState();
  let fail=true,now=Date.now();
  const q=createSyncQueue({dataDir,clock:()=>now,apply:async e=>{
    const result=applySubtaskSync(state,e);
    if(fail){fail=false;throw new Error('Interrupted after persistence, before receipt');}
    return {taskId:result.task.id};
  }});
  await q.drain();
  assert.equal((await q.snapshot()).pending,1);
  now+=61000;
  const restarted=createSyncQueue({dataDir,clock:()=>now,apply:async e=>({taskId:applySubtaskSync(state,e).task.id})});
  await restarted.drain();
  assert.equal((await restarted.snapshot()).applied,1);
  assert.equal(state.projects[0].subtasks.length,1);
  assert.equal(state.events.length,1);
  assert.equal((await enqueueSync(dataDir,'subtask',input)).status,'applied');
});
test('additive submissions preserve concurrent bindings, completion/read marks, and block deleted targets',()=>{
  const state=makeState(),task=saveSubtask(state,'p',{...input,completed:true}).task;
  task.readCompletions=['existing'];task.completionReadAt={existing:'yesterday'};
  saveSubtask(state,'p',{...task,title:'人工调整的验证',type:'validation'});
  const second={...input,monitors:[{alias:'demo-gpu-02',path:'/srv/codex-work/p/exp002__b/20261115_120000__v2__r01'}],completed:false};
  applySubtaskSync(state,{id:'new-event',input:second});
  const after=state.projects[0].subtasks[0];
  assert.equal(after.monitors.length,2);
  assert.equal(after.title,'人工调整的验证');
  assert.equal(after.type,'validation');
  assert.equal(after.completed,true);
  assert.deepEqual(after.readCompletions,['existing']);
  assert.deepEqual(after.completionReadAt,{existing:'yesterday'});
  deleteSubtask(state,'p',after.id);
  assert.throws(()=>applySubtaskSync(state,{id:'deleted',input}),/已删除/);
  assert.equal(state.projects[0].subtasks.length,0);
});
test('failed events remain durable with bounded backoff and are not acknowledged',async()=>{
  const dataDir=await mkdtemp(path.join(tmpdir(), 'test-outbox-'));
  const e=await enqueueSync(dataDir,'subtask',input);
  const q=createSyncQueue({dataDir,apply:async()=>{throw new Error('项目不存在。');}});
  await q.drain();
  const saved=JSON.parse(await readFile(path.join(dataDir,'sync-outbox',e.id+'.json'),'utf8'));
  assert.equal(saved.status,'pending');assert.equal(saved.attempts,1);
  assert.ok(Date.parse(saved.nextAttemptAt)>Date.now());
  await q.drain();
  assert.equal((await q.snapshot()).pending,1);
});
