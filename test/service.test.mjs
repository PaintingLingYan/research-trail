import { tmpdir } from 'node:os';
import './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import net from 'node:net';
import path from 'node:path';
import { servicePaths, readHealth, delay } from '../lib/service.mjs';
import { writeJSON, enqueueSync } from '../lib/sync-queue.mjs';

test('supervisor recovers a killed HTTP service, drains offline requests and respects deliberate stop',async t=>{
  const folder=await mkdtemp(path.join(tmpdir(), 'test-service-'));
  const reserver=net.createServer();reserver.listen(0,'127.0.0.1');await once(reserver,'listening');
  const port=reserver.address().port;await new Promise(r=>reserver.close(r));
  const paths=servicePaths(folder,port),dataDir=path.join(folder,'data');
  const start=()=>spawn(process.execPath,['scripts/supervise.mjs'],{cwd:process.cwd(),windowsHide:true,
    env:{...process.env,PORT:String(port),RESEARCH_SERVICE_ROOT:folder,RESEARCH_DATA_DIR:dataDir,RESEARCH_DISABLE_MONITOR:'1'},
    stdio:['ignore','pipe','pipe']});
  let child=start(),errors='';child.stderr.on('data',b=>errors+=b);
  let ended=once(child,'exit');
  const until=async fn=>{for(let i=0;i<100;i++){const x=await fn();if(x)return x;await delay(150);}throw new Error('Timeout '+errors);};
  t.after(async()=>{
    try{const record=JSON.parse(await readFile(paths.record,'utf8'));await writeJSON(paths.stop,{session:record.session});
      const live=await readHealth(port);if(live?.serviceSession===record.session)process.kill(live.pid);
    }catch{}
    await Promise.race([ended,delay(4000)]);
    if(child.exitCode===null)child.kill();
  });
  const first=await until(()=>readHealth(port));
  assert.ok(first.serviceSession);
  const state=await fetch(`http://127.0.0.1:${port}/api/state`).then(r=>r.json());
  // Simulate an offline request that exists before the replacement process starts.
  process.kill(first.pid);
  const event=await enqueueSync(dataDir,'subtask',{projectId:state.activeProjectId,key:'offline-run',title:'离线接入',type:'experiment',monitors:[]});
  const second=await until(async()=>{const h=await readHealth(port);return h && h.pid!==first.pid?h:null;});
  assert.equal(second.serviceSession,first.serviceSession);
  await until(async()=>{
    const s=await fetch(`http://127.0.0.1:${port}/api/state`).then(r=>r.json());
    return s.projects[0].subtasks.some(t=>t.key==='offline-run');
  });
  const saved=JSON.parse(await readFile(path.join(dataDir,'sync-outbox',event.id+'.json'),'utf8'));
  assert.equal(saved.status,'applied');
  const journal=await readFile(paths.journal,'utf8');
  assert.match(journal,/service-exit/);assert.match(journal,/restart-scheduled/);
  const duplicate=spawn(process.execPath,['scripts/supervise.mjs'],{env:{...process.env,PORT:String(port),RESEARCH_SERVICE_ROOT:folder},stdio:'ignore',windowsHide:true});
  await once(duplicate,'exit');
  assert.equal((await readHealth(port)).pid,second.pid);
  await until(async()=>JSON.parse(await readFile(paths.record,'utf8')).status==='running');
  // Windows may terminate descendants with the guardian; either case must recover.
  child.kill();await ended;
  child=start();child.stderr.on('data',b=>errors+=b);ended=once(child,'exit');
  const third=await until(async()=>{const h=await readHealth(port);return h && h.pid!==second.pid?h:null;});
  assert.notEqual(third.serviceSession,second.serviceSession);
  const thirdState=await fetch(`http://127.0.0.1:${port}/api/state`).then(r=>r.json());
  assert.equal(thirdState.projects[0].subtasks.filter(t=>t.key==='offline-run').length,1);
  await writeJSON(paths.stop,{session:third.serviceSession});
  process.kill(third.pid);
  await ended;
  await delay(500);
  assert.equal(await readHealth(port),null);
  assert.equal(JSON.parse(await readFile(paths.record,'utf8')).status,'stopped');
});
