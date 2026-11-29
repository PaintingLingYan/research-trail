#!/usr/bin/env sh
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if ! command -v node >/dev/null 2>&1; then
  echo "未找到 Node.js 22 或更高版本，请先安装 Node.js。" >&2
  exit 1
fi
exec node "$DIR/scripts/install-skill.mjs" "$@"
