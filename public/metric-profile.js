export const metricLabels={auc:'AUC',acc:'ACC',precision:'Precision',f1:'F1',recall:'Recall',specificity:'Specificity',
  ap:'AUPRC (AP)',brier:'Brier',log_loss:'Log loss',bacc:'BACC',weighted_f1:'Weighted F1'};
export const metricAggregations={pooled:'合并各折预测（Pooled）',fold_mean:'逐折均值',overall:'总体／单次',unknown:'汇总口径未标注'};
export const metricKeyValid = value => typeof value==='string' && /^[a-z][a-z0-9_]{0,39}$/.test(value);
export const metricAggregationValid = value => typeof value==='string' && value!=='unknown' && Object.hasOwn(metricAggregations,value);
const alias = {
  accuracy:'acc', sensitivity:'recall', average_precision:'ap', auprc:'ap', auroc:'auc',
  balanced_accuracy:'bacc', 'logloss':'log_loss', 'weightedf1':'weighted_f1',
};
const lowerMetrics = new Set(['brier', 'log_loss', 'loss', 'mae', 'rmse', 'mse', 'error', 'error_rate', 'ece', 'latency', 'time', 'train_time', 'inference_time', 'brier_score']);
const higherMetrics = new Set(['auc', 'ap', 'acc', 'f1', 'recall', 'specificity', 'precision', 'bacc', 'weighted_f1', 'dice', 'iou']);

export function metricDirection(key) {
  const normalized = String(key ?? '').trim().toLowerCase().replace(/[ -]+/g, '_');
  const canonical = Object.hasOwn(alias, normalized) ? alias[normalized] : normalized;
  if (lowerMetrics.has(canonical)) return 'lower';
  return higherMetrics.has(canonical) ? 'higher' : 'neutral';
}

export function deltaTone(key, delta) {
  const direction = metricDirection(key);
  if (!Number.isFinite(delta) || !delta || direction === 'neutral') return 'neutral';
  return (direction === 'higher' ? delta > 0 : delta < 0) ? 'better' : 'worse';
}

const historicalJournal = {
  '合并auc':{key:'auc',aggregation:'pooled'}, '五折auc均值':{key:'auc',aggregation:'fold_mean'},
  '逐折平均auc':{key:'auc',aggregation:'fold_mean'},
};
const unitAliases=new Map([
  ['0–1','ratio'],['0-1','ratio'],['比例','ratio'],['%', 'percent'],['百分比','percent'],
  ['无量纲','unitless'],['个','count'],['s','seconds'],['秒','seconds'],['ms','milliseconds'],['毫秒','milliseconds'],
  ['min','minutes'],['分钟','minutes'],
]);
export const unitNames={ratio:'比例 (0–1)',percent:'百分比 (%)',unitless:'无量纲',count:'计数',seconds:'秒 (s)',milliseconds:'毫秒 (ms)',minutes:'分钟 (min)'};
const symbols={ratio:'',percent:'%',unitless:'',count:'',seconds:' s',milliseconds:' ms',minutes:' min'};
const unitOf = value => unitAliases.get(value) || value;
const rawUnit = key => ['brier','log_loss'].includes(key) ? 'unitless' : 'ratio';
const knownKey = name => {
  const term=name.toLowerCase().replaceAll(/\s+/g,'');
  if (Object.hasOwn(alias,term)) return alias[term];
  return Object.hasOwn(metricLabels,term)?term:null;
};

