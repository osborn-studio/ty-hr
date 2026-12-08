---
name: verify-ty-hr
description: Drive ty-hr (天意 HR - multi-brand restaurant HR, payroll, rostering, leave, performance, learning) the way HR operators and store staff do - sign in, switch work scope, open every menu page, create a person, search, export Excel, per-role visibility - plus the API contract (login, strict queries, idempotent commands, role/data scope, PII masking) on a throwaway PostgreSQL seeded with the repo's own synthetic 天意集团 demo, in a no-network namespace. Use to prove a change under code/app, code/db, code/frontend or code/tools works end to end, or when asked to "verify ty-hr".
---

# verify-ty-hr

Product: one Node process (`code/app/cloud-server.mjs`) serving a React 19 + Vite
app (`code/dist`, built from `code/frontend`) and a domain API
(`POST /login`, bearer token, `/api/v2/query/<name>`, `/api/v2/command/<name>`
with `Idempotency-Key`) over PostgreSQL (`TYHR_DATA_MODE=postgres`, 238
migrations, needs `btree_gist`). The repo ships its own synthetic factory
(`code/tools/seed-complete-demo.mjs`): 天意集团, 2 brands (香香鱼米 CN/CNY,
大富烤肉 HK/HKD), 20 stores, 62 people, 77 operator accounts and ~25 business
phases (leave, rostering, payroll, performance, learning, contracts, ...).
This skill launches exactly that, so what you drive is real product code on
real data - no mocks.

## Ground rules

- Changes no product code and never weakens a check to pass. Frozen migrations
  001-235 stay byte-identical (repo AGENTS.md); this skill only reads the repo.
- Never connects out. `session.sh` runs everything inside `unshare -rn`
  (loopback only). Anything that needs an external credential or host tool the
  box lacks is BLOCKED (feature `blocked`, plus `verify:docs`), never PASS.
- Secrets are generated per run into `$VERIFY_ROOT/run/` (mode 0600): DB password,
  vault keys, the initial password of every demo account. They are never printed
  and `cleanup.sh` deletes them. Use `login.pw` only through `drive.py`.
- Ports: web+API 18761, PostgreSQL 18762 (both 127.0.0.1). Not the repo's 3000-range defaults.
- The demo seed is dated around late 2026-11 and aborts on a later wall clock
  (dorm stays end 2026-12-01 -> "既有场景来源不足"). `launch.sh` therefore shifts the
  clock of PG, seed and server to `VERIFY_CLOCK_TARGET` (default
  2026-11-25T10:00+08:00) with a 30-line LD_PRELOAD shim (`scripts/clockshift.c`,
  compiled by `setup.sh`). Chrome keeps the real clock; the app takes "today"
  from the server. `VERIFY_CLOCK=real` turns the shift off (the seed then fails
  on any date after 2026-12-01; that is a repo defect, see features/README.md).

## Quick start

```bash
.cursor/skills/verify-ty-hr/scripts/session.sh                 # every feature (~10 min seed + ~8 min drive)
.cursor/skills/verify-ty-hr/scripts/session.sh api-roles ui-person
```

`session.sh` = `setup.sh` (network, once: `npm ci`, `vite build`, playwright venv,
PostgreSQL 17 via npm `@embedded-postgres/linux-x64@17.12.0-beta.19`, clock
shim) then, in the namespace: `launch.sh` -> `doctor.sh` -> `drive.py <features>`
-> `cleanup.sh` (always, via trap). Exit 0 only if every check passed and
nothing is BLOCKED; while any external-credential path exists the exit is 1 by design.

The seed takes several minutes and your shell may cap a call; start `session.sh`
in the background and poll `$VERIFY_ROOT/logs/seed.log` and the output.

For iterative work keep the instance up: `setup.sh && launch.sh`, then run
`$VERIFY_TOOLS_VENV/bin/python scripts/drive.py <feature>` as often as you like
(serial; some features create people), then `cleanup.sh`. Outside the namespace
`launch.sh` works too (loopback ports above).

Env knobs: `VERIFY_ROOT` (default `${TMPDIR:-/tmp}/verify-ty-hr`), `VERIFY_PORT`,
`VERIFY_PG_PORT`, `VERIFY_CACHE` (default `~/.cache/verify-ty-hr`),
`VERIFY_TOOLS_VENV`, `VERIFY_CHROME`, `VERIFY_REBUILD=1` (rebuild `code/dist` -
do this when the change touches `code/frontend`), `VERIFY_CLOCK`,
`VERIFY_CLOCK_TARGET`.

