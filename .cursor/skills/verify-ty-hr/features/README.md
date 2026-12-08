# ty-hr feature map

Maintained by `/maintain-verification-skill`. Each row: user-visible feature ->
where it lives -> which drive.py feature proves it.

## Covered

| Feature | Code | Proved by |
|---|---|---|
| Login, session, logout, revocation | `code/app/cloud-server.mjs`, `code/frontend/src/{api.mjs,App.jsx}`, `pages/EnterpriseLogin.jsx` (SSO side is BLOCKED) | api-health, ui-auth |
| Strict domain API (`/api/v2/query|command`) | `code/app/cloud-api.mjs` (`domainOperations`) | api-health, api-writes |
| Role + data scope, capabilities, PII masking | `code/app/services/*` (`platform-*`, `test-accounts.mjs` role specs), `/api/me/capabilities` | api-roles, ui-nav |
| Seeded demo group (组织/人员/账号) | `code/tools/seed-complete-demo.mjs`, `code/db/*.sql` | api-seed |
| Module workspaces (人事, 排班考勤, 假期, 薪酬, 绩效, 培训, 招聘, 合同, 用工, 电子签读取) | `code/app/services/*` | api-modules, ui-routes-demo |
| Menu pages (60 routes) | `code/frontend/src/domain.mjs` `navigation`, `pages/*` | ui-routes-demo, ui-routes-staff |
| 新建人员档案 (hr.person.create), roster search, idempotency | `components/hr/HREditors.jsx` `PersonCreate`, `pages/NativePeople.jsx`, `hr.person.create` | api-writes, ui-person |
| Excel export | `hr.export`, `learning.export`, `performance.export` | api-export, ui-export |
| Work-scope switcher, home metrics | `App.jsx` workspace shell | ui-scope |
| Global function search | `App.jsx` palette | ui-search |
| Repo's own unit + build checks | `code/frontend/test`, `package.json` | repo |

## Not covered (no check exists; do not assume it works)

- Write journeys other than person creation: schedule/shift save (`time.shift.save`),
  leave request/approve/settle (`leave.request.*`), payroll batch create/calc/confirm
  (`payroll.native.*`), performance cycles, exams/learning progress, recruiting
  pipeline, contracts, 入转调离 (`hr.change.*`), workflow/form designer, operator and role
  admin (`system.*`), dorm and goods (`people-services`).
- Mobile layout (the app has a drawer navigation) and the HK/Mainland payroll maths.
- Concurrency (revision conflicts) beyond the idempotency-key conflict.

## BLOCKED here (needs something this host/run does not have)

SSO against a real IdP, live e-sign, notification/reminder delivery, attendance
device sync, bank payment / tax filing, backup/restore and `verify:docs` (needs `lsof`).
Reasons are printed by `drive.py blocked` / `repo`.

## Observed repo behaviour (reported, not asserted, never fixed here)

1. The synthetic seed is date-bound: `tools/seed-personal-portal-demo.mjs` aborts with
   "既有场景来源不足，全部回滚" when the wall clock is past the dorm stays seeded to
   2026-12-01 (`ty_dorm_stay.ends_at`). Hence the clock shift in `launch.sh`.
2. Commands ignore undeclared input fields (`hr.person.create` with `surprise:1`
   succeeds) while queries reject them with 422. Inconsistent strictness.
3. A duplicate permanent person number returns `409 {"error":"CONFLICT","sqlstate":"23505"}`
   (raw SQLSTATE, no business message) while other conflicts return `E_TY_CONFLICT` with text.
4. `npm run test:frontend-ui` (`frontend/test/ui-smoke.mjs`) fails at the roster step
   (waits for 岑清沅 / TEST-301); its mock server answers legacy `/api/foundation/*`
   routes and `E_FIXTURE_ROUTE_MISSING` for the current `hr.workspace` query - likely a stale fixture.
5. `npm run verify:docs` stops at `test/backup.test.mjs` (`E_NO_LSOF`) on hosts without `lsof`.
6. The page requests `/favicon.ico` and gets 404 (ignored by the console-error check).
