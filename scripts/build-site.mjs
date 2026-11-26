import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const publicDir = path.join(root, 'public');
const privateModule = 'local-monitor-aliases.js';
const deny = [
  /work[\\/]data|companion\.json/i,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /(?:[a-z]:[\\/]Users[\\/]|\/(?:home|Users)\/)[^\s"'<>\\/]+[\\/]/i,
  /(?:[a-z]:[\\/]|\/(?:srv|root|workspace)\/)[^\s"'<>]*(?:\.ssh|codex-work|work[\\/]data)/i,
];

export async function assertSitePrivacy(directory, prefix = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const location = path.join(directory, entry.name);
    const relative = prefix ? prefix + '/' + entry.name : entry.name;
    if (deny.some(pattern => pattern.test(relative))) throw new Error('静态产物隐私校验失败：' + relative);
    if (entry.isDirectory()) { await assertSitePrivacy(location, relative); continue; }
    if (!entry.isFile()) throw new Error('静态产物包含非普通文件：' + entry.name);
    const content = (entry.name + '\n' + await readFile(location, 'utf8')).toLowerCase();
    if (deny.some(pattern => pattern.test(content))) throw new Error('静态产物隐私校验失败：' + entry.name);
  }
}

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}
function checkDestination(destination) {
  const protectedPaths = ['public', 'lib', 'scripts', 'skills', 'test', 'work', '.git'].map(dir => path.join(root, dir));
  if (inside(destination, root) || protectedPaths.some(dir => inside(dir, destination))) {
    throw new Error('输出目录不能与项目源码或数据目录重叠。');
  }
}
async function resolveDestination(output) {
  const requested = path.resolve(output);
  checkDestination(requested);
  // Check the closest existing ancestor before creating any missing output directories.
  let ancestor = path.dirname(requested);
  let actual;
  for (;;) {
    try { actual = await realpath(ancestor); break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; ancestor = path.dirname(ancestor); }
  }
  const destination = path.resolve(actual, path.relative(ancestor, requested));
  checkDestination(destination);
  try {
    const resolved = await realpath(destination);
    checkDestination(resolved);
    if (path.relative(resolved, destination) !== '' || !(await stat(destination)).isDirectory()) throw new Error('输出目标必须是普通目录。');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return destination;
}

export async function buildSite(output = path.join(root, 'dist-site')) {
  const destination = await resolveDestination(output);
  const parent = path.dirname(destination);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(path.join(parent, '.research-trail-site-'));
  try {
    for (const entry of await readdir(publicDir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:js|css|svg)$/.test(entry.name) || entry.name === privateModule) continue;
      await cp(path.join(publicDir, entry.name), path.join(staging, entry.name));
    }
    // Local installations use the private module; connected sites receive aliases through the authenticated API.
    await writeFile(path.join(staging, privateModule), 'export const localAliases = [];\n');
    await writeFile(path.join(staging, 'site-mode.js'), 'window.__RESEARCH_TRAIL_STATIC__ = true;\n');
    const source = await readFile(path.join(publicDir, 'index.html'), 'utf8');
    const index = source.replace(/(["'])\/(favicon\.svg|styles\.css|app\.js)\1/g, '$1./$2$1')
      .replace('<script type="module" src="./app.js"></script>', '<script src="./site-mode.js"></script>\n  <script type="module" src="./app.js"></script>');
    if (!index.includes('src="./site-mode.js"') || !index.includes('src="./app.js"')) throw new Error('静态入口构建失败。');
    await writeFile(path.join(staging, 'index.html'), index);
    await assertSitePrivacy(staging);
    const confirmed = await resolveDestination(destination);
    if (path.relative(destination, confirmed) !== '') throw new Error('输出目录在构建过程中发生变化。');
    await rm(destination, { recursive: true, force: true });
    await rename(staging, destination);
    return destination;
  } finally {
    if (path.dirname(staging) === parent && path.basename(staging).startsWith('.research-trail-site-'))
      await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log('静态站点已构建：' + await buildSite(process.argv[2]));
}
