import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { appRoot } from '../lib/service.mjs';
import { enqueueSync } from '../lib/sync-queue.mjs';
import { submitSync } from '../lib/sync-client.mjs';
import { applyReproductionSync, validateReproductionSync } from '../lib/reproductions.mjs';

const [file, ...flags] = process.argv.slice(2);
if (!file || flags.some(flag => !['--dry-run', '--queue-only'].includes(flag)) || flags.length > 1) {
  throw new Error('用法：node scripts/sync-reproduction.mjs 论文复现.json [--dry-run | --queue-only]');
}
const input = validateReproductionSync(JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')));
const dataDir = path.resolve(process.env.RESEARCH_DATA_DIR || path.join(appRoot, 'work', 'data'));
if (flags.includes('--dry-run')) {
  const state = JSON.parse(await readFile(path.join(dataDir, 'state.json'), 'utf8'));
  const result = applyReproductionSync(state, { id: 'preview', input });
  const paper = state.projects.find(project => project.id === input.projectId)?.reproductions?.find(p => p.id === result.reproductionId);
  console.log(JSON.stringify({ preview: true, ...result, ...(paper ? { title: paper.title, targets: paper.targets.length, checks: paper.checks.length } : {}) }, null, 2));
} else {
  const event = await enqueueSync(dataDir, 'reproduction', input);
  if (flags.includes('--queue-only')) console.log(JSON.stringify({ queued: true, id: event.id }));
  else {
    const result = await submitSync({ dataDir, eventId: event.id, port: Number(process.env.PORT || 4317) });
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'applied' || result.skipped) process.exitCode = 2;
  }
}
