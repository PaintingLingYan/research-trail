import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { servicePaths } from '../lib/service.mjs';
import { writeJSON } from '../lib/sync-queue.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  const record = JSON.parse(await readFile(path.join(root, 'work', 'app-process.json'), 'utf8'));
  const url = new URL(record.url);
  if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:') throw new Error('进程记录地址不匹配，未停止任何进程。');
  const res = await fetch(new URL('/api/health', url), { signal: AbortSignal.timeout(1500) });
  const live = await res.json();
  if (live.application !== 'research-trail' || live.pid !== record.pid || live.instanceId !== record.instanceId) {
    throw new Error('进程身份与启动记录不匹配，未停止任何进程。');
  }
  if (live.serviceSession) await writeJSON(servicePaths(root, Number(url.port)).stop, {session:live.serviceSession,at:new Date().toISOString()});
  process.kill(record.pid, 'SIGTERM');
  console.log('研迹已停止。所有本地记录均已保留。');
} catch (e) {
  if (e.code === 'ENOENT') console.log('没有通过启动脚本创建的应用进程。');
  else if (e.cause?.code === 'ECONNREFUSED') {
    try {
      const record=JSON.parse(await readFile(path.join(root,'work','app-process.json'),'utf8'));
      const live=JSON.parse(await readFile(servicePaths(root,Number(new URL(record.url).port)).record,'utf8'));
      if(live.session)await writeJSON(servicePaths(root,live.port).stop,{session:live.session,at:new Date().toISOString()});
    }catch{}
    console.log('已请求停止后台守护，记录均已保留。');
  }
  else { console.error(e.message); process.exitCode = 1; }
}
