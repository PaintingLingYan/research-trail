#!/bin/sh
set -eu
if ! command -v node >/dev/null 2>&1 || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 22 ? 1 : 0)'; then
  printf '%s\n' '请从 https://nodejs.org/ 安装 Node.js 22 或更高版本。' >&2
  exit 1
fi
app_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$app_dir/scripts/launch.mjs" "$@"
