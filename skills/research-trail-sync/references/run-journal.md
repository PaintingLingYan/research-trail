# 可补传运行记录 v1

用于新建且已授权的试点运行。研迹按运行 ID 读取运行目录内 `.research-trail/000000001.json`、`000000002.json` 等不可变事件。保留原有 RUN.md。既有目录可以继续用历史采集器。

## 写入和接入

1. 为每次执行生成一个 UUID。重试仍用新 UUID，并在 `start.retryOf` 记录前一次执行。
2. 由运行入口或训练代码的一处写入点调用 `scripts/record-run-event.py`（应用位置见 [local-bindings.md](local-bindings.md)）的 `append_event(run_dir, run_id, type, **data)`。CLI 可传 `--data-file` 指定 JSON。写入侧先写临时文件，再原子发布单条事件。Linux 上需要支持硬链接的文件系统。一个运行用一个写入者，按阶段、折或必要间隔写入。脚本本身不启动实验。
3. 用 [子任务登记](subtasks.md) 的通用助手登记，`monitors` 中传 `{"journalRunId":"<UUID>","alias":"<已配置的服务器>","path":"<运行绝对目录>"}`。本地试点用 `{"journalRunId":"<UUID>"}`，记录写在研迹数据目录下的 `run-journal/<UUID>/`。记录未写入或未读回时汇报等待状态。
4. 研迹每轮从已持久化的序号向后读取。收到的进度与游标一并落盘。重启后从该位置继续，缺号会停在已读序号。网页关闭或网络中断期间，运行侧仍写文件。恢复连通后补传。源端需要保留记录。不要用 `heartbeat` 代替进度，也不要推测退出码。

## 事件字段

每条事件有 `schema:1`、`runId`、从 1 连续递增的 `seq`、带时区的 `at`、`type` 与 `data`。单条上限 12,000 字节。首条必须是 start。

| 事件 | data 字段 |
| --- | --- |
| start | `experimentCode` 如 EXP012、`title`、正整数 `version` 和 `repetition`、`versionTitle`。可选 `retryOf`、`recordId`（对应研迹导入的运行）、`changes`（本版核心改动）、`heartbeatSeconds`（5 至 86400） |
| heartbeat | 空对象。填写了心跳间隔，就让运行按此频率记录。进度也算同一次心跳。超期时显示状态待确认 |
| progress | `phase`、`current`、`total`、`unit`，如「特征提取、120、183、例」 |
| metric | `name`、有限数值 `value`、原始 `unit`、`scope`，可选整数 `step`。新记录按 [项目指标规则](metric-profile.md) 同时填写 `metricKey` 与 `aggregation`，如 `auc` 和 `pooled` |
| result | `path`，相对运行目录。再次发布会产生结果修订 |
| finish | 实际观测的整数 `exitCode`，可选 `interrupted`。正常退出填 0，失败或中断记录实际退出码。进程强制结束且无证据时保持待确认 |
| verification | 成功退出后提交 `status`，值为 `verified` 或 `rejected`，并填写核验的 `resultSeq` |
 
研迹详情分别展示结果、核验状态和同步时间。卡片保留最近 120 组指标，同名、同范围和同单位只显示最新记录。完整事件留在源目录。补传不推断运行期间未记录的信息。
