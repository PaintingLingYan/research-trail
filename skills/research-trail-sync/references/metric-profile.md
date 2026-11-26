# Project metric rules

Resolve the exact project ID, then inspect `GET /api/state` for that project's `metricProfile`. At the beginning of a new project, propose a short set of metrics suited to the question. Include each metric's definition, aggregation, scope, display unit and decimal places. Ask the researcher to confirm in one conversation prompt. For a classification study that might mean pooled AUC to two percentage decimals and Brier to four unitless decimals. For a performance study it might mean p95 latency in milliseconds and throughput in requests per second. Use the project's actual objective to decide.

Once confirmed, save the rules through “指标规则” in the app, or send the explicitly confirmed rules to local `POST /api/projects/metric-profile`. Read back the resulting `metricProfile`. Use `revision: 0` for a new profile, or the revision currently saved on the project. A revision conflict requires rereading the current rules before proceeding. Record the metric definition and scope in the experiment protocol or RUN record, including dataset and evaluation differences that affect comparison.

```json
{"projectId":"verified-project-id","revision":0,"rules":[{"key":"latency_p95","label":"P95 延迟","aggregation":"overall","unit":"milliseconds","decimals":1,"definition":"固定负载下请求延迟的第 95 百分位"}]}
```

Rules are ordered for display. A rule identifies a metric by its stable lowercase ID and aggregation (`pooled`, `fold_mean`, or `overall`). Display mode never changes the actual evaluation. Use a separate key when a different computation would change the metric's meaning. The application converts explicit ratios and percentages, as well as seconds, minutes and milliseconds. Use identical unit strings for other dimensions, such as `req/s`. When a result is missing or cannot be converted, keep its raw record with its source.

For new journal metrics, emit the confirmed `metricKey` and `aggregation` plus original `unit`, numeric `value`, and evaluation `scope`. For JSON snapshots, add `measurements` with `key`, `aggregation`, `unit`, `value`, and optional `scope`. Example entry `{"key":"latency_p95","aggregation":"overall","unit":"seconds","value":0.18,"scope":"固定负载"}`. For a snapshot containing only measurements, leave `folds` empty and omit `expectedFolds`. Never rewrite a result to add a percent sign or substitute a different aggregation. Keep earlier rules that the researcher already confirmed until they request a change.
