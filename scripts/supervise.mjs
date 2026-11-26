import { supervise, appRoot } from '../lib/service.mjs';
await supervise({root:process.env.RESEARCH_SERVICE_ROOT || appRoot});
