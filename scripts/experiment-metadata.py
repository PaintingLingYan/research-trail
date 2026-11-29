"""Shared definitions prepended to read-only collectors; returns aggregate metadata only."""
import math as _metadata_math
import re as _metadata_re

def normalized_metrics(values, percent=False):
    aliases = {'accuracy':'acc','sensitivity':'recall','average_precision':'ap','balanced_accuracy':'bacc'}
    allowed = {'acc','auc','precision','f1','recall','specificity','ap','brier','log_loss','bacc','weighted_f1'}
    metrics, fold_mean = {}, False
    if not isinstance(values,dict):
        return metrics, fold_mean
    def numeric(x):
        return type(x) in (int,float) and _metadata_math.isfinite(x)
    for key,value in values.items():
        key = aliases.get(key,key)
        if key not in allowed:
            continue
        scale = 100 if percent else 1
        if isinstance(value,dict):
            if numeric(value.get('mean_percent')):
                value, scale = value['mean_percent'], 100
            else:
                value = value.get('mean')
            fold_mean |= numeric(value)
        if numeric(value):
            value /= scale
            if value>=0 and (key in ('brier','log_loss') or value<=1):
                metrics[key] = value
    return metrics, fold_mean


def experiment_metadata(root, summary=None, summary_path=None):
    metadata = {"outcomeSchemaVersion": 2, "record_path": str(root / 'RUN.md')}
    record = root / 'RUN.md'
    try:
        if record.stat().st_size <= 100000:
            text = record.read_text(encoding='utf-8', errors='replace')
            title = _metadata_re.search(r'^#\s+(.{1,200})$', text, _metadata_re.M)
            if title:
                metadata['record_title'] = title.group(1)
            notes = []
            for line in text.splitlines():
                match = _metadata_re.match(r'^\s*(?:[-*]\s*)?(Purpose(?:/hypothesis)?|Hypothesis|Changes?|Algorithm changes?|Version\d*|实验目的|目的|假设|算法改动|核心改动|修改内容|版本说明|Source baseline|Command)\s*[:：]\s*(.{1,3000})$',line,_metadata_re.I)
                if not match:
                    continue
                label,value = match.groups()
                if _metadata_re.search(r'password|passwd|api[_-]?key|secret|access[_-]?token',value,_metadata_re.I):
                    continue
                if label.lower() == 'source baseline':
                    metadata['source_baseline'] = value
                elif label.lower() == 'command':
                    metadata['record_command'] = value
                else:
                    notes.append({'label':label, 'text':value[:2000], 'sourcePath':str(record)})
            metadata['algorithm_notes'] = notes[:12]
    except OSError:
        pass
    if summary is None:
        candidates = summary_candidates(root)
        for candidate in candidates:
            value = read(candidate)
            if value:
                summary,summary_path = value,candidate
                break
    summary = summary or {}
    metrics, fold_mean = normalized_metrics(summary.get('test_metrics', summary.get('metrics')))
    pooled, _ = normalized_metrics(summary.get('pooled_oof_percent'),percent=True)
    pooled_proportions, _ = normalized_metrics(summary.get('pooled'))
    pooled.update(pooled_proportions)
    mean_metrics, _ = normalized_metrics({'auc':summary.get('mean_fold_auc')})
    if mean_metrics:
        metadata['fold_mean_metrics'] = mean_metrics
    if type(summary.get('shared_validation_evaluation')) is bool:
        metadata['shared_validation_evaluation'] = summary['shared_validation_evaluation']
    aggregation = '逐折均值' if fold_mean else '结果文件中的测试集指标'
    if not metrics:
        if pooled:
            metrics, aggregation = pooled, '合并各折预测（Pooled）'
        elif mean_metrics:
            metrics, aggregation = mean_metrics, '逐折均值'
    if metrics:
        metadata['metrics'] = metrics
        metadata['metric_source'] = str(summary_path) if summary_path else ''
        metadata['metric_aggregation'] = aggregation
    elif isinstance(summary.get('models'), list) and summary['models']:
        journal_metrics = []
        for entry in summary['models'][:32]:
            if not isinstance(entry, dict):
                continue
            scope = ' / '.join(str(entry.get(k) or '').strip() for k in ('model_type', 'task_name') if str(entry.get(k) or '').strip())
            p = entry.get('pooled') if isinstance(entry.get('pooled'), dict) else {}
            auc_val = p.get('auc_cal') if isinstance(p.get('auc_cal'), (int, float)) else p.get('auc_raw')
            if isinstance(auc_val, (int, float)) and _metadata_math.isfinite(auc_val) and 0 <= auc_val <= 1:
                journal_metrics.append({'name': 'AUC', 'metricKey': 'auc', 'value': float(auc_val), 'unit': 'ratio', 'aggregation': 'pooled', 'scope': scope})
            fm_auc = entry.get('auc_cal_mean') if isinstance(entry.get('auc_cal_mean'), (int, float)) else entry.get('auc_raw_mean')
            if isinstance(fm_auc, (int, float)) and _metadata_math.isfinite(fm_auc) and 0 <= fm_auc <= 1:
                journal_metrics.append({'name': 'AUC', 'metricKey': 'auc', 'value': float(fm_auc), 'unit': 'ratio', 'aggregation': 'fold_mean', 'scope': scope})
        if journal_metrics:
            metadata['journalMetrics'] = journal_metrics
            metadata['metric_source'] = str(summary_path) if summary_path else ''
            metadata['metric_aggregation'] = '合并各折预测（Pooled）'
    metadata['pooled_metrics'] = pooled
    if isinstance(summary.get('best_epoch'),int):
        metadata['best_epoch'] = summary['best_epoch']
    return metadata


def summary_candidates(root):
    paths = [root / p for p in ('results/main/final_summary.json','results/final_summary.json','results/summary.json','results/fivefold_summary.json','summary.json','summary_5fold.json','results/metrics.json')]
    return paths
