#!/usr/bin/env bash
# Start the whole product, isolated, on throwaway state:
#   1. PostgreSQL 17 (own data dir under $RUN_DIR, 127.0.0.1:$VERIFY_PG_PORT)
#   2. the repo's own synthetic demo factory (tools/seed-complete-demo.mjs):
#      applies every migration to an empty DB, then seeds 天意集团 / 20 stores /
#      62 people / 77 accounts and ~25 business phases (takes ~4-8 min)
#   3. app/cloud-server.mjs (API + built React app) on 127.0.0.1:$VERIFY_PORT
# All three run under the clock shift from env.sh. Secrets are generated per
# run into $RUN_DIR/app.env (mode 0600) and are never printed.
set -euo pipefail
source "$(dirname "$0")/env.sh"
alive() { [[ -f "$RUN_DIR/server.pid" ]] && kill -0 "$(cat "$RUN_DIR/server.pid")" 2>/dev/null; }
if alive; then echo "already running $BASE_URL"; exit 0; fi
for p in "$VERIFY_PORT" "$VERIFY_PG_PORT"; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then echo "port $p is owned by someone else; set VERIFY_PORT / VERIFY_PG_PORT" >&2; exit 2; fi
done
[[ -x "$PG_BIN/postgres" && -f "$CODE_DIR/dist/index.html" ]] || { echo "run setup.sh first" >&2; exit 1; }
if [[ "$VERIFY_CLOCK" == shift ]]; then
  [[ -f "$CLOCK_SO" ]] || { echo "clock shim missing; run setup.sh" >&2; exit 1; }
  OFFSET=$(( $(date -d "$VERIFY_CLOCK_TARGET" +%s) - $(date +%s) ))
  SHIM=(LD_PRELOAD="$CLOCK_SO" TYHR_CLOCK_OFFSET_SEC="$OFFSET")
else OFFSET=0; SHIM=(TYHR_CLOCK_OFFSET_SEC=0); fi
rm -rf "$RUN_DIR"; mkdir -p "$RUN_DIR/sock" "$LOG_DIR" "$EVIDENCE_ROOT"; chmod 700 "$RUN_DIR"
echo "$OFFSET" > "$RUN_DIR/clock.offset"
( umask 077
  PGPW="$(openssl rand -hex 16)"; ADMIN_PW="Tyhr-$(openssl rand -hex 6)-Aa1!"
  printf '%s' "$PGPW" > "$RUN_DIR/pg.pw"
  cat > "$RUN_DIR/app.env" <<ENV
TYHR_DATA_MODE=postgres
NODE_ENV=development
PORT=$VERIFY_PORT
HOST=127.0.0.1
DATABASE_URL=postgresql://tyhr:$PGPW@127.0.0.1:$VERIFY_PG_PORT/tyhr
TYHR_DEMO_OWNED_EMPTY=1
TYHR_RUNTIME_DIR=$RUN_DIR/runtime
TYHR_NOTIFICATION_ALLOWED_ORIGINS=$BASE_URL
TYHR_NOTIFICATION_DEMO_ORIGIN=$BASE_URL
TYHR_PAYROLL_SCRIPT_SANDBOX=quickjs-wasm-v1
TYHR_ESIGN_ALLOW_LIVE=0
TYHR_INTEGRATION_VAULT_KEY=$(openssl rand -base64 32)
TYHR_DATA_VAULT_KEY=$(openssl rand -base64 32)
TYHR_OPERATOR_INITIAL_PASSWORD=$ADMIN_PW
ENV
  printf '%s' "$ADMIN_PW" > "$RUN_DIR/login.pw" )
mkdir -p "$RUN_DIR/runtime" "$RUN_DIR/scene"
"$PG_BIN/initdb" -D "$RUN_DIR/pg" -U tyhr -E UTF8 --locale=C.UTF-8 --auth=scram-sha-256 --pwfile="$RUN_DIR/pg.pw" >"$LOG_DIR/initdb.log" 2>&1 \
  || { echo "initdb failed; see $LOG_DIR/initdb.log" >&2; exit 1; }
env "${SHIM[@]}" "$PG_BIN/pg_ctl" -D "$RUN_DIR/pg" -w -t 60 -l "$LOG_DIR/postgres.log" \
  -o "-p $VERIFY_PG_PORT -k $RUN_DIR/sock -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off" start >/dev/null \
  || { echo "postgres did not start; see $LOG_DIR/postgres.log" >&2; exit 1; }
PGPASSWORD="$(cat "$RUN_DIR/pg.pw")" psql -X -q -h 127.0.0.1 -p "$VERIFY_PG_PORT" -U tyhr -d postgres -c 'CREATE DATABASE tyhr'
echo "postgres up (clock offset ${OFFSET}s); seeding the demo group, this takes minutes ..."
cd "$CODE_DIR"
if ! env -i PATH="$PATH" HOME="$HOME" "${SHIM[@]}" node --env-file="$RUN_DIR/app.env" tools/seed-complete-demo.mjs --confirm-synthetic \
     --scene-directory "$RUN_DIR/scene" >"$LOG_DIR/seed.log" 2>&1; then
  echo "seed failed; last lines of $LOG_DIR/seed.log:" >&2; tail -n 5 "$LOG_DIR/seed.log" | cut -c1-300 >&2; exit 1
fi
echo "seeded: $(cut -c1-200 "$RUN_DIR/scene/complete-demo-manifest.json" 2>/dev/null | head -c 200)"
env -i PATH="$PATH" HOME="$HOME" "${SHIM[@]}" setsid node --env-file="$RUN_DIR/app.env" app/cloud-server.mjs </dev/null >>"$LOG_DIR/server.log" 2>&1 &
echo $! > "$RUN_DIR/server.pid"
for _ in $(seq 1 100); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 2 "$BASE_URL/readyz" || true)
  if [[ "$code" == 200 ]]; then echo "ready $BASE_URL pid=$(cat "$RUN_DIR/server.pid")"; exit 0; fi
  alive || { echo "server exited; see $LOG_DIR/server.log" >&2; exit 1; }
  sleep 0.3
done
echo "not ready; see $LOG_DIR/server.log" >&2; exit 1
