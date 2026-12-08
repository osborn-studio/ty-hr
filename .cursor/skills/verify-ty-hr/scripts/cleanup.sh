#!/usr/bin/env bash
# Stop only what launch.sh started (server process group, throwaway postgres),
# delete $RUN_DIR (data dir, secrets, scene files); keep evidence + logs.
set -uo pipefail
source "$(dirname "$0")/env.sh"
if [[ -f "$RUN_DIR/server.pid" ]]; then
  pid="$(cat "$RUN_DIR/server.pid")"
  if kill -0 "$pid" 2>/dev/null; then
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid"
    for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.25; done
    kill -0 "$pid" 2>/dev/null && kill -KILL -- "-$pid" 2>/dev/null
  fi
fi
if [[ -f "$RUN_DIR/pg/postmaster.pid" ]]; then "$PG_BIN/pg_ctl" -D "$RUN_DIR/pg" -m fast -w -t 30 stop >/dev/null 2>&1 || "$PG_BIN/pg_ctl" -D "$RUN_DIR/pg" -m immediate stop >/dev/null 2>&1; fi
rm -rf "$RUN_DIR"
echo "stopped; evidence kept in $EVIDENCE_ROOT"
ls -1 "$EVIDENCE_ROOT" 2>/dev/null | tail -10
