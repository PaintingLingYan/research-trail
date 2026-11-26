import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export function normalizeOrigin(raw) {
  if (typeof raw !== 'string' || !/^https?:\/\/[^/?#\\\s]+\/?$/i.test(raw.trim())) return null;
  try {
    const url = new URL(raw.trim());
    if (url.username || url.password) return null;
    if (url.protocol === 'https:') return url.origin;
    if (/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/i.test(raw.trim()) && url.protocol === 'http:') return url.origin;
  } catch {}
  return null;
}

const queues = new Map();
function serialized(dataDir, fn) {
  const file = path.resolve(dataDir, 'companion.json');
  const result = (queues.get(file) || Promise.resolve()).then(() => fn(file));
  const pending = result.catch(() => {});
  queues.set(file, pending);
  pending.then(() => { if (queues.get(file) === pending) queues.delete(file); });
  return result;
}
// The browser serializes an explicit default port without ":80".
const canonicalRequestOrigin = raw => normalizeOrigin(raw) ||
  (typeof raw === 'string' && /^http:\/\/(?:127\.0\.0\.1|localhost)$/i.test(raw) ? normalizeOrigin(raw + ':80') : null);
const origins = (values, normalize = normalizeOrigin) => [...new Set(values.map(normalize).filter(Boolean))];
const token = () => randomBytes(32).toString('hex');
const format = /^[a-f0-9]{64}$/;
async function write(file, config) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  await writeFile(temp, JSON.stringify(config, null, 2), { flag: 'wx', mode: 0o600 });
  await rename(temp, file);
}
async function read(file) {
  try {
    const config = JSON.parse(await readFile(file, 'utf8'));
    if (typeof config.token !== 'string' || !format.test(config.token) || !Array.isArray(config.allowedOrigins)) throw new Error('本地助手配置无效。');
    return { token: config.token, allowedOrigins: origins(config.allowedOrigins, canonicalRequestOrigin) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const config = { token: token(), allowedOrigins: [] };
    await write(file, config);
    return config;
  }
}
const withEnvironment = config => ({ ...config, envOrigins: origins((process.env.RESEARCH_COMPANION_ORIGINS || '').split(',')) });
export const loadCompanionConfig = dataDir => serialized(dataDir, async file => withEnvironment(await read(file)));
export function saveCompanionOrigins(dataDir, { action, origin } = {}) {
  const normalized = action === 'remove' ? canonicalRequestOrigin(origin) : normalizeOrigin(origin);
  if (!normalized || !['add', 'remove'].includes(action)) throw new Error('请输入有效来源，例如 https://example.site。');
  return serialized(dataDir, async file => {
    const config = await read(file);
    config.allowedOrigins = action === 'add' ? [...new Set([...config.allowedOrigins, normalized])] : config.allowedOrigins.filter(item => item !== normalized);
    await write(file, config);
    return withEnvironment(config);
  });
}
export const rotateCompanionToken = dataDir => serialized(dataDir, async file => {
  const config = { ...await read(file), token: token() };
  await write(file, config);
  return withEnvironment(config);
});
export function isAllowedCompanionOrigin(config, origin) {
  const normalized = canonicalRequestOrigin(origin);
  return Boolean(normalized && (config.allowedOrigins.includes(normalized) || config.envOrigins?.includes(normalized)));
}
export function validateCompanionToken(config, presented) {
  return typeof config?.token === 'string' && format.test(config.token) && typeof presented === 'string' && format.test(presented) &&
    timingSafeEqual(Buffer.from(config.token, 'hex'), Buffer.from(presented, 'hex'));
}
