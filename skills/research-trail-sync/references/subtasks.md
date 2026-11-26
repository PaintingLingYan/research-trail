# Subtask registration and monitoring

When a bound project adds a distinct workstream, use [the naming and grouping rules](naming.md) and reuse the stable `key` on later turns. A repeat or variant usually belongs to the existing workstream.

Use the local application at http://127.0.0.1:4317. GET `/api/state` resolves the exact project ID and its existing `subtasks`; never choose a project by similar name. POST `/api/subtasks` accepts:

```json
{"projectId":"bound-project-id","key":"external-validation","title":"外部实验验证","type":"validation","description":"验证已确定方案","runIds":[],"monitors":[]}
```

Types: `experiment`, `validation`, `migration`, `analysis`, `other`. Include existing `id` when updating; omit unchanged `runIds` and `monitors` to preserve bindings. Manual completion belongs to the researcher: omit `completed`. A running monitor can remain active after the card is checked off.

For a newly authorized run, bind `monitors: [{"alias":"demo-gpu-01","path":"/srv/codex-work/project/exp001__purpose/20261111_120000__v1__r01"}]`. Use the actual SSH alias and absolute run directory established in the experiment record. Existing bindings must be included if supplying a replacement array. The app reads only declared status files and numeric log progress; arbitrary commands are unsupported. Do not run training or alter remote files while registering a monitor.

When the run writes [structured events](run-journal.md), add `journalRunId` to that binding. Register one source per run and use the durable helper for additions.

Use the shared helper by absolute path: `node <RESEARCH_TRAIL_DIR>/scripts/register-subtask.mjs <payload.json>`. Do not create another per-experiment fetch script. It writes an atomic durable event to `work/data/sync-outbox` first; the local service consumes that folder every five seconds even if the chat cannot access localhost. It merges new monitors and run IDs additively with the saved task, preserves manual completion/read marks, and deduplicates replays. Supply only the new bindings, plus the verified project/task identity, title, key and type. `--dry-run` validates the project from disk; `--queue-only` persists without starting the service. Deleted tasks are not silently recreated.

The helper returns `bindingVerified`, `remoteReadVerified`, `observed`, `expected`, and a durable `eventId`. For structured journals, `progressSynced` means the service read to the end of the latest observed source page with no known gap. Read back the persisted `journalSeq` for the exact update you are reporting. If localhost is blocked by the execution sandbox, the helper uses the service-written state, cache, and receipt from disk. If the helper exits 2, report the pending request and check `work/data/sync-outbox/<eventId>.json` for validation errors. Requests are published atomically in unique submission files; the canonical event file is the service-written receipt.

The local app checks sources every 60 seconds while its service and this computer are running. It distinguishes source connection failure, stale checks, stopped processes, progress unchanged for 15 minutes, result generation, and verified completion. Unknown process metadata must stay unknown. A stall is a prompt to inspect, not evidence of failure and not permission to restart.

## Avoid making the researcher reconstruct monitor sources

Resolve an existing project binding from an exact run-directory plus SSH-alias match in GET `/api/state` when that match is unique. This is evidence from saved records, not a name-based guess. If no unique binding exists, use the candidate workflow rather than attaching the run to an arbitrary project.

For an established project and actual training/evaluation run, use the alias and absolute run directory already verified in the conversation to register the monitor before reporting the result. Include the run in the appropriate subtask's `runIds` when it has been imported; this lets the webpage offer it under 设置监控 → 从已有记录中选择. Preserve existing bindings and read/completion marks. Only register the actual runs being reported, not every preparation, download, preflight, or failed historical attempt discovered under the task area. Each subtask supports at most 200 monitor bindings; split distinct workstreams by purpose rather than creating a new task for each retry.

Read back the saved binding. Report registration separately from a successful remote read or verified completion. A discovered RUN.md record is historical metadata, not proof of live monitoring.

If the shared helper cannot persist an outbox event (for example filesystem access is denied), keep the payload in the authorized task directory and use this fallback line:

`研迹监控：服务器=demo-gpu-01；运行目录=/srv/codex-work/课题/exp001__目的/运行编号；接入状态=待接入。`

Use the actual verified alias and run directory, never the task-area root or a guessed path. If either field is unknown, say which one remains unknown instead of asking the user to paste a fabricated source. This handoff is the fallback; a verified existing binding does not need to be recreated manually.
