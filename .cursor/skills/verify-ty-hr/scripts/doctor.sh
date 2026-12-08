#!/usr/bin/env bash
# Read-only: is the instance launch.sh started worth driving? Exit 0 = yes.
set -uo pipefail
source "$(dirname "$0")/env.sh"
ok=1
say() { printf '%-5s %s\n' "$1" "$2"; if [[ "$1" == FAIL ]]; then ok=0; fi; }
pid="$(cat "$RUN_DIR/server.pid" 2>/dev/null || true)"
if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then say OK "server pid $pid"; else say FAIL "server not running (see $LOG_DIR/server.log)"; fi
if [[ -n "$pid" ]] && ss -ltnpH "sport = :$VERIFY_PORT" 2>/dev/null | grep -q "pid=$pid,"; then
  say OK "port $VERIFY_PORT is owned by our pid, bound to $(ss -ltnH "sport = :$VERIFY_PORT" | awk '{print $4}')"
else say FAIL "port $VERIFY_PORT is not owned by our pid"; fi
if [[ -n "$pid" ]] && tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -q "app/cloud-server.mjs" \
   && [[ "$(readlink "/proc/$pid/cwd")" == "$CODE_DIR" ]]; then say OK "process is this checkout's app/cloud-server.mjs"
else say FAIL "pid is not this checkout's cloud-server.mjs"; fi
if "$PG_BIN/pg_ctl" -D "$RUN_DIR/pg" status >/dev/null 2>&1; then say OK "postgres running (own data dir, port $VERIFY_PG_PORT)"; else say FAIL "postgres not running"; fi
if ss -ltnH "sport = :$VERIFY_PG_PORT" 2>/dev/null | grep -q '127.0.0.1:'; then say OK "postgres listens on loopback only"; else say FAIL "postgres port not on loopback"; fi
ready=$(curl -s -m 5 "$BASE_URL/readyz" || true)
[[ "$ready" == *'"ok":true'* ]] && say OK "/readyz $ready" || say FAIL "/readyz -> $ready"
live=$(curl -s -o /dev/null -w '%{http_code}' -m 3 "$BASE_URL/livez"); [[ "$live" == 200 ]] && say OK "/livez 200" || say FAIL "/livez -> $live"
page=$(curl -s -m 5 "$BASE_URL/"); [[ "$page" == *'id="root"'* ]] && say OK "/ serves the built React app" || say FAIL "/ does not serve the SPA (run setup.sh)"
man="$RUN_DIR/scene/complete-demo-manifest.json"
if [[ -f "$man" ]] && grep -q '"complete": true' "$man" && grep -q '"synthetic_only": true' "$man"; then say OK "demo manifest: complete, synthetic only"; else say FAIL "demo manifest missing/incomplete"; fi
if [[ -f "$RUN_DIR/clock.offset" ]]; then say INFO "clock offset $(cat "$RUN_DIR/clock.offset")s (server 'today' should be ${VERIFY_CLOCK_TARGET%%T*} when VERIFY_CLOCK=shift)"; fi
say INFO "git head $(git -C "$REPO_ROOT" rev-parse --short HEAD), node $(node --version)"
[[ $ok == 1 ]] && echo "doctor: healthy" || { echo "doctor: unhealthy"; exit 1; }
