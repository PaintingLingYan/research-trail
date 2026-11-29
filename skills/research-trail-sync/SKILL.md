---
name: research-trail-sync
description: Discover new experiment projects for Research Trail, organize research workstreams as subtasks, bind read-only run monitors, and synchronize records. Use during requested paper reproduction, experiment work, external validation, data migration, result collection, or task registration, including projects not yet bound to Research Trail. Discussing an idea does not authorize running it.
metadata:
  short-description: Register and sync research experiments
---

# Research Trail Sync

Connect an AI-assisted experiment to the researcher's existing Research Trail project while preserving the distinction between an idea, code change, run, collected result, and verified result.

Read [recording.md](references/recording.md) before changing code for a registered experiment, starting/monitoring a run, or importing results. Use the project's configured sync adapter where available; do not infer server paths, result formats, or project identity from names alone.

When organizing distinct workstreams in a project conversation, read [subtasks.md](references/subtasks.md). Register or update a subtask with a stable key, bind authorized run directories, and verify the saved task. Keep researcher completion marks intact.

Read [naming.md](references/naming.md) before creating a subtask, experiment, or version. For a new, authorized run that uses the structured recorder, follow [run-journal.md](references/run-journal.md) and register its stable run ID. Keep the legacy read-only binding for established runs without a recorder.

Before planning a project's first measured experiment, read [metric-profile.md](references/metric-profile.md). Propose suitable metrics and ask the researcher to confirm the project's definitions and display units. Read back and reuse the confirmed rules in later runs.

Once a project is bound and an actual training or evaluation run has an established SSH alias and absolute run directory, register its read-only monitor using the durable helper described in [subtasks.md](references/subtasks.md). Do not ask the researcher to look them up again. The helper writes an outbox before contacting localhost; a sandboxed `fetch failed` can mean EACCES even while the app is running. Do not conclude the service is stopped from a failed fetch alone. Read the queue receipt and saved binding before reporting status.

For new experiment work without an existing project binding, read [candidates.md](references/candidates.md). Publish the established task area or an evidence-backed candidate bundle so the researcher can add it through 导入实验 → 自动识别. Do this before claiming synchronization, and do not silently attach a new project to an unrelated project.

For authorized paper reproduction, read [reproductions.md](references/reproductions.md) to sync reported targets and evidence-backed checks into the existing project. Reuse stable keys and preserve the researcher's bindings and judgment.

When syncing records or generating candidate bundles, use concise Chinese for display-facing `protocol` descriptions, snapshot `label`, `changes` and `summary`. Keep familiar abbreviations such as AUC, OOF, CT and HE, and preserve exact identifiers used for protocol matching.

When a conversation shifts to a distinct research question, dataset, or study objective, treat it as a possible new project even if it reuses an older model or codebase. Briefly explain the distinction and ask whether to keep it in the current project or create a separate one. Do not register it under the old project until the researcher chooses. The import screen also offers 新建独立项目.

For this user's local installation, read [local-bindings.md](references/local-bindings.md) to resolve the app and known project IDs.

For structured events, use the receipt and the last persisted sequence as evidence of progress synchronization. After a monitored run completes and its results are verified, also import the verified variant, run, and snapshot into the project's `实验方案` via `POST /api/import` (using `targetProjectId` and `preserveActiveProject: true`, keeping pooled and fold-mean metrics separate) so it appears in `实验方案` and `方案对比`. For historical imports, verify the import by reading it back. State separately what was collected, what was verified, and what remains unknown. Follow the project's AGENTS.md for server file protection.

Do not install this skill automatically. Install it only into the Codex environment that actually runs the research conversation, after the workflow has been reviewed and tested.
