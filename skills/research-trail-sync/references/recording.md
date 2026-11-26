# Recording Workflow

1. Resolve the explicitly bound project and source paths. For an unbound project, inspect the local project record and SSH alias before setup; do not infer the server root or silently bind a same-named project.
2. Decide whether the researcher asked to preserve an idea or begin an experiment. Ideas can be notes. Only an explicit implementation/run request creates an experiment version or run.
3. Before modifying experiment code, establish the parent version and create the new task/run record in the project's approved isolated task area. Preserve the research question, hypothesis, and planned changes.
4. After modifications, record the actual code/config/data-processing/evaluation diffs and source fingerprints. Keep intended changes separate from implemented changes. Freeze the version before a run.
5. Before starting, check the exact command, absolute working directory, data/version identifiers, environment, random seeds, output paths, and whether any action writes outside the new run directory. Follow the user's standing server rules. Confirmation requirements for starting a run follow the governing runner policy; never use this skill to bypass them.
6. Give every attempt a stable runId. Retries, repeats, failed starts, failures, and resumes are separate run records. Record exit code only when observed.
7. Collect only allowlisted metadata, small structured metrics, declared logs, and selected figures using read-only remote access. Never transfer raw clinical inputs, credentials, large feature caches, or model weights unless the user has explicitly authorized that exact transfer.
8. Validate structured results against the run record: completed folds, fold identities, metric ranges, aggregation definitions, source paths, and run status. Keep pooled out-of-fold metrics distinct from mean-fold metrics. Do not infer success from a result file or replace missing metrics with zero.
9. Synchronize through the project's local adapter with a stable event ID. A repeated event must be idempotent. Advance the local cursor only after the app acknowledges persistence and a read-back contains the expected run and snapshots.
10. If the app or SSH is unavailable, retain the event in a local queue and report its pending state. A sync outage does not change the scientific run state. Stop after bounded retries; do not loop indefinitely.
11. Return the project/version/run IDs, server and absolute run directory, RUN.md path, main result paths, synchronization receipt, and any unverified fields. Never conflate AI interpretation with observed code, command output, or computed metrics.

