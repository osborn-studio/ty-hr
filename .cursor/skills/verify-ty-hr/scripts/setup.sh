#!/usr/bin/env bash
# One-time deps (needs network): npm ci + vite build, playwright venv,
# PostgreSQL 17 with contrib (npm @embedded-postgres, pinned), clock shim.
set -euo pipefail
source "$(dirname "$0")/env.sh"
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)' \
  || { echo "Node >= 22.12 required (have $(node --version))" >&2; exit 1; }
for t in gcc psql curl ss openssl; do command -v "$t" >/dev/null || { echo "missing tool: $t" >&2; exit 1; }; done
mkdir -p "$CACHE_DIR" "$LOG_DIR"
if [[ ! -d "$CODE_DIR/node_modules" ]]; then
  (cd "$CODE_DIR" && npm ci >"$LOG_DIR/npm-ci.log" 2>&1) || { echo "npm ci failed; see $LOG_DIR/npm-ci.log" >&2; exit 1; }
fi
if [[ ! -f "$CODE_DIR/dist/index.html" || "${VERIFY_REBUILD:-0}" == 1 ]]; then
  (cd "$CODE_DIR" && npm run build >"$LOG_DIR/build.log" 2>&1) || { echo "vite build failed; see $LOG_DIR/build.log" >&2; exit 1; }
fi
if ! "$PY" -c 'import playwright' 2>/dev/null; then
  [[ -x "$PY" ]] || uv venv -q --python 3.12 "$VERIFY_TOOLS_VENV"
  VIRTUAL_ENV="$VERIFY_TOOLS_VENV" uv pip install -q playwright==1.55.0
fi
if [[ ! -x "$PG_BIN/postgres" ]]; then
  mkdir -p "$PG_PKG_DIR"
  (cd "$PG_PKG_DIR" && [[ -f package.json ]] || npm init -y >/dev/null)
  (cd "$PG_PKG_DIR" && npm install --no-audit --no-fund @embedded-postgres/linux-x64@17.12.0-beta.19 >"$LOG_DIR/pg-install.log" 2>&1) \
    || { echo "embedded postgres install failed; see $LOG_DIR/pg-install.log" >&2; exit 1; }
fi
if [[ ! -f "$CLOCK_SO" || "$SKILL_DIR/scripts/clockshift.c" -nt "$CLOCK_SO" ]]; then
  gcc -shared -fPIC -O2 -o "$CLOCK_SO" "$SKILL_DIR/scripts/clockshift.c" -ldl
fi
echo "deps ok: node $(node --version), postgres $("$PG_BIN/postgres" --version | awk '{print $3}'), playwright $("$PY" -c 'import importlib.metadata as m;print(m.version("playwright"))'), dist: $([[ -f "$CODE_DIR/dist/index.html" ]] && echo yes || echo no)"
