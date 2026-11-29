"""Bound run progress only. Executed from stdin with -B; no remote files created."""
import json
import math
import os
from pathlib import Path
import re
import sys
from datetime import datetime, timezone, timedelta


def guard(event, args):
    if event == "open":
        _, mode, flags = args
        if isinstance(mode, str) and any(c in mode for c in "wax+") or isinstance(flags, int) and flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND):
            raise PermissionError("Read-only collector")
    if event in ("os.mkdir", "os.remove", "os.rmdir", "os.rename", "os.chmod", "os.chown", "os.utime", "subprocess.Popen"):
        raise PermissionError("Read-only collector")


sys.addaudithook(guard)



def read(p):
    try:
        if p.stat().st_size > 2_000_000:
            return {}
        value = json.loads(p.read_text())
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def stamp(value=None):
    zone = timezone(timedelta(hours=8))
    return (datetime.fromtimestamp(value, zone) if value else datetime.now(zone)).isoformat(timespec="seconds")


def normalized_state(value):
    value = str(value or 'unknown').lower()
    if value.startswith('failed') or value in ('error', 'finished_with_failures'):
        return 'failed'
    if value in ('completed_pending_review', 'fivefold_complete', 'folds_complete'):
        return 'results_available'
    return value


def collect_run(root, model=None, model_state=None):
    status_paths = ([root / 'results' / model / 'status.json'] if model else []) + [root / p for p in ('results/status.json','status.json','logs/status.json','logs/state.json','logs/current_step.json','logs/launch.json','state.json','completion_check_20261105_141912/logs/supervisor_exit.json')]
    # Per-model state must not inherit the controller's success or failure.
    if model:
        status_paths = status_paths[:1]
    records = [read(p) for p in status_paths]
    index = next((i for i,s in enumerate(records) if s.get('state') or s.get('status')), None)
    status = records[index] if index is not None else {}
    status_path = status_paths[index] if index is not None else None
    # The child's latest status is more specific than the controller's cached phase.
    # A controller failure/exit still takes precedence over a stale running file.
    raw_state = model_state if normalized_state(model_state)=='failed' else status.get('state',status.get('status',model_state or 'unknown'))
    out = {"name": root.name, "run": str(root), "state": status.get("state", status.get("status", "unknown")),
           "status_updated": next((status[k] for k in ('checked','updated','finished','end','time','started','updated_at') if status.get(k)), stamp(status_path.stat().st_mtime) if status_path else None), "verified": raw_state == "completed_verified"}
    out['state'] = normalized_state(raw_state)
    out['raw_state'] = raw_state
    out['status_source'] = str(status_path) if status_path else ''
    if model:
        out.update(name=model,run=str(root / 'results' / model),parent_run=str(root),model=model)
    out["exit_code"] = status.get("exit_code")
    if out["exit_code"] is None:
        try:
            exit_txt = (root / 'logs' / 'exit_code.txt').read_text().strip()
            if re.fullmatch(r'-?\d+', exit_txt):
                out["exit_code"] = int(exit_txt)
                if out["exit_code"] != 0:
                    out["state"] = "failed"
        except OSError:
            pass
    exit_record = read(root / 'results' / (model+'_training_exit.json')) if model else {}
    if isinstance(exit_record.get('exit_code'),int):
        out['exit_code']=exit_record['exit_code']
        if out['exit_code']!=0:
            out['state']='failed'
    candidates = ([root / 'results' / model / n for n in ('summary.json','summary_5fold.json')] if model else summary_candidates(root))
    summary_path = next((p for p in candidates if read(p)), None)
    summary = read(summary_path) if summary_path else {}
    if not model and not summary:
        # A single-model run may keep its summary one directory below results.
        nested = sorted((root / 'results').glob('*/summary_5fold.json'))[:32] + sorted((root / 'results').glob('*/summary.json'))[:32]
        if len(nested)==1:
            summary_path=nested[0];summary=read(summary_path)
    summary_state = normalized_state(summary.get('status') or summary.get('verification_status'))
    if summary_state in ('results_available','completed','completed_verified') and out['state'] not in ('failed','interrupted') and out['exit_code'] in (None,0):
        out['state']='completed_verified' if summary_state=='completed' and out['exit_code']==0 else summary_state
        if out['state']=='completed_verified':
            out['verified']=True
        out['status_updated']=summary.get('time') or summary.get('end') or stamp(summary_path.stat().st_mtime)
        if not out['status_source'] and summary_path:
            out['status_source']=str(summary_path)
        if isinstance(summary.get('folds'),int):
            out['completed_folds']=summary['folds']
            out['total_folds']=summary['folds']
        elif isinstance(summary.get('completed_folds'),list) and summary['completed_folds']:
            out['completed_folds']=len(summary['completed_folds'])
            fold_count = summary.get('fold_count')
            out['total_folds']=fold_count if isinstance(fold_count,int) and fold_count>=len(summary['completed_folds']) else len(summary['completed_folds'])
    if isinstance(summary.get("best_epoch"), int):
        out["best_epoch"] = summary["best_epoch"]
    for key in ("prepared", "total_cases", "completed_folds", "total_folds", "verified_bytes", "expected_bytes", "verified_files", "expected_files"):
        if isinstance(status.get(key), (int, float)) and math.isfinite(status[key]):
            out[key] = status[key]
    if isinstance(status.get('done'),int) and isinstance(status.get('total'),int):
        out.update(prepared=status['done'],total_cases=status['total'])
    processes = []
    for s in records:
        if not isinstance(s.get("pid"), int):
            continue
        p = Path("/proc", str(s["pid"]))
        try:
            cmd = (p / "cmdline").read_bytes().replace(b"\0", b" ").decode(errors="replace")
            live = ") Z " not in (p / "stat").read_text()
            processes.append((live, str(root) in cmd))
        except OSError:
            processes.append((False, True))
    if processes:
        out["pid_alive"] = any(live and bound for live, bound in processes)
        out["process_confirmed"] = any(bound for _, bound in processes)
    logs = [root / 'logs' / (model+'_training.log')] if model else [root / "logs" / n for n in ("driver.log", "runner.log", "train.log", "stdout.log",'pipeline.log','controller.log','bootstrap.log')]
    if not model:
        logs += sorted((root / 'logs').glob('*_training.log'))[:32]
    logs = [p for p in logs if p.is_file()]
    if logs:
        log = max(logs, key=lambda p: p.stat().st_mtime)
        out["log_updated"] = stamp(log.stat().st_mtime)
        with log.open("rb") as f:
            f.seek(max(0, log.stat().st_size - 32000))
            tail = f.read().decode(errors="replace")
        matches = re.findall(r"(?i)\b(?:epoch|ep)[\s:=\[\]]*(\d+)(?:\s*/\s*(\d+))?", tail)
        if matches:
            out["latest_epoch"] = int(matches[-1][0])
            if matches[-1][1]:
                out["total_epochs"] = int(matches[-1][1])
        counts = re.findall(r'Extraction progress completed=(\d+) total=(\d+)',tail)
        if counts:
            out.update(prepared=int(counts[-1][0]),total_cases=int(counts[-1][1]))
        folds = re.findall(r'Fold complete\b[^\n]*?fold=(\d+)',tail)
        json_folds = re.findall(r'"status"\s*:\s*"fold_completed"[^\n]*?"fold"\s*:\s*(\d+)',tail)
        # Fold indices are zero-based; the final completed fold gives the count.
        if folds or json_folds:
            out.update(completed_folds=max(map(int,folds+json_folds))+1,total_folds=5)
            out['training_phase']='fold_training'
        if 'Fivefold training complete' in tail:
            out.update(completed_folds=5,total_folds=5)
    if out['state'] in ('fivefold_head_training','fold_training'):
        out['training_phase']='fold_training'
    out.update(experiment_metadata(root,summary,summary_path))
    return out


def collect_items(root):
    controller=read(root / 'results/status.json')
    models=controller.get('models')
    if isinstance(models,dict) and models:
        return [collect_run(root,model,state if isinstance(state,str) else None) for model,state in list(models.items())[:32] if re.fullmatch(r'[A-Za-z0-9_-]{1,80}',model)]
    return [collect_run(root)]

paths = json.loads(sys.argv[1]) if sys.argv[1].startswith('[') else [sys.argv[1]]
items = []
for p in paths:
    try:
        items.extend(collect_items(Path(p)))
    except (OSError, ValueError, TypeError):
        items.append({"run": p, "name": Path(p).name, "state": "unknown", "collection_error": "该运行状态读取失败"})
print(json.dumps({"checked": stamp(), "items": items}, allow_nan=False))
