// All records in this fixture are synthetic. They do not reproduce the user's actual research.
const protocol = {
  dataset: 'demo-cohort-v1 · 合成队列', split: 'demo-patient-5fold-seed42',
  preprocessing: 'demo-grid-v1', evaluation: 'demo-heldout-predictions-v1',
  selection: 'demo-validation-AUC-early-stop', metricDefinition: 'demo-binary-probability-v1',
};
const root = '/demo/codex-work/example-project';
const flow = (name, changed = true) => [
  { label: '多模态输入', changed: false }, { label: '特征编码', changed: false },
  { label: name, changed }, { label: '分类输出', changed: false },
];
const ev = code => [
  { name: '运行记录', path: `${root}/${code}/RUN.md`, kind: 'markdown', fingerprint: 'demo-only',
    content: `# ${code} · 演示运行记录\n\n此内容完全虚构，只用于产品交互演示。\n\n时区：Asia/Shanghai\n代码：synthetic-snapshot\n数据：demo-cohort-v1\n状态：以导入快照为准\n\n本工具没有连接服务器，路径不是实际服务器文件。` },
  { name: '模型代码快照', path: `${root}/${code}/code/model.py`, kind: 'code',
    content: '# 演示伪代码，不代表实际科研实现\nfeatures = encoder(inputs)\ncontext = context_module(features)\nlogits = classifier(context)' },
  { name: '实验配置', path: `${root}/${code}/config.json`, kind: 'config',
    content: '{\n  "demo": true,\n  "seed": 42,\n  "learning_rate": 0.001,\n  "dataset": "demo-cohort-v1"\n}' },
];
const baseConfig = { learning_rate: 0.001, batch_size: 8, epochs: 100, seed: 42, context: 'none', pretraining: false, residual_gate: false };
const variant = (id, code, name, parentId, summary, category, config, changes) => ({
  id, code, name, parentId, summary, category, config: { ...baseConfig, ...config }, changes,
  question: '宏观上下文与预训练能否改善分类表现？',
  hypothesis: '通过控制变化并比较相同折，观察新增模块是否带来稳定收益。该假设为演示。',
  protocol: { ...protocol }, flow: flow(category, Boolean(parentId)), evidence: ev(code),
  createdAt: '2026-11-08T08:00:00+08:00',
  codeDiff: parentId ? [{ file: 'models/context.py', lines: [
    { type: 'context', text: 'features = self.encoder(inputs)' },
    { type: 'remove', text: 'context = self.pool(features)' },
    { type: 'add', text: `context = self.${config.pretraining ? 'pretrained_context' : config.residual_gate ? 'gated_context' : 'transformer_context'}(features)` },
    { type: 'context', text: 'return self.head(context)' },
  ] }] : [],
});
const change = (area, before, after, reason, evidence = 'config.json · 运行代码快照（演示）') => ({ area, before, after, reason, evidence, kind: 'record' });
const variants = [
  variant('base', 'V001', '多模态基线', null, '建立可追溯的基准方案', '基线模型', {}, []),
  variant('context', 'V002', '宏观 Transformer', 'base', '以宏观上下文替换特征聚合', '宏观上下文', { context: 'transformer' }, [
    change('特征聚合', '全局池化', '宏观 Transformer', '验证上下文信息的作用'),
  ]),
  variant('gate', 'V003', '残差门控', 'context', '增加可学习残差门，保留原始特征', '残差门控', { context: 'transformer', residual_gate: true }, [
    change('融合方式', '直接融合', '可学习残差门', '平衡上下文与原始特征'),
  ]),
  variant('pretrain', 'V004', '热图预训练', 'context', '先学习热图，再进行分类训练', '热图预训练', { context: 'transformer', pretraining: true }, [
    change('训练流程', '直接分类训练', '热图预训练 → 分类微调', '验证预训练初始化是否有帮助'),
    change('权重初始化', '随机初始化', '加载热图预训练权重', '减少分类阶段的学习负担'),
  ]),
  variant('gate-pretrain', 'V005', '门控 + 预训练', 'gate', '组合残差门与热图预训练', '组合方案', { context: 'transformer', pretraining: true, residual_gate: true }, [
    change('训练流程', '直接分类训练', '热图预训练 → 分类微调', '观察预训练在门控方案下的结果'),
  ]),
  variant('low-lr', 'V006', '低学习率微调', 'pretrain', '仅调整分类微调的学习率', '训练策略', { context: 'transformer', pretraining: true, learning_rate: 0.0002 }, [
    change('学习率', '0.001', '0.0002', '探索更平稳的微调过程'),
  ]),
];
variants[0].tag = '当前基准';
variants[5].protocol.preprocessing = '';

