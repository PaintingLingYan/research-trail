import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { appRoot, readHealth, startBackground, delay } from '../lib/service.mjs';
import { enqueueSync,readSyncEvent } from '../lib/sync-queue.mjs';
import { submitSync } from '../lib/sync-client.mjs';

const file=process.argv[2];
if(!file)throw new Error('用法：node scripts/register-subtask.mjs 子任务.json [--dry-run] [--queue-only]');
const input=JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''));
if(!input.projectId || !input.title || !input.type || !input.key)throw new Error('需要 projectId、title、type 和稳定 key。');
const dataDir=path.resolve(process.env.RESEARCH_DATA_DIR || path.join(appRoot,'work','data'));
if(process.argv.includes('--dry-run')) {
  const state=JSON.parse(await readFile(path.join(dataDir,'state.json'),'utf8'));
  const project=state.projects.find(p=>p.id===input.projectId);
  if(!project)throw new Error('项目不存在，请先核对项目绑定。');
  console.log(JSON.stringify({preview:true,project:project.name,input},null,2));
} else {
  const event=await enqueueSync(dataDir,'subtask',input);
  if(process.argv.includes('--queue-only')) console.log(JSON.stringify({queued:true,id:event.id}));
  else {
    const port=Number(process.env.PORT || 4317);
    // Give an already running service one queue cycle before attempting startup.
    let receipt=await readSyncEvent(dataDir,event.id);
    if(receipt.status!=='applied') {
      for(let i=0;i<22 && receipt.status!=='applied';i++) {
        await delay(250);
        receipt=await readSyncEvent(dataDir,event.id);
      }
    }
    if(receipt.status!=='applied' && !await readHealth(port)) {
      try { await startBackground(port); } catch { console.error('已保存接入请求，等待后台服务恢复。'); }
      for(let i=0;i<40 && !await readHealth(port);i++)await delay(250);
    }
    const result=await submitSync({dataDir,eventId:event.id,port});
    console.log(JSON.stringify(result,null,2));
    if(result.status!=='applied')process.exitCode=2;
  }
}
