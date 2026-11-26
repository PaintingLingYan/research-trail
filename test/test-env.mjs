import { spawnSync } from 'node:child_process';

process.env.RESEARCH_SSH_ALIASES = 'demo-gpu-01,demo-gpu-02';
process.env.PYTHONUTF8 = '1';

export const python = [process.env.PYTHON, 'python3', 'python'].filter(Boolean).find(command => {
  const result = spawnSync(command, ['--version'], { encoding: 'utf8' });
  return result.status === 0 && /^Python 3\./m.test(result.stdout + result.stderr);
});
