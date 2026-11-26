import { readFile, mkdir, open, appendFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJSON } from './sync-queue.mjs';

export const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const delay = ms => new Promise(r => setTimeout(r, ms));
export function servicePaths(root, port) {
  const dir = path.join(root, 'work', 'service', String(port));
  return { dir, record: path.join(dir, 'service.json'), stop: path.join(dir, 'stop.json'), journal: path.join(dir, 'events.jsonl') };
}
export async function readHealth(port, timeout = 1200) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(timeout) });
    const h = await r.json();
    return r.ok && h.application === 'research-trail' ? h : null;
  } catch { return null; }
}
const psLiteral = text => "'" + text.replaceAll("'", "''") + "'";
export async function startBackground(port, root = appRoot) {
  const ps = servicePaths(root, port);
  await mkdir(ps.dir, { recursive: true });
  // Prefer the OS-owned task, so a chat/terminal closing cannot end the service.
  try {
    const installed = JSON.parse((await readFile(path.join(root, 'work', 'service', 'installation.json'), 'utf8')).replace(/^\uFEFF/,''));
    if (process.platform === 'win32' && port===4317 && installed.taskName) {
      await runPowerShell(`Start-ScheduledTask -TaskName ${psLiteral(installed.taskName)} -ErrorAction Stop`);
      return;
    }
  } catch {}
  const script = path.join(appRoot, 'scripts', 'supervise.mjs');
  if (process.platform === 'win32') {
    await runPowerShell(`$env:PORT=${psLiteral(String(port))}; $env:RESEARCH_SERVICE_ROOT=${psLiteral(root)}; Start-Process -FilePath ${psLiteral(process.execPath)} -ArgumentList ${psLiteral('"' + script + '"')} -WorkingDirectory ${psLiteral(appRoot)} -WindowStyle Hidden -RedirectStandardOutput ${psLiteral(path.join(ps.dir, 'supervisor.log'))} -RedirectStandardError ${psLiteral(path.join(ps.dir, 'supervisor-error.log'))}`);
  } else {
    const log = await open(path.join(ps.dir, 'supervisor.log'), 'a');
    const child = spawn(process.execPath, [script], { cwd: appRoot, detached: true,
      env: { ...process.env, PORT: String(port), RESEARCH_SERVICE_ROOT: root }, stdio: ['ignore', log.fd, log.fd] });
    child.unref(); await log.close();
  }
}
export function runPowerShell(code) {
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    p.stderr.on('data', b => text += b);
    p.on('error', reject);
    p.on('exit', code => code === 0 ? resolve() : reject(new Error(text || '后台启动失败。')));
  });
}
export async function supervise({ root = appRoot, port = Number(process.env.PORT || 4317) } = {}) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口无效。');
  const paths = servicePaths(root, port);
  await mkdir(paths.dir, { recursive: true });
  const session = randomUUID();
  const key = createHash('sha256').update(path.resolve(root) + ':' + port).digest('hex').slice(0, 20);
  const mutex = net.createServer(s => s.end());
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\research-trail-' + key
    : process.platform === 'linux' ? '\0research-trail-' + key : path.join(paths.dir, 'owner.sock');
  try {
    await new Promise((resolve, reject) => { mutex.once('error', reject); mutex.listen(address, resolve); });
  } catch (e) { if (e.code === 'EADDRINUSE') return; throw e; }
  const log = async (type, detail = {}) => appendFile(paths.journal, JSON.stringify({at:new Date().toISOString(),type,session,...detail})+'\n');
  const stopped = async () => {
    try { return JSON.parse(await readFile(paths.stop, 'utf8')).session === session; } catch { return false; }
  };
  const baseRecord = { session, supervisorPid: process.pid, port, url: `http://127.0.0.1:${port}` };
  let failures = 0;
  try {
    await log('supervisor-start');
    while (!await stopped()) {
      // Do not take over a running instance or terminate another application.
      const existing = await readHealth(port);
      if (existing && existing.serviceSession !== session) {
        let tracked;
        try {tracked=JSON.parse(await readFile(path.join(root,'work','app-process.json'),'utf8'));}catch{}
        if(tracked?.pid===existing.pid && tracked.instanceId===existing.instanceId) {
          // The OS restarted the supervisor while its former HTTP child survived.
          // Replace only this identity-verified application, then own its lifetime.
          await log('recover-orphan',{pid:existing.pid});
          process.kill(existing.pid);
          for(let i=0;i<20 && await readHealth(port);i++)await delay(200);
        } else { await log('existing-service', {pid:existing.pid}); break; }
      }
      const logPath = path.join(paths.dir, `app-${Date.now()}.log`);
      const fd = await open(logPath, 'a');
      const child = spawn(process.execPath, [path.join(appRoot, 'server.mjs')], {
        cwd: appRoot, windowsHide: true, stdio: ['ignore', fd.fd, fd.fd],
        env: { ...process.env, PORT: String(port), RESEARCH_SERVICE_SESSION: session, RESEARCH_SUPERVISOR_PID: String(process.pid) },
      });
      await fd.close();
      let exit;
      const finished = new Promise(resolve => {
        child.once('exit', (code, signal) => { exit = { code, signal }; resolve(exit); });
        child.once('error', e => { exit = {error:e.message}; resolve(exit); });
      });
      await writeJSON(paths.record, {...baseRecord,pid:child.pid,status:'starting',logPath});
      await log('service-start', {pid:child.pid,logPath});
      const began = Date.now();
      let ready = false, misses = 0, reason = '';
      while (!exit) {
        if (await stopped()) { reason='requested-stop'; child.kill(); break; }
        const h = await readHealth(port);
        if (h?.pid === child.pid && h.serviceSession === session) {
          misses=0;
          if (!ready) {
            ready=true;
            const record={...baseRecord,...h,status:'running',startedAt:new Date().toISOString(),logPath};
            await writeJSON(paths.record,record);
            await writeJSON(path.join(root,'work','app-process.json'),record);
            await log('service-ready',{pid:child.pid});
          }
        } else if (++misses >= (ready ? 3 : 10)) { reason='health-timeout'; child.kill(); break; }
        await delay(1000);
      }
      await finished;
      await log('service-exit',{pid:child.pid,...exit,reason});
      if (await stopped()) break;
      failures = Date.now()-began > 60000 ? 0 : failures+1;
      const retryMs=Math.min(30000,1000*2**Math.min(failures,5));
      await writeJSON(paths.record,{...baseRecord,status:'recovering',retryMs,lastExit:exit});
      await log('restart-scheduled',{retryMs});
      for(let i=0;i<retryMs/250 && !await stopped();i++)await delay(250);
    }
    await writeJSON(paths.record,{...baseRecord,status:'stopped'});
    await log('supervisor-stop');
  } finally { mutex.close(); }
}