const run = (id, variantId, name, state, extra = {}) => ({
  id, variantId, name, state, path: `${root}/${variantId}/${name}`, recordPath: `${root}/${variantId}/${name}/RUN.md`,
  server: 'demo-server · 未连接', command: 'python -B train.py --config config.json  # 演示',
  startedAt: '2026-11-08T09:00:00+08:00', endedAt: state === 'running' ? '' : '2026-11-08T18:00:00+08:00',
  checkedAt: '2026-11-08T20:30:00+08:00', gpu: 'GPU 0（演示）', seed: '42',
  environment: 'Python 3.x · PyTorch（演示记录）', codeVersion: 'synthetic-snapshot',
  exitCode: state === 'ended' ? 0 : state === 'failed' ? 1 : null, events: [], foldSources: [], ...extra,
});
const runs = [
  run('r-base', 'base', '20261108_090000__v1__r01', 'ended'),
  run('r-context', 'context', '20261108_090000__v2__r01', 'ended'),
  run('r-gate', 'gate', '20261108_090000__v3__r01', 'ended'),
  run('r-pre-first', 'pretrain', '20261108_090000__v4__r01', 'interrupted', {
    reason: '演示：完成两折后等待显存，随后迁移到另一 GPU。',
    events: [{ time: '2026-11-08T11:30:00+08:00', message: '第 1、2 折已保存；后续停止等待，保留已有产物。' }],
  }),
  run('r-pre-fail', 'pretrain', '20261108_120000__v4__r02', 'failed', {
    parentRunId: 'r-pre-first', reason: '演示：续跑准备脚本出错，未启动训练。此记录不说明算法无效。',
  }),
  run('r-pre-resume', 'pretrain', '20261108_123000__v4__r03', 'ended', {
    parentRunId: 'r-pre-first', gpu: 'GPU 2（演示）',
    reason: '演示：复用前两折，仅训练剩余折；代码与参数记录不变。',
    foldSources: [1, 2, 3, 4, 5].map(f => ({
      fold: String(f), runId: f <= 2 ? 'r-pre-first' : 'r-pre-resume',
      path: `${root}/pretrain/${f <= 2 ? 'r01' : 'r03'}/results/fold${f}`, reused: f <= 2,
    })),
  }),
  run('r-gp', 'gate-pretrain', '20261108_100000__v5__r01', 'ended'),
  run('r-low', 'low-lr', '20261108_190000__v6__r01', 'running', {
    events: [{ time: '2026-11-08T20:30:00+08:00', message: '演示快照：已有 2/5 折。并非当前实时训练状态。' }],
  }),
];
function folds(aucs, sourceRunId) {
  return aucs.map((auc, i) => ({
    id: String(i + 1), sourceRunId: sourceRunId === 'r-pre-resume' && i < 2 ? 'r-pre-first' : sourceRunId,
    sourcePath: `${root}/${sourceRunId === 'r-pre-resume' && i < 2 ? 'r-pre-first' : sourceRunId}/results/fold${i + 1}/summary.json`,
    metrics: { auc, acc: Math.min(.98, auc + .025), f1: Math.min(.97, auc + .018), recall: Math.min(.98, auc + .095), specificity: Math.max(.1, auc - .045), precision: Math.min(.99, auc + .008) },
  }));
}
const snapshot = (id, variantId, runId, aucs, label = '完整五折', time = '2026-11-08T18:00:00+08:00') => ({
  id, variantId, runId, label, createdAt: time, expectedFolds: 5, folds: folds(aucs, runId),
  aggregation: '逐折等权均值；标准差 ddof=0',
  verification: 'unverified', verificationNote: '演示数据，未执行科研核验。',
  sourcePath: `${root}/${runId}/results/fivefold_summary.json`,
});
const snapshots = [
  snapshot('s-base', 'base', 'r-base', [.763, .766, .608, .701, .768]),
  snapshot('s-context', 'context', 'r-context', [.760, .778, .605, .602, .694]),
  snapshot('s-gate', 'gate', 'r-gate', [.740, .731, .594, .611, .657]),
  snapshot('s-pre-partial', 'pretrain', 'r-pre-resume', [.798, .681, .687, .673], '阶段快照 · 前四折', '2026-11-08T16:00:00+08:00'),
  snapshot('s-pre-full', 'pretrain', 'r-pre-resume', [.798, .681, .687, .673, .562]),
  snapshot('s-gp', 'gate-pretrain', 'r-gp', [.740, .766, .599, .614, .667]),
  snapshot('s-low', 'low-lr', 'r-low', [.801, .750], '阶段快照 · 前两折', '2026-11-08T20:30:00+08:00'),
];
for (const s of snapshots) for (const f of s.folds) f.aggregations = {};

export function demoBundle() {
  return structuredClone({
    schemaVersion: 1,
    project: { id: 'demo-medical', name: '多模态医学影像分类', subtitle: '宏观上下文与预训练探索',
      area: '医学影像 · 多模态学习', description: '一段虚构的科研实验路线，展示方案演化、逐折对比与运行追溯。', demo: true,
      baselineId: 'base', variants, runs, snapshots },
  });
}

export function templateBundle() {
  return {
    schemaVersion: 1,
    project: {
      id: 'my-first-project', name: '请填写课题名称', subtitle: '请填写研究方向', demo: false,
      baselineId: 'v001',
      variants: [{
        id: 'v001', code: 'V001', name: '基线方案', parentId: null,
        question: '请填写要验证的问题', hypothesis: '', summary: '', category: '基线',
        flow: [{ label: '输入' }, { label: '处理流程' }, { label: '输出' }],
        changes: [], config: {}, protocol: { dataset: '', split: '', preprocessing: '', evaluation: '', selection: '', metricDefinition: '' },
        evidence: [], codeDiff: [],
      }],
      runs: [], snapshots: [],
    },
  };
}
