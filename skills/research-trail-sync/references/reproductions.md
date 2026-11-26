# 同步论文复现

当研究者要求把已有论文、复现文档或实验记录同步到研迹的「论文复现」看板时，按以下 4 步执行：

## 1. 先盘点研迹已有项目、根目录与方案
- 读取 `GET http://127.0.0.1:4317/api/state`（若本地请求被沙箱阻止，只读 `<RESEARCH_TRAIL_DIR>/work/data/state.json`，绝不直接修改该文件）。
- 核对目标项目的稳定 `projectId`，盘点该项目下已有的 `variants`（含 `id`、`code`、`name`、`config`、`protocol`）、`runs`、`snapshots` 和已有 `reproductions`（复用已有论文/目标/核对项的稳定 `key`）。
- 对照该项目在服务器上的统一根目录（如 `/srv/codex-work/<项目标识>/expNNN__...`），检查是否有**已跑完核验但尚未导入研迹 `variants` 的新 `expNNN`**（例如补跑或外部验证）。若有，先确认根目录已登记到 `discovery/sources`（见 [candidates.md](candidates.md)），同步完复现看板后明确提醒研究者可在研迹点一次「导入实验 → 自动识别」补全方案库。

## 2. 简洁、参数化地提取目标与核对项（严禁写小作文和塞路径）
- **严禁写入服务器路径、文件名或 SHA256**：`target.note`、`target.measuredSource`、`check.paperValue`、`check.ownValue`、`check.note` 中**禁止**出现 `/workspace/...`、`/root/...`、`metrics.json` 或 SHA256 哈希串（原始路径与证据已保存在研迹的 `variant / snapshot` 中，绝不重复抄录）。
- **目标实验 `targets` 命名与分组规范**：
  - 统一以表号开头，格式为 `Table 1 · 数据集/子实验 · 指标` 或 `Table S14 · 数据集/子实验 · 指标`（前端会自动按 `Table 1`、`Table S14` 分组折叠，正文表排前、补充表排后）。
  - 比例指标按 0–1 存盘（如 `0.72`），Brier 等标量用原值。
  - `target.note` **不超过 20 字**，只写必要口径简注（如 `作者权重复测`、`10%训练数据`）；无特别说明直接留空 `""`，**禁止复述实测分数和证据路径**。
- **原文与实现核对项 `checks` 精炼规范**：
  - 每篇论文精选 **8–15 条真正影响复现结果的核心配置与差异**（数据划分、随机种子、学习率/优化器、批大小/轮数、预处理、模型/权重、评估口径、硬件/核心依赖），**不要**把“核验时间边界”“历史失败重试说明”“免责声明”凑成几十条。
  - 分入 `数据与划分`、`训练与随机性`、`模型与代码`、`评估与环境` 四组。
  - `paperValue` 和 `ownValue` **只写 ≤ 20 字的参数短值**（例如 `单卡 A100 40GB` → `单卡 RTX 4090`、`torch 2.9.0` → `torch 2.6.0`、`seed=666`、`eta_min=1e-4`、`每轮验证+取latest`），严禁写长句。
  - 原文未写明时，`paperValue` 留空 `""` 并设 `status: "unknown"`。
  - `check.note` **不超过 25 字**，只写一句有用的排查提示；**严禁重复写“论文与补充材料未写明”**（状态列与原文列已标明）。

## 3. 自动匹配实测来源（优先绑定方案，其次填已核验实测值，严禁猜测）
对每条目标实验严格按以下 3 类处理：
1. **研迹已有明确对应的独立方案**：填入该方案的真实 `variantId`（由看板自动从快照读实测值并实时联动）。已有目标若研究者此前已手动绑定 `variantId`，同步默认保留原绑定；仅在明确要求更换时附加 `allowRebind: true`。
2. **跨方案汇总指标（如多数据集宏平均 `Table 1`），或已有明确核验结果但暂未单独建方案的复测/外部验证**：`variantId` 留空，直接填入精确的 `measuredValue`（与 `paperValue` 同口径，比例用 `0–1`）和简短的 `measuredSource`（≤ 20 字，如 `exp009 六数据集宏平均`、`作者权重复测`、`未导入复测`）。**严禁填入估算值或未完成实验的猜测数字**。
3. **尚未复现的实验**：`variantId` 留空且不填 `measuredValue`（看板正确显示为「未开始」）。

对核对项尽量填写对应方案里实际存在的 `configKey`（如 `lr`、`fold_seeds`、`protocol.split`），让界面自动联动展示实测配置。

## 4. 通过持久脚本同步并回读核验
载荷示例（保存为临时 JSON 后调用共享脚本）：

```json
{
  "projectId": "project-example",
  "key": "paper-doi-or-stable-slug",
  "title": "论文简称",
  "year": 2025,
  "sourceLabel": "作者实现",
  "targets": [
    {"key": "table-1-macro-10-dsc", "name": "Table 1 · 六数据集 10% 宏平均 · DSC", "metric": "dice", "paperValue": 0.8110, "unit": "percent", "measuredValue": 0.8107, "measuredSource": "exp009 宏平均", "note": "6数据集平均"},
    {"key": "table-s14-busi-dsc", "name": "Table S14 · BUSI 10% · DSC", "metric": "dice", "paperValue": 0.6866, "unit": "percent", "variantId": "existing-variant-id", "note": "作者权重复测"},
    {"key": "table-3-ext-dsc", "name": "Table 3 · 外部验证 · DSC", "metric": "dice", "paperValue": 0.702, "unit": "percent", "note": ""}
  ],
  "checks": [
    {"key": "train-seed", "group": "训练与随机性", "name": "训练随机种子", "paperValue": "", "ownValue": "seed=666", "configKey": "seed", "status": "unknown", "note": "沿用官方 reproduce.sh 默认值"},
    {"key": "train-gpu", "group": "评估与环境", "name": "训练显卡", "paperValue": "单卡 A100 40GB", "ownValue": "单卡 RTX 4090", "status": "bad", "note": "硬件不同可能带来微小浮点差异"}
  ]
}
```

使用绝对路径调用共享脚本：
- `node <RESEARCH_TRAIL_DIR>/scripts/sync-reproduction.mjs <载荷.json> --dry-run`：只读现有状态并模拟合并；
- `node <RESEARCH_TRAIL_DIR>/scripts/sync-reproduction.mjs <载荷.json> --queue-only`：仅写入持久队列；
- `node <RESEARCH_TRAIL_DIR>/scripts/sync-reproduction.mjs <载荷.json>`：写入持久队列并等待本地服务回执。

只有返回 `status: "applied"` 且无 `skipped` 时才汇报已同步。汇报时简明说明：同步了多少个 Table 与目标实验、绑定了哪几个已有方案、哪几项以已核验实测值点亮（以及如有未导入研迹的新 `expNNN` 提醒补导）、还有哪些待复现、以及核心配置差异。已删除论文会返回 `skipped: "deleted"`；研究者在页面中手动修改并锁定的核对项与手动修改过的实测值会自动保留。
