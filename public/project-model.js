import { normalizeMetricRules, normalizeSnapshotMeasurements } from './metric-profile.js';
import { METRICS } from './domain.js';

export const stamp = () => new Date().toISOString();
export function createProjectModel(digest, randomUUID) {
  function saveMetricProfile(state, projectId, input) {
    const project=state.projects.find(p=>p.id===projectId);
    if (!project) throw new Error('项目不存在。');
    const before=project.metricProfile;
    if (input.revision!==(before?.revision || 0)) throw new Error('指标规则已更新，请重新打开后再编辑。');
    const rules=normalizeMetricRules(input.rules);
    if (JSON.stringify(before?.rules)===JSON.stringify(rules)) return;
    project.metricProfile={revision:(before?.revision || 0)+1,rules};
    state.events.push({type:'project-metric-profile',id:randomUUID(),projectId,at:stamp(),
      before:before || null,after:project.metricProfile});
    state.revision++;
  }
  const text = (value, max = 12000) => typeof value === 'string' ? value.slice(0, max) : '';
  const list = value => Array.isArray(value) ? value : [];
  const id = (value, fallback) => text(value, 160) || fallback;
  const unique = values => new Set(values).size === values.length;
  const states = new Set(['planned', 'running', 'ended', 'failed', 'interrupted', 'unknown']);

  function validateBundle(input) {
    if (!input || input.schemaVersion !== 1 || !input.project || typeof input.project !== 'object') {
      throw new Error('导入格式不匹配：需要 schemaVersion: 1 和 project。请下载导入模板。');
    }
    const p = input.project;
    if (!text(p.name).trim()) throw new Error('课题名称不能为空。');
    if (!Array.isArray(p.variants) || !p.variants.length) throw new Error('至少需要一个方案。');
    if (p.variants.length > 300 || list(p.runs).length > 1500 || list(p.snapshots).length > 3000) {
      throw new Error('导入内容超出首版限制。请按课题分批导入。');
    }
    const variants = p.variants.map((v, n) => ({
      id: id(v.id, `v-${n + 1}`), name: text(v.name, 200) || `未命名方案 ${n + 1}`,
      code: text(v.code, 40) || `V${String(n + 1).padStart(3, '0')}`,
      parentId: text(v.parentId, 160) || null,
      question: text(v.question), hypothesis: text(v.hypothesis), summary: text(v.summary),
      category: text(v.category, 80) || '待分类', tag: text(v.tag, 80),
      createdAt: text(v.createdAt, 100),
      flow: list(v.flow).map(f => ({ label: text(f.label, 160), changed: f.changed === true })),
      changes: list(v.changes).map(c => ({
        area: text(c.area, 100), before: text(c.before), after: text(c.after),
        reason: text(c.reason), evidence: text(c.evidence), kind: ['record', 'confirmed', 'explanation'].includes(c.kind) ? c.kind : 'record',
      })),
      config: v.config && typeof v.config === 'object' && !Array.isArray(v.config) ? structuredClone(v.config) : {},
      protocol: Object.fromEntries(['dataset', 'split', 'preprocessing', 'evaluation', 'selection', 'metricDefinition']
        .map(k => [k, text(v.protocol?.[k], 500)])),
      evidence: list(v.evidence).map(e => ({
        name: text(e.name, 200), path: text(e.path, 2000), kind: text(e.kind, 60),
        content: text(e.content, 100000), fingerprint: text(e.fingerprint, 200),
      })),
      codeDiff: list(v.codeDiff).map(d => ({
        file: text(d.file, 2000), lines: list(d.lines).map(l => ({
          type: ['add', 'remove', 'context'].includes(l.type) ? l.type : 'context', text: text(l.text, 4000),
        })),
      })),
    }));
    if (!unique(variants.map(v => v.id))) throw new Error('方案 ID 重复。');
    const vIds = new Set(variants.map(v => v.id));
    for (const v of variants) {
      if (v.parentId && !vIds.has(v.parentId)) throw new Error(`方案 ${v.name} 的父方案不存在。缺少依据时请使用 null。`);
      const seen = new Set([v.id]);
      let parent = v.parentId;
      while (parent) {
        if (seen.has(parent)) throw new Error('方案关系包含循环。');
        seen.add(parent);
        parent = variants.find(x => x.id === parent)?.parentId;
      }
    }
    const runs = list(p.runs).map((r, n) => ({
      id: id(r.id, `run-${n + 1}`), variantId: text(r.variantId, 160),
      name: text(r.name, 300) || `运行 ${n + 1}`, state: states.has(r.state) ? r.state : 'unknown',
      path: text(r.path, 2000), server: text(r.server, 300), command: text(r.command),
      startedAt: text(r.startedAt, 100), endedAt: text(r.endedAt, 100), checkedAt: text(r.checkedAt, 100),
      parentRunId: text(r.parentRunId, 160) || null, seed: r.seed == null ? null : text(String(r.seed), 100),
      gpu: text(r.gpu, 100), environment: text(r.environment), exitCode: Number.isInteger(r.exitCode) ? r.exitCode : null,
      reason: text(r.reason), recordPath: text(r.recordPath, 2000),
      ...(r.recordOrigin === 'discovery' ? {recordOrigin:'discovery'} : {}),
      codeVersion: text(r.codeVersion, 500),
      events: list(r.events).map(e => ({ time: text(e.time, 100), message: text(e.message) })),
      foldSources: list(r.foldSources).map(f => ({
        fold: text(String(f.fold), 100), runId: text(f.runId, 160), path: text(f.path, 2000), reused: f.reused === true,
      })),
    }));
    if (!unique(runs.map(r => r.id))) throw new Error('运行 ID 重复。');
    const rIds = new Set(runs.map(r => r.id));
    for (const r of runs) {
      if (!vIds.has(r.variantId)) throw new Error(`运行 ${r.name} 未关联有效方案。`);
      if (r.parentRunId && !rIds.has(r.parentRunId)) throw new Error(`运行 ${r.name} 的续跑来源不存在。`);
      for (const f of r.foldSources) if (f.runId && !rIds.has(f.runId)) throw new Error(`运行 ${r.name} 的折来源不存在。`);
    }
    const snapshots = list(p.snapshots).map((s, n) => {
      if (list(s.images).length > 8) throw new Error('每份结果快照最多导入 8 张结果图。');
      const folds = list(s.folds).map(f => {
        const metrics = {};
        const aggregations = {};
        for (const k of METRICS) {
          if (f.metrics?.[k] != null) {
            const val = f.metrics[k];
            const unbounded = ['brier', 'log_loss'].includes(k);
            if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || !unbounded && val > 1) {
              throw new Error(`指标 ${k} 必须为${unbounded ? '非负有限' : '0—1 之间'}的数值，缺失请使用 null。`);
            }
            metrics[k] = val;
            if (f.aggregations?.[k]) aggregations[k] = text(f.aggregations[k], 500);
          }
        }
        if (f.id == null || !String(f.id).trim()) throw new Error('每一折需要明确的 id。');
        return { id: text(String(f.id), 100), metrics, aggregations, sourceRunId: text(f.sourceRunId, 160), sourcePath: text(f.sourcePath, 2000) };
      });
      if (!unique(folds.map(f => f.id))) throw new Error('同一结果快照出现重复折，不能重复计入汇总。');
      const measurements=s.measurements==null?null:normalizeSnapshotMeasurements(s.measurements);
      const expectedFolds=s.expectedFolds ?? (measurements?.length && !folds.length?0:undefined);
      const aggregateOnly=expectedFolds===0 && !folds.length && measurements?.length;
      if (!aggregateOnly && (!Number.isInteger(expectedFolds) || expectedFolds<1 || expectedFolds>1000 || folds.length>expectedFolds))
        throw new Error('折数应为正整数且覆盖已有折。只有总体指标时可省略折数。');
      return {
        id: id(s.id, `snapshot-${n + 1}`), variantId: text(s.variantId, 160), runId: text(s.runId, 160),
        label: text(s.label, 200), createdAt: text(s.createdAt, 100),
        expectedFolds, folds,
        ...(measurements?{measurements}:{}),
        summaryMetrics: Object.fromEntries(Object.entries(s.summaryMetrics && typeof s.summaryMetrics === 'object' ? s.summaryMetrics : {}).flatMap(([key, item]) => {
          if (!METRICS.includes(key) || !item || typeof item.value !== 'number' || !Number.isFinite(item.value)
            || item.value < 0 || !['brier', 'log_loss'].includes(key) && item.value > 1) return [];
          return [[key, { value: item.value, aggregation: text(item.aggregation, 500) }]];
        })),
        aggregation: text(s.aggregation, 200) || '未知',
        verification: ['unverified', 'recorded', 'inconsistent'].includes(s.verification) ? s.verification : 'unverified',
        verificationNote: text(s.verificationNote), sourcePath: text(s.sourcePath, 2000),
        images: list(s.images).slice(0, 8).map(image => {
          const dataUrl = text(image.dataUrl, 4500000);
          if (image.dataUrl && (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(dataUrl)
            || image.dataUrl.length > 4500000)) throw new Error('结果图仅支持 3 MB 左右的 PNG、JPEG 或 WebP 本地图片。');
          return {
            title: text(image.title, 300) || '结果图', caption: text(image.caption, 2000),
            sourcePath: text(image.sourcePath, 2000), fileName: text(image.fileName, 300), dataUrl,
          };
        }),
      };
    });
    if (!unique(snapshots.map(s => s.id))) throw new Error('结果快照 ID 重复。');
    for (const s of snapshots) {
      if (!vIds.has(s.variantId)) throw new Error('结果快照未关联有效方案。');
      if (s.runId && (!rIds.has(s.runId) || runs.find(r => r.id === s.runId)?.variantId !== s.variantId)) {
        throw new Error('结果快照的运行与方案不对应。');
      }
      for (const f of s.folds) {
        if (f.sourceRunId && !rIds.has(f.sourceRunId)) throw new Error('结果折的来源运行不存在。');
        if (f.sourceRunId && runs.find(r => r.id === f.sourceRunId)?.variantId !== s.variantId) {
          throw new Error('同一结果快照不能混入其他算法方案的运行结果。');
        }
      }
    }
    return {
      id: id(p.id, `project-${digest({ name: p.name }).slice(0, 12)}`),
      name: text(p.name, 300), subtitle: text(p.subtitle, 500), description: text(p.description),
      demo: p.demo === true, area: text(p.area, 200) || '科研实验',
      baselineId: vIds.has(p.baselineId) ? p.baselineId : variants[0].id,
      variants, runs, snapshots,
    };
  }

  const canonical = value => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
  const contentKey = value => digest(canonical(value));
  const withoutSummaryMetrics = value => {
    const { summaryMetrics, ...rest } = value;
    return rest;
  };
  const snapshotResultIdentity = value => ({
    variantId: value.variantId, runId: value.runId, expectedFolds: value.expectedFolds,
    folds: value.folds.map(f => ({ id: f.id, sourceRunId: f.sourceRunId, sourcePath: f.sourcePath })),
  });
  const existingFoldMetricsCompatible = (current, incoming) => current.folds.every(fold => {
    const candidate = incoming.folds.find(f => f.id === fold.id);
    return candidate && Object.entries(fold.metrics || {}).every(([key, value]) => candidate.metrics?.[key] === value)
      && Object.entries(fold.aggregations || {}).every(([key, value]) => candidate.aggregations?.[key] === value);
  });
  const summaryMetricsCompatible = (current = {}, incoming = {}) => Object.entries(current)
    .every(([key, value]) => !incoming[key] || contentKey(value) === contentKey(incoming[key]));
  const variantDefinition = v => contentKey({
    config: v.config, protocol: v.protocol, flow: v.flow, codeDiff: v.codeDiff,
    codeEvidence: v.evidence.filter(e => ['code', 'source'].includes(e.kind) || /code.*hash|source.*hash|manifest/i.test(e.name))
      .map(e => ({ name: e.name, fingerprint: e.fingerprint, content: e.content })),
  });
  const withoutIdentity = value => {
    const { id, originId, originLabel, ...rest } = value;
    return originLabel === undefined ? rest : { ...rest, label: originLabel };
  };
  const originalProject = p => {
    const { importHistory, aliases, renamed, originalId, reproductions, ...source } = structuredClone(p);
    return source;
  };
  const projectById = (state, projectId) => state.projects.find(p => p.id === projectId)
    || state.projects.find(p => list(p.aliases).includes(projectId));

  // Keep imported revisions inside their project. Results referenced by notes never change.
  function combineProject(target, incoming, importedAt = stamp()) {
    const variantIds = new Map(), runIds = new Map(), snapshotIds = new Map();
    const variants = structuredClone(incoming.variants), runs = structuredClone(incoming.runs);
    const reserve = (items, base, key) => {
      let candidate = `${base.slice(0, 135)}__${key.slice(0, 12)}`, count = 2;
      while (items.some(item => item.id === candidate)) candidate = `${base.slice(0, 130)}__${key.slice(0, 12)}_${count++}`;
      return candidate;
    };
    for (const v of variants) {
      const family = target.variants.filter(x => x.id === v.id || x.originId === v.id);
      const same = family.find(x => variantDefinition(x) === variantDefinition(v));
      if (same) variantIds.set(v.id, same.id);
      else if (family.length) {
        const originId = v.id;
        v.id = reserve(target.variants, originId, variantDefinition(v));
        v.originId = originId;
        v.code = `${v.code}·${family.length + 1}`;
        variantIds.set(originId, v.id);
      } else variantIds.set(v.id, v.id);
    }
    for (const v of variants) {
      const mapped = { ...v, id: variantIds.get(v.originId || v.id), parentId: variantIds.get(v.parentId) || null };
      const index = target.variants.findIndex(x => x.id === mapped.id);
      if (index < 0) target.variants.push(mapped);
      else {
        // Metadata corrections don't turn an algorithm into a second experiment.
        const old = target.variants[index];
        target.variants[index] = { ...mapped, originId: old.originId, code: old.code,
          ...(old.metadataOverrides ? { ...old.metadataOverrides, parentId: old.metadataOverrides.parentId } : {}) };
      }
    }
    for (const r of runs) {
      r.variantId = variantIds.get(r.variantId);
      const family = target.runs.filter(x => x.id === r.id || x.originId === r.id);
      const same = family.find(x => x.variantId === r.variantId && !(x.path && r.path && x.path !== r.path));
      if (same) runIds.set(r.id, same.id);
      else if (family.length) {
        const originId = r.id;
        r.id = reserve(target.runs, originId, contentKey(r));
        r.originId = originId;
        runIds.set(originId, r.id);
      } else runIds.set(r.id, r.id);
    }
    for (const r of runs) {
      const mapped = { ...r, id: runIds.get(r.originId || r.id),
        parentRunId: runIds.get(r.parentRunId) || null,
        foldSources: r.foldSources.map(f => ({ ...f, runId: runIds.get(f.runId) || '' })) };
      const index = target.runs.findIndex(x => x.id === mapped.id);
      if (index < 0) target.runs.push(mapped);
      else target.runs[index] = { ...mapped, originId: target.runs[index].originId };
    }
    for (const source of incoming.snapshots) {
      const s = { ...structuredClone(source), variantId: variantIds.get(source.variantId),
        runId: runIds.get(source.runId) || '',
        folds: source.folds.map(f => ({ ...structuredClone(f), sourceRunId: runIds.get(f.sourceRunId) || '' })) };
      const family = target.snapshots.filter(x => x.id === s.id || x.originId === s.id);
      const same = family.find(x => contentKey(withoutIdentity(x)) === contentKey(withoutIdentity(s)));
      if (same) snapshotIds.set(source.id, same.id);
      else {
        const enrichable = family.find(x => contentKey(snapshotResultIdentity(x))
          === contentKey(snapshotResultIdentity(s))
          && contentKey(x.measurements || [])===contentKey(s.measurements || [])
          && existingFoldMetricsCompatible(x, s)
          && summaryMetricsCompatible(x.summaryMetrics, s.summaryMetrics));
        if (enrichable) {
          enrichable.summaryMetrics = { ...enrichable.summaryMetrics, ...s.summaryMetrics };
          snapshotIds.set(source.id, enrichable.id);
          continue;
        }
        if (family.length) {
          s.id = reserve(target.snapshots, source.id, contentKey(s)); s.originId = source.id;
          s.originLabel = source.label;
          s.label = `${source.label || '结果'} · 修订${family.length}`;
        }
        target.snapshots.push(s);
        snapshotIds.set(source.id, s.id);
      }
    }
    target.aliases = [...new Set([...list(target.aliases), incoming.id])];
    target.importHistory ||= [];
    const source = originalProject(incoming), fingerprint = contentKey(source);
    if (!target.importHistory.some(h => h.fingerprint === fingerprint)) {
      target.importHistory.push({ id: randomUUID(), importedAt, fingerprint, sourceProjectId: incoming.id, project: source });
    }
    // Local names and the chosen baseline belong to the project, not to an import file.
    target.subtitle = incoming.subtitle;
    target.description = incoming.description;
    target.area = incoming.area;
    validateBundle({ schemaVersion: 1, project: target });
    return { variantIds, runIds, snapshotIds };
  }

  function migrateProjects(state) {
    if (state.projectLayoutVersion === 2) return state;
    const next = structuredClone(state);
    next.projects = [];
    for (const old of state.projects) {
      const canonicalId = old.originalId || old.id;
      let target = next.projects.find(p => p.id === canonicalId);
      if (!target) {
        target = { ...structuredClone(old), id: canonicalId, aliases: [], importHistory: [], variants: [], runs: [], snapshots: [],
          ...(old.reproductions ? { reproductions: [] } : {}) };
        delete target.originalId;
        if (old.originalId) target.name = target.name.replace(/ · 新快照$/, '');
        next.projects.push(target);
      }
      const maps = combineProject(target, old, state.imports.find(i => i.projectId === old.id)?.importedAt || '');
      for (const oldPaper of old.reproductions || []) {
        const papers = target.reproductions ||= [];
        const paper = structuredClone(oldPaper);
        for (const entry of paper.targets || []) entry.variantId = maps.variantIds.get(entry.variantId) || entry.variantId;
        if (papers.some(existing => contentKey(existing) === contentKey(paper))) continue;
        if (papers.some(existing => existing.id === paper.id)) paper.id = randomUUID();
        if (papers.some(existing => existing.key === paper.key)) paper.key += '-' + paper.id;
        papers.push(paper);
      }
      for (const deleted of next.deletedReproductions || []) {
        if (deleted.projectId === old.id) deleted.projectId = target.id;
      }
      target.aliases = [...new Set([...target.aliases, old.id])];
      for (const note of next.notes.filter(n => n.projectId === old.id)) {
        note.projectId = target.id;
        note.variantId = maps.variantIds.get(note.variantId) || note.variantId;
        note.snapshotIds = note.snapshotIds.map(id => maps.snapshotIds.get(id) || id);
      }
      for (const collection of [next.imports, next.events]) for (const item of collection.filter(i => i.projectId === old.id)) {
        if (old.id !== target.id) item.originalProjectId = old.id;
        item.projectId = target.id;
      }
      if (state.activeProjectId === old.id) {
        next.activeProjectId = target.id;
        target.baselineId = maps.variantIds.get(old.baselineId) || target.baselineId;
      }
    }
    next.projectLayoutVersion = 2;
    next.revision++;
    next.events.push({ id: randomUUID(), type: 'project-migration', at: stamp(), message: '同一项目的导入记录已归并；原始版本保存在项目历史中。' });
    return next;
  }

  function renameProject(state, projectId, name) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) throw new Error('项目名称需要 1—100 个字符。');
    const next = structuredClone(state);
    const project = projectById(next, projectId);
    if (!project) throw new Error('项目不存在。');
    const before = project.name;
    project.name = name.trim();
    project.renamed = true;
    next.revision++;
    next.events.push({ id: randomUUID(), type: 'project-rename', projectId: project.id, at: stamp(), before, after: project.name });
    return next;
  }

  function deleteProject(state, projectId) {
    const next = structuredClone(state), project = projectById(next, projectId);
    if (!project) throw new Error('项目不存在。');
    const at = stamp();
    next.deletedProjects ||= [];
    next.deletedProjects.push({ id: randomUUID(), project, deletedAt: at,
      notes: next.notes.filter(n => n.projectId === project.id),
      imports: next.imports.filter(i => i.projectId === project.id) });
    next.projects = next.projects.filter(p => p.id !== project.id);
    next.notes = next.notes.filter(n => n.projectId !== project.id);
    next.imports = next.imports.filter(i => i.projectId !== project.id);
    if (next.activeProjectId === project.id) next.activeProjectId = next.projects[0]?.id || null;
    next.events.push({ id: randomUUID(), type: 'project-delete', projectId: project.id, at });
    next.revision++;
    return next;
  }

  function restoreProject(state, deletedId) {
    const next = structuredClone(state), entry = next.deletedProjects?.find(e => e.id === deletedId);
    if (!entry) throw new Error('已删除项目不存在。');
    const ids = p => [p.id, ...(p.aliases || [])];
    if (next.projects.some(p => ids(p).some(id => ids(entry.project).includes(id)))) throw new Error('已有同来源项目，请先处理后再恢复。');
    next.projects.push(entry.project);
    next.notes.push(...entry.notes);
    next.imports.push(...entry.imports);
    next.deletedProjects = next.deletedProjects.filter(e => e.id !== deletedId);
    next.activeProjectId ||= entry.project.id;
    next.events.push({ id: randomUUID(), type: 'project-restore', projectId: entry.project.id, at: stamp() });
    next.revision++;
    return next;
  }

  function editVariant(state, projectId, variantId, input) {
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 200) throw new Error('方案名称需要 1—200 个字符。');
    if (typeof input.summary !== 'string' || input.summary.length > 12000) throw new Error('摘要不能超过 12000 个字符。');
    const next = structuredClone(state), project = projectById(next, projectId);
    if (!project) throw new Error('课题不存在。');
    const variant = project.variants.find(v => v.id === variantId);
    if (!variant) throw new Error('方案不存在。');
    const before = { name: variant.name, summary: variant.summary, parentId: variant.parentId };
    const parentId = input.parentId || null;
    if (parentId && !project.variants.some(v => v.id === parentId)) throw new Error('父方案不存在。');
    variant.name = input.name.trim(); variant.summary = input.summary; variant.parentId = parentId;
    variant.metadataOverrides = { name: variant.name, summary: variant.summary, parentId };
    validateBundle({ schemaVersion: 1, project });
    next.revision++;
    next.events.push({ id: randomUUID(), type: 'variant-edit', projectId: project.id, variantId, at: stamp(), before, after: { name: variant.name, summary: variant.summary, parentId } });
    return next;
  }

  function mergeImport(state, raw, targetProjectId = '', createNewProject = false) {
    let project = validateBundle(raw);
    if (createNewProject) project = {...project,id:`project-${digest([project.id,randomUUID()]).slice(0,24)}`};
    const fingerprint = digest(project);
    const next = structuredClone(state);
    let target = projectById(next, targetProjectId || project.id);
    if (targetProjectId && !target) throw new Error('目标项目不存在。');
    if (target && target.demo !== project.demo) throw new Error('请选择相同类型的项目。');
    const previous = state.imports.find(i => i.fingerprint === fingerprint && (!target || i.projectId === target.id));
    if (previous) {
      if (target) {
        const before = target.snapshots.reduce((sum, s) => sum + Object.keys(s.summaryMetrics || {}).length, 0);
        const candidate = structuredClone(target);
        const maps = combineProject(candidate, project);
        const after = candidate.snapshots.reduce((sum, s) => sum + Object.keys(s.summaryMetrics || {}).length, 0);
        if (after > before) {
          next.projects[next.projects.findIndex(p => p.id === target.id)] = candidate;
          next.revision++;
          next.events.push({ id: randomUUID(), type: 'import-enrichment', projectId: target.id, at: stamp(), message: '相同结果快照补齐缺失的总体指标；已有折数据与结果未改写。' });
          next.activeProjectId = target.id;
          return { state: next, duplicate: true, enriched: true, projectId: target.id, maps };
        }
      }
      next.activeProjectId = previous.projectId;
      return { state: next, duplicate: true, enriched: false, projectId: previous.projectId };
    }
    if (!target) {
      target = { ...structuredClone(project), aliases: [], importHistory: [], variants: [], runs: [], snapshots: [] };
      next.projects.push(target);
    } else if (!target.importHistory?.length) {
      target.importHistory = [{ id: randomUUID(), importedAt: '', fingerprint: contentKey(originalProject(target)),
        sourceProjectId: target.id, project: originalProject(target) }];
    }
    combineProject(target, project);
    next.activeProjectId = target.id;
    next.imports.push({ id: randomUUID(), fingerprint, projectId: target.id, importedAt: stamp() });
    next.events.push({ id: randomUUID(), type: 'import', projectId: target.id, at: stamp(), message: '实验已导入项目。' });
    next.revision++;
    return { state: next, duplicate: false, projectId: target.id };
  }
  return { saveMetricProfile, validateBundle, migrateProjects, renameProject, deleteProject, restoreProject, editVariant, mergeImport };
}
