"""Read RUN.md metadata in the declared task area; no training or remote writes."""
import json
import os
from pathlib import Path
import re
import sys

def guard(event, args):
    if event == 'open':
        _, mode, flags = args
        if isinstance(mode,str) and any(c in mode for c in 'wax+') or isinstance(flags,int) and flags & (os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND):
            raise PermissionError('Read-only discovery')
    if event in ('os.mkdir','os.remove','os.rmdir','os.rename','os.chmod','os.chown','subprocess.Popen'):
        raise PermissionError('Read-only discovery')
sys.addaudithook(guard)
root=Path(sys.argv[1]); records=[]; truncated=False
if not root.is_dir():
    raise FileNotFoundError('Task area unavailable')
for base, dirs, files in os.walk(root, followlinks=False):
    dirs[:]=sorted(d for d in dirs if not (Path(base)/d).is_symlink() and not d.startswith('.') and d not in ('data','datasets','weights','checkpoints','features','logs','results','tmp','code','inputs','scripts','node_modules','venv','__pycache__'))
    if len(Path(base).relative_to(root).parts)>=5: dirs[:]=[]
    if 'RUN.md' not in files: continue
    file=Path(base)/'RUN.md'
    if file.is_symlink() or file.stat().st_size>100000: continue
    content=file.read_text(encoding='utf-8',errors='replace')
    # Only labeled state fields count. Narrative mentions of completion do not.
    matches=re.findall(r'(?im)^\s*(?:[-*]\s*)?(?:\*\*)?(?:status|state|状态|运行状态)(?:\*\*)?\s*[:：]\s*(.{1,160})$',content)
    value=matches[-1].strip(' `*').lower() if matches else ''
    state='unknown'
    if re.match(r'(?:completed(?:_verified)?|ended|已完成|完成)(?:$|\b|[，；。\s])',value): state='ended'
    elif re.match(r'(?:failed|失败|报错)',value):state='failed'
    elif re.match(r'(?:interrupted|中断)',value):state='interrupted'
    elif re.match(r'(?:running|运行中|started)',value):state='running'
    elif re.match(r'(?:planned|计划|prepared)',value):state='planned'
    heading=re.search(r'^#\s+(.{1,180})$',content,re.M)
    records.append({'path':str(Path(base)),'recordPath':str(file),'name':heading.group(1) if heading else Path(base).parent.name,'state':state})
    if len(records)>=300: truncated=True;break
print(json.dumps({'records':records,'truncated':truncated},ensure_ascii=False))
