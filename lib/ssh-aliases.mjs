import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const safeAlias = value => /^[a-z0-9][a-z0-9_.-]*$/i.test(value);

export function sshConfigAliases(source) {
  const aliases = [];
  for (const line of source.split(/\r?\n/)) {
    const match = /^\s*Host(?:\s*=\s*|\s+)([^#]*)/i.exec(line);
    if (!match) continue;
    for (const value of match[1].match(/"[^"]*"|\S+/g) || []) {
      const alias = value.replace(/^"|"$/g, '');
      if (safeAlias(alias)) aliases.push(alias);
    }
  }
  return [...new Set(aliases)];
}
export function loadSSHAliases({ configured = process.env.RESEARCH_SSH_ALIASES, configFile = path.join(homedir(), '.ssh', 'config') } = {}) {
  const aliases = (configured || '').split(',').map(value => value.trim()).filter(safeAlias);
  try { aliases.push(...sshConfigAliases(readFileSync(configFile, 'utf8'))); }
  catch (error) { if (!['ENOENT','EACCES','EPERM'].includes(error.code)) throw error; }
  return [...new Set(aliases)];
}
