import { cp, mkdir, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = path.join(appRoot, 'skills', 'research-trail-sync');
const [option, value, ...extra] = process.argv.slice(2);
if (extra.length || option !== undefined && (option !== '--dest' || !value)) {
  throw new Error('用法：node scripts/install-skill.mjs [--dest <安装目录>]');
}
const destination = path.resolve(value || path.join(homedir(), '.codex', 'skills', 'research-trail-sync'));
await mkdir(destination, { recursive: true });
const relative = path.relative(await realpath(source), await realpath(destination));
if (!relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
  throw new Error('安装目录不能位于技能源码目录中。');
}
await cp(source, destination, { recursive: true, filter: name => name !== path.join(source, 'references', 'local-bindings.md') });
const portableRoot = (await realpath(appRoot)).split(path.sep).join('/');
const binding = [
  '# Local Research Trail bindings', '',
  'Application directory (RESEARCH_TRAIL_DIR): ' + portableRoot,
  'Default local endpoint: http://127.0.0.1:4317', '',
  'Read GET /api/state to verify the project identifier before writing. If loopback is unavailable, read work/data/state.json relative to the application directory. Use the helpers and never edit state.json directly.',
  'Run these helpers from the application directory or use their absolute paths:',
  '- scripts/register-subtask.mjs',
  '- scripts/sync-reproduction.mjs',
  '- scripts/publish-discovery.mjs',
  '',
  'Use only the configured SSH aliases and the authorized absolute run directories. Leave existing bindings and completion marks intact.',
  '',
].join('\n');
await writeFile(path.join(destination, 'references', 'local-bindings.md'), binding, 'utf8');
console.log('研迹同步技能已安装到 ' + destination);
