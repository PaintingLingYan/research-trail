# Discovering a new research project

When requested experiment work establishes a new project that is not bound to Research Trail yet, stage it for discovery instead of silently choosing an existing project. This applies to research in any field. Do not create candidate experiments from speculative ideas alone.

Known app: `<RESEARCH_TRAIL_DIR>`; localhost API `http://127.0.0.1:4317`.

If an authorized task area and existing SSH alias have been established, POST `/api/discovery/sources` with the exact alias, absolute root, and desired project name:

```json
{"alias":"demo-gpu-01","root":"/srv/codex-work/ExampleNet","name":"ExampleNet · 论文复现"}
```

Optional `targetProjectId` binds a source to an already verified Research Trail project ID. Do not infer project identity from a similar name. Registering a source enables a read-only RUN.md scan when the researcher clicks 自动识别; it does not start training or monitor arbitrary commands. Keep all experiments of the same project under one unified root (e.g., `/srv/codex-work/<ProjectSlug>/expNNN__<purpose>/`) so subsequent `expNNN` runs are discovered incrementally into the same project instead of scattering across unrelated paths.

Alternatively POST `/api/discovery/candidates` with `{ "bundle": <schemaVersion 1 experiment bundle>, "sourceLabel": <chat title or source> }`. Include only actual run records, metrics with explicit definitions, and source paths. Do not copy chat reasoning, credentials, raw cases, or private predictions. Unknown fields remain unknown. The repository helper `scripts/publish-discovery.mjs` accepts a JSON file, optional `--source`, and `--dry-run`; use its absolute repository path from other working directories.

Publishing a source or candidate does not add it to a project. Report “候选已提交，可在导入实验 → 自动识别中添加” only after success. The researcher chooses the destination and clicks 添加实验. The app suppresses already imported records by run path plus server, and standard bundles by fingerprint. The shared `publish-discovery.mjs` helper persists a durable outbox event before contacting localhost; it is retried by the service. Read its receipt rather than interpreting a sandboxed fetch failure as proof of an app outage.

If the work is a distinct study or research question that only reuses an older model, ask whether it belongs in the existing project or should become a new independent project. In 自动识别, choose 新建独立项目 for the latter; choose a named existing project only when the researcher explicitly selects it. Similar titles, reused code, or shared datasets do not establish project identity.

Do not claim to listen to every Codex chat in the background. The skill must be selected and run in that chat; the app discovers records from registered sources and submitted bundles, not arbitrary private chat histories.
