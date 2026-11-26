# Local Research Trail bindings

Run `node scripts/install-skill.mjs` from the application directory to generate this file with your local absolute path.
Use `<RESEARCH_TRAIL_DIR>` for that directory. The default local endpoint is `http://127.0.0.1:4317`.
Verify the project in `GET /api/state` before syncing. If loopback is unavailable, read the local state file and use the durable sync helpers. Never edit state directly.
