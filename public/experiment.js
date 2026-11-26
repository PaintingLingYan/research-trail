import {stats} from './domain.js';
import {metricLabels,aggregationOf,journalMeasurement,legacyMeasurement} from './metric-profile.js';
export {metricLabels} from './metric-profile.js';
export const metricText=(key,value)=>typeof value!=='number'||!Number.isFinite(value)?'—':['brier','log_loss'].includes(key)?value.toFixed(4):(value*100).toFixed(2)+'%';
export function experimentContext(project,row) {
  const item=row.item;
  let run=project.runs.find(r=>r.id===item.recordId || r.id===item.runId);
  if(!run) {
    const matches=project.runs.filter(r=>r.path===item.run && (!row.source.server || r.server?.includes(row.source.server)));
    if(matches.length===1)run=matches[0];
  }
  const variant=project.variants.find(v=>v.id===run?.variantId),parent=project.variants.find(v=>v.id===variant?.parentId);
  const snapshot=run?project.snapshots?.filter(s=>s.runId===run.id).at(-1):null;
  const metrics=Object.fromEntries(Object.entries(item.metrics || {}).filter(([k,v])=>metricLabels[k]&&typeof v==='number'&&Number.isFinite(v)));
  let aggregation=item.metric_aggregation || '';
  if(!Object.keys(metrics).length && snapshot) {
    for(const key of Object.keys(metricLabels)) {
      const total=snapshot.summaryMetrics?.[key]?.value,fold=stats(snapshot.folds || [],key);
      if(total!=null)metrics[key]=total;else if(fold)metrics[key]=fold.mean;
    }
    aggregation=Object.keys(snapshot.summaryMetrics || {}).length?'总体指标优先；其余为逐折均值':'逐折均值';
  }
  const measurements=[];
  const add = (key,value,aggregation)=>{
    if (!Number.isFinite(value)) return;
    const index=measurements.findIndex(m=>m.key===key && m.aggregation===aggregation);
    const metric=legacyMeasurement(key,value,aggregation);
    if (index<0) measurements.push(metric);
    else measurements[index]=metric;
  };
  if (Object.keys(item.metrics || {}).length) {
    for (const [key,value] of Object.entries(item.metrics)) {
      if (Object.hasOwn(metricLabels,key)) add(key,value,aggregationOf(item.metric_aggregation));
    }
  } else if (snapshot) {
    for (const key of Object.keys(metricLabels)) {
      const summary=snapshot.summaryMetrics?.[key];
      if (summary) add(key,summary.value,aggregationOf(summary.aggregation));
      const fold=stats(snapshot.folds || [],key);
      if (fold) add(key,fold.mean,'fold_mean');
    }
  }
  for (const [key,value] of Object.entries(item.pooled_metrics || {})) if (Object.hasOwn(metricLabels,key)) add(key,value,'pooled');
  for (const [key,value] of Object.entries(item.fold_mean_metrics || {})) if (Object.hasOwn(metricLabels,key)) add(key,value,'fold_mean');
  measurements.push(...(snapshot?.measurements || []),...(item.journalMetrics || []).map(journalMeasurement));
  const changes=variant?.changes || [],notes=item.algorithm_notes || [];
  const structuredName=item.experimentCode ? item.experimentCode+' · '+item.title : '';
  const versionLabel=item.version ? 'v'+item.version+' '+item.versionTitle+' · r'+String(item.repetition).padStart(2,'0') : '';
  const configDiff=parent && variant?Object.keys({...parent.config,...variant.config}).filter(k=>JSON.stringify(parent.config?.[k])!==JSON.stringify(variant.config?.[k])).map(key=>({key,before:parent.config?.[key],after:variant.config?.[key]})):[];
  const evaluation = item.shared_validation_evaluation===true ? '留出折同时用于选模和评分' :
    item.shared_validation_evaluation===false ? '选模与测试使用不同的折' : '';
  return {run,variant,parent,snapshot,metrics,aggregation,measurements,changes,notes,configDiff,versionLabel,evaluation,
    name:structuredName || variant?.name || (item.name && !/^\d{8}_\d{6}__/.test(item.name)?item.name:item.record_title || item.name) || item.run?.split('/').at(-1),
    runPath:run?.path || item.parent_run || item.run,recordPath:run?.recordPath || item.record_path || (item.run?.startsWith('/')?item.run+'/RUN.md':''),
    resultPath:item.metric_source || snapshot?.sourcePath || '',baseline:parent?.name || item.source_baseline || ''};
}
