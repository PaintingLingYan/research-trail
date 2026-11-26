import {readFile} from 'node:fs/promises';
import {validateBundle} from '../lib/model.mjs';
import {validateSource} from '../lib/discovery.mjs';
import path from 'node:path';
import {enqueueSync} from '../lib/sync-queue.mjs';
import {submitSync} from '../lib/sync-client.mjs';
import {appRoot,readHealth,startBackground} from '../lib/service.mjs';
const file=process.argv[2];if(!file)throw new Error('用法：node publish-discovery.mjs 候选.json [--source] [--dry-run]');
const input=JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,'')),source=process.argv.includes('--source');
const validated=source?validateSource(input):validateBundle(input.bundle || input);
if(process.argv.includes('--dry-run'))console.log(JSON.stringify({mode:'preview',kind:source?'source':'bundle',name:validated.name},null,2));
else {
  const dataDir=path.resolve(process.env.RESEARCH_DATA_DIR || path.join(appRoot,'work','data')), port=Number(process.env.PORT || 4317);
  const event=await enqueueSync(dataDir,source?'discovery-source':'discovery-candidate',input);
  if(!await readHealth(port))try{await startBackground(port);}catch{}
  const receipt=await submitSync({dataDir,eventId:event.id,port});
  console.log(JSON.stringify(receipt,null,2));
  if(receipt.status!=='applied')process.exitCode=2;
}