## Launch

`scripts/launch.sh`: random secrets -> `initdb` (own data dir under `run/`) ->
`pg_ctl start` (loopback, `fsync=off`) -> `CREATE DATABASE tyhr` -> seed
(`--confirm-synthetic --scene-directory run/scene`, env
`TYHR_DEMO_OWNED_EMPTY=1`) -> `node app/cloud-server.mjs` in its own process
group. Everything runs with `env -i` + an explicit env file so nothing from your
shell (a stray `DATABASE_URL`!) leaks in. Fails fast with the log tail if the
seed or readiness fails.

## Doctor

`scripts/doctor.sh` (read-only): server pid alive and owns the port, process is
this checkout's `cloud-server.mjs`, postgres up and on loopback only, `/readyz`
ok, `/livez` 200, `/` serves the built app, demo manifest complete and
synthetic-only, git head. Exit 1 = do not drive.

## Drive

Accounts (all share the per-run initial password): `admin` (配置管理员, no HR data),
`demo` (all rights, no linked person), `boss` (read-only), `hr_manager`,
`recruiter`, `payroll`, `trainer`, `hr_staff`, `group_hr_director`,
`company_hr_director`, `hk_hr_director`, `store_hr_director`, `outsource_hr`,
`vendor_cn`, `vendor_hk`, and `ty000001`..`ty000062` (store staff, each bound to a person).

`scripts/drive.py [feature ...]`:

| feature | surface | what it proves |
|---|---|---|
| `api-health` | HTTP | livez/readyz, SPA served, no file leaks, 401s, no account enumeration, login/me/logout + revoked token, 405/404/422 contract |
| `api-seed` | HTTP + manifest | seed is complete and synthetic (62/77/20, 238 migrations), group/brands/ledgers/stores, all 77 accounts sign in |
| `api-roles` | HTTP | row-level data scope (group > company > store > self), PII masking, capability matrix, forbidden writes |
| `api-modules` | HTTP | 16 module workspaces return their seeded rows for `demo`; sandbox/preview-only flags |
| `api-export` | HTTP | roster/learning/performance `.xlsx` are real workbooks, scoped per user |
| `api-writes` | HTTP | `hr.person.create`: create, idempotent replay, key reuse with changed body -> 409, duplicate number, missing/short key, validation, visibility |
| `ui-auth` | Chrome | bad password message, login, reload keeps session, logout clears, forged token rejected |
| `ui-nav` | Chrome | sidebar groups per role (9 roles) |
| `ui-routes-demo` | Chrome | every menu route opens for `demo` (heading, no error panel, no console errors); personal pages refuse an account without a person |
| `ui-routes-staff` | Chrome | same sweep as store employee `ty000001`: own pages open, management pages refused |
| `ui-search` | Chrome | global search offers only permitted pages and navigates |
| `ui-scope` | Chrome | brand switch changes visible people/orgs |
| `ui-export` | Chrome | 导出Excel downloads a real workbook |
| `ui-person` | Chrome | 新建人员档案 end to end, search, DB count; boss has no create button; staff sees only self |
| `repo` | npm | `test:frontend`, `check:frontend`, `test:frontend-ui`, `verify:docs` |
| `blocked` | - | external-credential paths listed as BLOCKED with reasons |

`ui-person`, `api-writes` create people; run write features after read features
when you care about absolute counts (the checks are relative where it matters).

## Evidence

`$VERIFY_ROOT/evidence/<stamp>-<feature>/summary.json` (per-check PASS/FAIL/BLOCKED
with detail, git head, counts), screenshots for failing pages, the downloaded
`roster-export.xlsx`, npm logs under `repo`. Logs: `$VERIFY_ROOT/logs/`
(`seed.log`, `server.log`, `postgres.log`, `build.log`). Report the counts and
name every FAIL and BLOCKED; do not summarise a BLOCKED as passed.

## Cleanup

`scripts/cleanup.sh`: kills only the server process group launch.sh recorded,
`pg_ctl stop` on its own data dir, deletes `$VERIFY_ROOT/run` (data, secrets,
scene files); keeps evidence and logs. Safe to run twice. `code/node_modules`
and `code/dist` are git-ignored build products and are left in place.

## Helpers

`env.sh` paths/ports/clock | `setup.sh` one-time deps | `launch.sh` | `doctor.sh` |
`drive.py` | `cleanup.sh` | `session.sh` | `clockshift.c` (clock shim source).
Feature map, untested areas and observed repo defects: `features/README.md`.