export function normalizeMetricRules(input) {
  if (!Array.isArray(input) || !input.length || input.length>30) throw new Error('请设置 1 至 30 条指标规则。');
  const seen=new Set();
  return input.map(row=>{
    const {key,aggregation,decimals} = row || {};
    const label=typeof row?.label==='string'?row.label.trim():'';
    const unit=typeof row?.unit==='string'?unitOf(row.unit.trim()):'';
    const definition=typeof row?.definition==='string'?row.definition.trim():'';
    if (!metricKeyValid(key) || !label || label.length>60 ||
        !metricAggregationValid(aggregation) ||
        !unit || unit.length>30 || !Number.isInteger(decimals) || decimals<0 || decimals>8 ||
        row?.definition!=null && (typeof row.definition!=='string' || definition.length>300)) {
      throw new Error('检查指标编号、显示名称、口径、单位和小数位。');
    }
    const id=[key,aggregation].join(':');
    if (seen.has(id)) throw new Error('同一指标和汇总口径只能设置一次。');
    seen.add(id);
    return {key,label,aggregation,unit,decimals,...(definition?{definition}:{})};
  });
}
export function normalizeSnapshotMeasurements(input) {
  if (!Array.isArray(input) || input.length>500) throw new Error('每份快照最多记录 500 条结构化指标。');
  const seen=new Set();
  return input.map(row=>{
    const {key,value,aggregation}=row || {};
    const scope=typeof row?.scope==='string'?row.scope.trim():'';
    const unit=typeof row?.unit==='string'?unitOf(row.unit.trim()):'';
    if (!metricKeyValid(key) || !Number.isFinite(value) || !metricAggregationValid(aggregation) ||
        !unit || unit.length>30 || scope.length>100 ||
        row.scope!=null && typeof row.scope!=='string' ||
        formatMeasurement(value,unit,{unit,decimals:2})===null)
      throw new Error('结构化指标的编号、数值、口径、单位或范围无效。');
    const identity=JSON.stringify([key,aggregation,scope]);
    if (seen.has(identity)) throw new Error('同一快照的指标、口径和范围重复。');
    seen.add(identity);
    return {key,value,aggregation,unit,scope};
  });
}
export function aggregationOf(value='') {
  const name=String(value).trim().toLowerCase();
  if (/^(pooled(?:\b|_)|合并各折|汇总折外)/.test(name)) return 'pooled';
  if (/^(逐折均值|逐折平均|fold_mean$|mean[-_ ]fold\b)/.test(name)) return 'fold_mean';
  if (/^(总体|结果文件中的测试集指标$|overall\b)/.test(name)) return 'overall';
  return 'unknown';
}
export function baselineRule(key, aggregation='overall') {
  const unit=rawUnit(key)==='unitless'?'unitless':'percent';
  const label=Object.hasOwn(metricLabels,key)?metricLabels[key]:key;
  return {key,label,aggregation,unit,decimals:unit==='percent'?2:4};
}
export function numericMeasurement(value, sourceUnit, displayUnit, delta=false) {
  if (!Number.isFinite(value)) return null;
  const from=unitOf(sourceUnit),to=unitOf(displayUnit);
  if (!delta && (from==='ratio' && (value<0 || value>1) || from==='percent' && (value<0 || value>100))) return null;
  const scales={ratio:1,percent:.01,seconds:1,milliseconds:.001,minutes:60};
  const ratioUnits=['ratio','percent'], timeUnits=['seconds','milliseconds','minutes'];
  const conversion=[ratioUnits,timeUnits].some(group=>group.includes(from)&&group.includes(to));
  if (from!==to && !conversion) return null;
  const result=from===to ? value : value*scales[from]/scales[to];
  return Number.isFinite(result)?result:null;
}
export function formatMeasurement(value, sourceUnit, rule, delta=false) {
  const result=numericMeasurement(value,sourceUnit,rule.unit,delta);
  if (result===null) return null;
  const to=unitOf(rule.unit);
  const suffix=delta && to==='percent'?' 个百分点':Object.hasOwn(symbols,to)?symbols[to]:' '+to;
  return (delta && result>0?'+':'')+result.toFixed(rule.decimals)+suffix;
}
export function measurementDifference(left,right,rule) {
  const a=numericMeasurement(left?.value,left?.unit,rule.unit),b=numericMeasurement(right?.value,right?.unit,rule.unit);
  return a===null || b===null?null:b-a;
}
export function legacyMeasurement(key,value,aggregation,scope='') {
  return {key,value,aggregation,scope,unit:rawUnit(key)};
}
export function journalMeasurement(event) {
  const cleaned=event.name.toLowerCase().replaceAll(/\s+/g,'');
  const old=Object.hasOwn(historicalJournal,cleaned)?historicalJournal[cleaned]:null;
  return {key:event.metricKey || old?.key || knownKey(event.name) || event.name,
    label:event.name, aggregation:event.aggregation || old?.aggregation || 'unknown',scope:event.scope?.trim() || '',
    unit:unitOf(event.unit),value:event.value};
}

export function metricDisplay(measurements, profile) {
  const rules=profile?.rules;
  const buckets=new Map(), extra=[];
  for (const entry of measurements) {
    const index=rules?.findIndex(r=>r.key===entry.key && r.aggregation===entry.aggregation);
    const known=Object.hasOwn(metricLabels,entry.key);
    const defaultRule=known ? baselineRule(entry.key,entry.aggregation) :
      {label:entry.label || entry.key,unit:entry.unit,decimals:6};
    const rule=rules ? rules[index] : defaultRule;
    const text=rule && formatMeasurement(entry.value,entry.unit,rule);
    if (!text) { if(Number.isFinite(entry.value)) extra.push(entry); continue; }
    const group=buckets.get(entry.scope) || new Map();
    const id=JSON.stringify([entry.key,entry.aggregation]);
    group.set(id,{label:rule.label,aggregation:entry.aggregation,text,order:index ?? stableOrder(entry)});
    buckets.set(entry.scope,group);
  }
  return {groups:[...buckets].map(([scope,items])=>({scope,items:[...items.values()].sort((a,b)=>a.order-b.order)})),extra};
}

function stableOrder(entry) {
  const position=Object.keys(metricLabels).indexOf(entry.key);
  return position<0?100:position*4+Object.keys(metricAggregations).indexOf(entry.aggregation);
}
