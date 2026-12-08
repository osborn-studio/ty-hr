# Sourced by the verify-ty-hr helpers. Paths, ports, clock. No secrets here.
SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$SKILL_DIR/../../.." && pwd)"
CODE_DIR="$REPO_ROOT/code"
CACHE_DIR="${VERIFY_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/verify-ty-hr}"
VERIFY_ROOT="${VERIFY_ROOT:-${TMPDIR:-/tmp}/verify-ty-hr}"
VERIFY_PORT="${VERIFY_PORT:-18761}"          # web + API (one Node process)
VERIFY_PG_PORT="${VERIFY_PG_PORT:-18762}"    # throwaway PostgreSQL
BASE_URL="http://127.0.0.1:$VERIFY_PORT"
# Tools outside the repo: playwright venv, PostgreSQL 17 with contrib (btree_gist), clock shim.
VERIFY_TOOLS_VENV="${VERIFY_TOOLS_VENV:-$CACHE_DIR/tools}"
PY="$VERIFY_TOOLS_VENV/bin/python"
PG_PKG_DIR="$CACHE_DIR/pg"
PG_BIN="$PG_PKG_DIR/node_modules/@embedded-postgres/linux-x64/native/bin"
CLOCK_SO="$CACHE_DIR/clockshift.so"
# The demo seed is dated around late 2026-11 (dorm stays end 2026-12-01, ...) and
# aborts on a later wall clock. launch.sh shifts the clock of the processes it
# starts (PG, seed, server) to this instant. VERIFY_CLOCK=real turns it off.
VERIFY_CLOCK_TARGET="${VERIFY_CLOCK_TARGET:-2026-11-25T10:00:00+08:00}"
VERIFY_CLOCK="${VERIFY_CLOCK:-shift}"
RUN_DIR="$VERIFY_ROOT/run"
LOG_DIR="$VERIFY_ROOT/logs"
EVIDENCE_ROOT="$VERIFY_ROOT/evidence"
