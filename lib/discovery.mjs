import {readFile,writeFile,readdir,mkdir,stat} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {digest,validateBundle} from './model.mjs';
import {refreshSSHAliases} from './subtasks.mjs';
const appRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export function validateSource(input) {
  if(!refreshSSHAliases().includes(input.alias) || typeof input.root!=='string' || !/^\/[a-zA-Z0-9_./-]+$/.test(input.root)
    || !input.root.includes('/codex-work/') || input.root.split('/').includes('..') || input.root.length>1500) throw new Error('请选择已配置的服务器，并填写 codex-work 下的课题绝对路径。');
  if(typeof input.name!=='string' || !input.name.trim() || input.name.length>100) throw new Error('请填写来源项目名称。');
  return {id:digest([input.alias,input.root.replace(/\/$/,'')]).slice(0,20),alias:input.alias,root:input.root.replace(/\/$/,''),name:input.name.trim(),targetProjectId:typeof input.targetProjectId==='string'?input.targetProjectId:''};
}
export async function readSources(dataDir) {
  try {return JSON.parse(await readFile(path.join(dataDir,'discovery-sources.json'),'utf8')).map(validateSource);} catch(e){if(e.code==='ENOENT')return [];throw e;}
}
export async function addSource(dataDir,input) {
  const source=validateSource(input), sources=await readSources(dataDir);
  const index=sources.findIndex(s=>s.id===source.id);if(index<0)sources.push(source);else sources[index]=source;
  await mkdir(dataDir,{recursive:true});await writeFile(path.join(dataDir,'discovery-sources.json'),JSON.stringify(sources,null,2));
  return sources;
}
export async function collectRecords(source) {
  const script=await readFile(path.join(appRoot,'scripts/discover-readonly.py'),'utf8');
  const encoded=Buffer.from(`import sys;sys.argv=['discovery',${JSON.stringify(source.root)}];exec(compile(sys.stdin.read(),'readonly_discovery','exec'))`).toString('base64');
  return new Promise((resolve,reject)=>{
    const child=spawn('ssh',['-o','BatchMode=yes','-o','ConnectTimeout=8','-o','ServerAliveInterval=5','-o','ServerAliveCountMax=1',source.alias,`python3 -B -c 'import base64;exec(base64.b64decode("${encoded}"))'`],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    let out='',size=0,finished=false;
    const end=(error,result)=>{if(finished)return;finished=true;clearTimeout(timer);error?reject(error):resolve(result);};
    const timer=setTimeout(()=>{child.kill();end(new Error('读取超时'));},25000);
    child.stdout.on('data',data=>{size+=data.length;if(size>2000000){child.kill();end(new Error('运行记录过多'));}else out+=data;});
    child.stderr.resume();child.stdin.on('error',()=>{});child.on('error',()=>end(new Error('SSH 无法启动')));
    child.on('close',code=>{if(code!==0)return end(new Error('来源读取失败，请检查 SSH 连接和目录'));try {const value=JSON.parse(out);if(!Array.isArray(value.records))throw new Error();end(null,value);}catch{end(new Error('运行记录格式无效'));}});
    child.stdin.end(script);
  });
}
export function recordsBundle(source,records,state) {
  const target=state.projects.find(p=>p.id===source.targetProjectId);
  if(source.targetProjectId&&!target)throw new Error('来源绑定的项目不存在。');
  const seen=new Set();
  const fresh=records.filter(r=>typeof r.path==='string' && r.path.startsWith(source.root+'/') && path.posix.normalize(r.path)===r.path && r.recordPath===r.path+'/RUN.md'
    && !seen.has(r.path) && (seen.add(r.path),true)
    && !state.projects.some(p=>p.runs.some(x=>x.path===r.path && (p.id===source.targetProjectId || (x.server || '').includes(source.alias)))));
  if(!fresh.length)return null;
  const id=target?.id || 'discovered-'+source.id;
  const variants=[],runs=[];
  for(const record of fresh) {
    const key=digest([source.alias,record.path]).slice(0,20), vid='v-'+key;
    const name=record.name?.slice(0,180)||record.path.split('/').at(-2);
    const runName=record.path.split('/').at(-1),stamp=runName.match(/^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})__/);
    const startedAt=stamp?`${stamp[1]}-${stamp[2]}-${stamp[3]}T${stamp[4]}:${stamp[5]}:${stamp[6]}+08:00`:'';
    variants.push({id:vid,name,code:record.path.split('/').at(-2).slice(0,40),parentId:null,summary:'从 RUN.md 识别的运行记录',category:'自动识别',config:{sourceRun:record.path},evidence:[{name:'运行记录',path:record.recordPath,kind:'markdown'}]});
    runs.push({id:'r-'+key,variantId:vid,name:runName,path:record.path,recordPath:record.recordPath,server:source.alias,state:record.state,startedAt,recordOrigin:'discovery',reason:'状态来自 RUN.md；未推断算法关系或结果指标。'});
  }
  return {schemaVersion:1,project:{id,name:target?.name || source.name,demo:false,baselineId:variants[0].id,variants,runs,snapshots:[]}};
}
export async function scanCandidates(dataDir,state,collector=collectRecords) {
  const sources=await readSources(dataDir),candidates=[],warnings=[];
  await Promise.allSettled(sources.map(async source=>{try {
    const value=await collector(source),bundle=recordsBundle(source,value.records,state);
    if(bundle)candidates.push({id:digest(bundle),name:bundle.project.name,source:source.alias+' · '+source.root,kind:'records',bundle,targetProjectId:source.targetProjectId});
    if(value.truncated)warnings.push(source.name+'：本次最多识别 300 份记录');
  }catch(e){warnings.push(source.name+'：'+e.message);}}));
  const inbox=path.join(dataDir,'discovery-inbox');
  await mkdir(inbox,{recursive:true});
  for(const file of (await readdir(inbox,{withFileTypes:true})).filter(f=>f.isFile()&&f.name.endsWith('.json')).slice(0,100)) {
    try {
      if((await stat(path.join(inbox,file.name))).size>15*1024*1024)throw new Error('large');
      const raw=JSON.parse(await readFile(path.join(inbox,file.name),'utf8')),p=validateBundle(raw.bundle || raw),bundle={schemaVersion:1,project:p};
      if(state.imports.some(i=>i.fingerprint===digest(p)))continue;
      candidates.push({id:digest(bundle),name:p.name,source:typeof raw.sourceLabel==='string'?raw.sourceLabel:'Skill 候选包',kind:'bundle',bundle,targetProjectId:''});
    }catch {warnings.push(file.name+'：候选包格式无效');}
  }
  return {sources,candidates,warnings,checkedAt:new Date().toISOString()};
}
export async function publishCandidate(dataDir,input) {
  const p=validateBundle(input.bundle || input),bundle={schemaVersion:1,project:p};
  const id=digest(bundle),folder=path.join(dataDir,'discovery-inbox');await mkdir(folder,{recursive:true});
  await writeFile(path.join(folder,id+'.json'),JSON.stringify({bundle,sourceLabel:typeof input.sourceLabel==='string'?input.sourceLabel.slice(0,200):'Skill 候选包'},null,2));
  return {id,name:p.name};
}
