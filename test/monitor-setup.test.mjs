import './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {detectedMonitorRuns,addDetectedMonitors,recordedAlias} from '../public/monitor-setup.js';
import {monitorSettingsForm} from '../public/workspace.js';
import {saveSubtask,monitorSources} from '../lib/subtasks.mjs';

function fixture() {
  const task={id:'t',title:'实验',type:'experiment',runIds:['r1','r2','r3','bad','outside','unknown'],monitors:[],readCompletions:['keep'],completionReadAt:{keep:'2026-11-12T00:00:00Z'}};
  const run=(id,path,server='demo-gpu-02')=>({id,variantId:'v',name:'20261112_215350__v1__r2',state:'unknown',server,path});
  const project={id:'p',variants:[{id:'v',name:'RUN'}],subtasks:[task],runs:[run('r1','/srv/codex-work/Example/exp001__training/run'),run('r2','/srv/codex-work/Example/exp001__training/run'),run('r3','/srv/codex-work/Example/exp002__evaluation/run','demo-gpu-02 (container)'),run('bad','/srv/codex-work/../other'),run('outside','/etc'),run('unknown','/srv/codex-work/Example/run','unverified-host'),run('unlinked','/srv/codex-work/Other/run')]};
  return {task,project};
}
test('source detection uses linked verified metadata, deduplicates runs and never guesses a host',()=>{
  const {task,project}=fixture(),before=structuredClone(project),candidates=detectedMonitorRuns(project,task);
  assert.equal(candidates.length,2);assert.deepEqual(candidates.map(c=>c.id),['r1','r3']);
  assert.equal(candidates[0].title,'exp001 · training');assert.equal(candidates[1].alias,'demo-gpu-02');
  assert.equal(recordedAlias('demo-gpu-02-other'),null);assert.equal(recordedAlias('unknown'),null);
  assert.deepEqual(project,before);
  const html=monitorSettingsForm(task,[],project);
  assert.match(html,/name="detectedRun" value="r1"/);assert.match(html,/已识别 2 个运行/);assert.ok(!html.includes('value="unlinked"'));
  assert.match(html,/button[^>]+data-action="toggle-monitor-source"/);assert.match(html,/id="manual-monitor-source"[^>]*hidden/);
});
test('checked detections save valid monitor bindings and preserve unread and researcher completion state',()=>{
  const {task,project}=fixture();task.completed=true;
  const state={revision:1,projects:[project],events:[]};
  const monitors=addDetectedMonitors(project,task,['r1','r3','r1'],[]);
  const saved=saveSubtask(state,'p',{...task,monitors}).task;
  assert.equal(saved.monitors.length,2);assert.equal(monitorSources(state).length,2);assert.deepEqual(saved.readCompletions,['keep']);assert.equal(saved.completed,true);
  const definitions=monitorSources(state),candidates=detectedMonitorRuns(project,saved,definitions);
  assert.ok(candidates.every(c=>c.bound));
  assert.equal(addDetectedMonitors(project,saved,['r1','r3'],saved.monitors,definitions).length,2);
  assert.throws(()=>addDetectedMonitors(project,saved,['unlinked'],saved.monitors),/记录已变化/);
  const many=Array.from({length:200},(_,i)=>({alias:'demo-gpu-02',path:'/srv/codex-work/q/run'+i}));
  assert.throws(()=>addDetectedMonitors(project,task,['r1'],many),/最多绑定 200/);
  assert.equal(many.length,200);
});
test('existing built-in bindings are recognized without adding a duplicate source',()=>{
  const {task,project}=fixture();task.monitors=[{sourceId:'fixed',runPrefix:''}];
  const defs=[{id:'fixed',kind:'run',alias:'demo-gpu-02',path:project.runs[0].path}];
  assert.equal(detectedMonitorRuns(project,task,defs)[0].bound,true);
  assert.deepEqual(addDetectedMonitors(project,task,['r1'],task.monitors,defs),task.monitors);
});
