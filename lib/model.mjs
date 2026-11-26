import { createHash, randomUUID } from 'node:crypto';
import { createProjectModel } from '../public/project-model.js';
export { stamp } from '../public/project-model.js';
export { METRICS, stats, comparison } from '../public/domain.js';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const { saveMetricProfile, validateBundle, migrateProjects, renameProject, deleteProject, restoreProject, editVariant, mergeImport } = createProjectModel(digest, randomUUID);
