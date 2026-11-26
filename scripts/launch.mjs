import { spawn } from 'node:child_process';
import { readHealth, startBackground, delay } from '../lib/service.mjs';

const port = Number(process.env.PORT || 4317);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('PORT 需要是 1024—65535 的整数。');
const url = `http://127.0.0.1:${port}`;
const existing = await readHealth(port);
if (!existing) {
  await startBackground(port);
  let ready;
  for (let i = 0; i < 60; i++) {
    ready = await readHealth(port);
    if (ready) break;
    if(i>0 && i%12===0)await startBackground(port);
    await delay(250);
  }
  if (!ready) throw new Error('暂时无法启动研迹，请检查 work/service 中的启动日志。');
  console.log(`研迹已启动：${url}`);
} else {
  console.log(`研迹已在运行：${url}`);
}
if (process.env.RESEARCH_NO_OPEN !== '1') {
  const launcher = process.platform === 'win32'
    ? spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Process -FilePath '${url}'`], { windowsHide: true, stdio: 'ignore' })
    : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { stdio: 'ignore' });
  launcher.on('error', () => console.log(`请手动打开 ${url}`));
}
