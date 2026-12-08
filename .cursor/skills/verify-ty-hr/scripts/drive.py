#!/usr/bin/env python3
"""Drive ty-hr the way its users do, against the instance launch.sh started.

Usage: drive.py [feature ...]   (default: all; names in FEATURES at the bottom)
`api-*` features speak the same HTTP the React app speaks (POST /login, bearer
token, /api/v2/query|command/<name>, Idempotency-Key). `ui-*` features open the
built app in system Chrome (Playwright) and log in, click, type and read the
screen like a person. `repo-*` run the repo's own checks. Anything that needs an
external credential or a missing host tool is recorded as BLOCKED, never PASS.
Evidence: $VERIFY_ROOT/evidence/<stamp>-<feature>/summary.json (+ screenshots).
Exit 0 only if every check passed and nothing is BLOCKED.
"""
import base64
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import zipfile
from datetime import datetime
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
REPO = SCRIPTS.parents[3]
CODE = REPO / 'code'
ROOT = Path(os.environ.get('VERIFY_ROOT') or Path(os.environ.get('TMPDIR', '/tmp')) / 'verify-ty-hr')
RUN = ROOT / 'run'
PORT = int(os.environ.get('VERIFY_PORT', '18761'))
BASE = f'http://127.0.0.1:{PORT}'
CHROME = os.environ.get('VERIFY_CHROME') or shutil.which('google-chrome') or shutil.which('chromium')
TOKEN_KEY = 'tyhr.react.token'
HOME_H1 = '工作从这里开始'


def password():
    return (RUN / 'login.pw').read_text()


class Run:
    def __init__(self, feature):
        stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
        self.dir = ROOT / 'evidence' / f'{stamp}-{feature}'
        self.dir.mkdir(parents=True, exist_ok=True)
        self.feature, self.checks = feature, []

    def check(self, name, ok, detail='', blocked=False):
        status = 'BLOCKED' if blocked else ('PASS' if ok else 'FAIL')
        self.checks.append({'check': name, 'status': status, 'detail': str(detail)[:600]})
        print(f'{status:7} {self.feature}: {name}' + (f' -- {detail}' if detail and status != 'PASS' else ''), flush=True)
        return ok

    def block(self, name, reason):
        return self.check(name, False, reason, blocked=True)

    def save(self, name, content):
        if not isinstance(content, (bytes, str)):
            content = json.dumps(content, ensure_ascii=False, indent=2)
        (self.dir / name).write_bytes(content if isinstance(content, bytes) else content.encode())

    def finish(self):
        counts = {s: sum(c['status'] == s for c in self.checks) for s in ('PASS', 'FAIL', 'BLOCKED')}
        head = os.popen(f'git -C "{REPO}" rev-parse --short HEAD').read().strip()
        self.save('summary.json', {'feature': self.feature, 'head': head, 'base': BASE, 'counts': counts, 'checks': self.checks})
        print(f'== {self.feature}: {counts["PASS"]}/{len(self.checks)} pass, {counts["FAIL"]} fail, '
              f'{counts["BLOCKED"]} blocked -> {self.dir}', flush=True)
        return counts['FAIL'] == 0 and counts['BLOCKED'] == 0


# ------------------------------------------------------------------ HTTP API

def call(path, body=None, token=None, method=None, key=None, raw=False):
    """-> (status, json|text). body=None sends a GET unless method is given."""
    headers = {}
    data = None
    if body is not None or method == 'POST':
        data = json.dumps(body if body is not None else {}).encode()
        headers['content-type'] = 'application/json'
    if token:
        headers['authorization'] = 'Bearer ' + token
    if key:
        headers['idempotency-key'] = key
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            status, payload = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, payload = e.code, e.read()
    if raw:
        return status, payload
    try:
        return status, json.loads(payload or b'null')
    except ValueError:
        return status, payload.decode('utf-8', 'replace')[:300]


_tokens = {}


def token(login):
    if login not in _tokens:
        s, b = call('/login', {'login': login, 'password': password()}, method='POST')
        if s != 200 or 'token' not in b:
            raise RuntimeError(f'login {login} -> {s}')
        _tokens[login] = b['token']
    return _tokens[login]


def query(name, login, **body):
    return call(f'/api/v2/query/{name}', {'group_id': 1, **body}, token(login), method='POST')


def command(name, login, body, key=None, with_key=True):
    return call(f'/api/v2/command/{name}', body, token(login), method='POST', key=(key or str(uuid.uuid4())) if with_key else None)


def total(name, login, **body):
    s, r = query(name, login, **body)
    return r.get('total') if s == 200 and isinstance(r, dict) else f'HTTP {s}'


def xlsx_rows(b64):
    z = zipfile.ZipFile(io.BytesIO(base64.b64decode(b64)))
    return z.read('xl/worksheets/sheet1.xml').decode().count('<row')


# ---------------------------------------------------------------- browser kit

class Browser:
    """One Chrome, a throwaway context per login (own sessionStorage), console errors collected."""

    def __init__(self):
        from playwright.sync_api import sync_playwright
        if not CHROME:
            raise RuntimeError('no Chrome/Chromium (set VERIFY_CHROME)')
        self._pw = sync_playwright().start()
        self.b = self._pw.chromium.launch(executable_path=CHROME, headless=True, args=['--no-sandbox'])

    def page(self, accept_downloads=False):
        ctx = self.b.new_context(viewport={'width': 1440, 'height': 1000}, accept_downloads=accept_downloads)
        pg = ctx.new_page()
        pg.errors = []
        pg.on('console', lambda m: pg.errors.append(m.text[:140]) if m.type == 'error' and not m.location.get('url', '').endswith('favicon.ico') else None)
        pg.on('pageerror', lambda e: pg.errors.append('PAGEERROR ' + str(e)[:140]))
        return pg

    def close(self):
        self.b.close()
        self._pw.stop()


def ui_login(pg, user, pw=None):
    pg.goto(BASE + '/')
    pg.fill('input[name=login]', user)
    pg.fill('input[name=password]', pw if pw is not None else password())
    pg.click('button[type=submit]')


def ui_ready(pg):
    pg.wait_for_selector('aside#business-sidebar nav', timeout=20000)


def settle(pg, timeout=25000):
    pg.wait_for_function("()=>!document.querySelector('[role=status].loading')", timeout=timeout)


def go(pg, route):
    """Navigate by hash from a neutral page so a stale heading can't be mistaken for the new one."""
    pg.evaluate("location.hash='#work'")
    pg.wait_for_function(f"()=>document.querySelector('h1')?.innerText.includes('{HOME_H1}')", timeout=15000)
    pg.evaluate(f"location.hash='#{route}'")
    try:
        pg.wait_for_function(
            f"()=>!!document.querySelector('[role=alert]')||((document.querySelector('h1')?.innerText||'').length>0&&!document.querySelector('h1').innerText.includes('{HOME_H1}'))",
            timeout=12000)
    except Exception:
        pass
    settle(pg)
    pg.wait_for_timeout(250)


def page_state(pg):
    return {
        'h1': pg.eval_on_selector_all('h1', 'e=>e.map(x=>x.innerText.replace(/\\s+/g," "))'),
        'alerts': pg.eval_on_selector_all('[role=alert]', 'e=>e.map(x=>x.innerText.replace(/\\s+/g," ").slice(0,100))'),
    }


def nav_groups(pg):
    return pg.eval_on_selector_all('aside nav .nav-group-button', 'e=>e.map(x=>x.innerText.replace(/\\n.*/s,"").trim())')


def routes():
    out = subprocess.check_output(['node', '-e',
        "import('" + (CODE / 'frontend/src/domain.mjs').as_uri() + "').then(m=>console.log(JSON.stringify(m.navigation.flatMap(g=>g.pages.map(p=>p.id)))))"], text=True)
    return json.loads(out)


# ------------------------------------------------------------------- features

def f_api_health(r):
    s, b = call('/livez')
    r.check('/livez 200 ok', s == 200 and b.get('ok') is True, (s, b))
    s, b = call('/readyz')
    r.check('/readyz 200, db reachable, migrations known', s == 200 and b.get('ok') is True and b.get('checks_known', 0) > 0, (s, b))
    s, b = call('/', raw=True)
    r.check('GET / serves the built React app', s == 200 and b'id="root"' in b, s)
    for p in ('/.env', '/package.json', '/%2e%2e/%2e%2e/etc/passwd'):
        s, b = call(p, raw=True)
        r.check(f'GET {p} is not served', s == 404 and b'root:' not in b and b'DATABASE_URL' not in b, s)
    s, b = call('/api/me')
    r.check('/api/me without a token -> 401', s == 401 and b.get('error') == 'E_UNAUTHENTICATED', (s, b))
    s, b = call('/api/me', token='not-a-token')
    r.check('/api/me with a forged token -> 401', s == 401, (s, b))
    s, b = call('/api/v2/query/hr.workspace', {'group_id': 1}, method='POST')
    r.check('domain query without a token -> 401', s == 401, (s, b))
    s1, b1 = call('/login', {'login': 'demo', 'password': 'wrong-password'}, method='POST')
    s2, b2 = call('/login', {'login': 'no-such-account', 'password': 'wrong-password'}, method='POST')
    r.check('bad password and unknown account fail identically (no account enumeration)',
            s1 == s2 == 401 and b1 == b2 and b1.get('error') == 'E_AUTH_BAD_CREDENTIAL', (b1, b2))
    s, b = call('/login', {'login': 'demo', 'password': password()}, method='POST')
    ok = s == 200 and isinstance(b.get('token'), str) and b.get('expires_at')
    r.check('login with the right password returns a token + expiry', ok, s)
    t = b.get('token') if ok else None
    s, me = call('/api/me', token=t)
    r.check('/api/me returns the signed-in operator and the business date', s == 200 and me.get('login') == 'demo' and me.get('tz') == 'Asia/Shanghai' and re.match(r'\d{4}-\d\d-\d\d$', me.get('today', '')), (s, me))
    s, b = call('/api/v2/query/hr.workspace', {'group_id': 1}, t, method='GET')
    r.check('GET on a query endpoint -> 405 (POST only)', s == 405, s)
    s, b = call('/api/v2/query/no.such.thing', {'group_id': 1}, t, method='POST')
    r.check('unknown operation -> 404 E_OPERATION_NOT_FOUND', s == 404 and b.get('error') == 'E_OPERATION_NOT_FOUND', (s, b))
    s, b = call('/api/v2/query/hr.workspace', {'group_id': 1, 'bogus': 1}, t, method='POST')
    r.check('undeclared parameter -> 422 E_TY_ARGUMENT (strict input)', s == 422 and b.get('error') == 'E_TY_ARGUMENT', (s, b))
    s, b = call('/api/me/logout', {}, t, method='POST')
    r.check('logout revokes the session', s == 200 and b.get('revoked') is True, (s, b))
    s, b = call('/api/me', token=t)
    r.check('revoked token is refused (E_SESSION_REVOKED)', s == 401 and b.get('error') == 'E_SESSION_REVOKED', (s, b))


def f_api_seed(r):
    man = json.loads((RUN / 'scene' / 'complete-demo-manifest.json').read_text())
    r.check('manifest: synthetic only, complete, no external calls or bank payments',
            man.get('synthetic_only') is True and man.get('complete') is True and man.get('external_calls') == 0
            and man.get('real_bank_payments') == 0 and man.get('passwords_in_artifacts') is False, {k: man.get(k) for k in ('synthetic_only', 'complete', 'external_calls', 'real_bank_payments', 'passwords_in_artifacts')})
    r.check('manifest: 62 people, 77 accounts, 20 stores, >=235 migrations',
            (man.get('people'), man.get('accounts'), man.get('stores')) == (62, 77, 20) and man.get('migrations', 0) >= 235, man)
    s, bs = call('/api/foundation/bootstrap', token=token('demo'))
    r.check('bootstrap: one group 天意集团, two brands CN/CNY and HK/HKD, three ledgers',
            s == 200 and [g['name'] for g in bs['groups']] == ['天意集团']
            and {(b['name'], b['region_code'], b['currency_code']) for b in bs['brands']} == {('香香鱼米', 'CN', 'CNY'), ('大富烤肉', 'HK', 'HKD')}
            and len(bs['ledgers']) == 3, s)
    stores = [c for c in bs['companies'] if c['company_kind'] == 'store']
    r.check('bootstrap: 20 stores, 10 per brand', len(stores) == 20 and sorted(sum(c['brand_id'] == b for c in stores) for b in (1, 2)) == [10, 10], len(stores))
    logins = ['admin', 'demo', 'boss', 'hr_manager', 'recruiter', 'payroll', 'trainer', 'hr_staff'] + \
             [f'ty{n:06d}' for n in range(1, 63)] + \
             ['group_hr_director', 'company_hr_director', 'hk_hr_director', 'store_hr_director', 'outsource_hr', 'vendor_cn', 'vendor_hk']
    bad, persons = [], {}
    for u in logins:
        try:
            t = token(u)
        except Exception as e:
            bad.append(f'{u}: {e}')
            continue
        if re.fullmatch(r'ty\d{6}', u):
            s, me = call('/api/me', token=t)
            persons[u] = me.get('person_id') if s == 200 else None
    r.check(f'all {len(logins)} seeded accounts can sign in with the initial password', not bad, bad[:5])
    r.check('the 62 staff accounts ty000001..62 are bound to 62 distinct permanent people (ids 1..62)',
            len(persons) == 62 and sorted(persons.values()) == list(range(1, 63)), sorted(map(str, persons.values()))[:5])
    s, me = call('/api/me', token=token('ty000001'))
    r.check("a staff account's /api/me carries its own person, role and store", me.get('person_id') == 1 and me.get('role_codes') == 'store_staff' and me.get('org'), me)


def f_api_roles(r):
    g = total('hr.workspace', 'demo')
    r.check('group-wide roles (demo, boss, hr_manager, group_hr_director) see the same full roster',
            isinstance(g, int) and g >= 62 and all(total('hr.workspace', u) == g for u in ('boss', 'hr_manager', 'group_hr_director')), g)
    c, st = total('hr.workspace', 'company_hr_director'), total('hr.workspace', 'store_hr_director')
    r.check('data scope narrows group > company HR director > store HR director > 0',
            all(isinstance(x, int) for x in (c, st)) and g > c > st > 0, (g, c, st))
    s, own = query('hr.workspace', 'ty000001')
    r.check('a store employee sees exactly their own roster row',
            s == 200 and own['total'] == 1 and own['rows'][0]['values']['person_number'] == 'TY000001', (s, own.get('total')))
    r.check('vendor and the configuration admin see no employees', total('hr.workspace', 'vendor_cn') == 0 and total('hr.workspace', 'admin') == 0)
    s, one = query('hr.workspace', 'demo', q='TY000001')
    v = one['rows'][0]['values']
    r.check('PII is masked even for the all-rights demo account (id number, mobile, bank account)',
            '*' in v['id_number'] and '*' in v['mobile'] and '*' in v['bank_account'], {k: v[k] for k in ('id_number', 'mobile', 'bank_account')})
    s, other = query('hr.workspace', 'ty000001', person_id=2)
    r.check("a staff account cannot read a colleague by passing their person_id",
            (s in (403, 422)) or (s == 200 and all(x['values']['person_number'] == 'TY000001' for x in other.get('rows', []))), (s, str(other)[:120]))
    pay = {u: total('payroll.native.workspace', u) for u in ('demo', 'boss', 'payroll', 'ty000001', 'recruiter', 'vendor_cn')}
    r.check('payroll rows: payroll/boss/demo see the whole group, staff and recruiter only their own row, vendor none',
            pay['demo'] == pay['boss'] == pay['payroll'] and pay['demo'] >= 61 and pay['ty000001'] == 1 and pay['recruiter'] == 1 and pay['vendor_cn'] == 0, pay)
    s, _ = query('payroll.script.workspace', 'boss')
    r.check('payroll scripts are not visible to the boss (read-only role without that grant)', total('payroll.script.workspace', 'boss') == 0 and total('payroll.script.workspace', 'payroll') == 5)
    r.check('configuration admin is refused HR/time/performance data (403) but not leave configuration',
            all(query(n, 'admin')[0] == 403 for n in ('time.workspace', 'performance.workspace', 'hr.export')) and query('leave.workspace', 'admin')[0] == 200)
    r.check('system settings (23 organisations) are visible to demo, 16 to the group HR director, none to staff',
            total('system.workspace', 'demo') == 23 and total('system.workspace', 'group_hr_director') == 16 and total('system.workspace', 'ty000001') == 0,
            (total('system.workspace', 'demo'), total('system.workspace', 'group_hr_director'), total('system.workspace', 'ty000001')))
    s, cb = call('/api/me/capabilities', token=token('boss'))
    r.check('boss capabilities: read-only everywhere (no resource with can_write)',
            s == 200 and cb['profile_code'] == 'boss' and not [k for k, v in cb['resources'].items() if v['can_write']] and any(v['can_read'] for v in cb['resources'].values()), s)
    s, ch = call('/api/me/capabilities', token=token('hr_manager'))
    r.check('hr_manager capabilities: can write approval and attendance reports', s == 200 and ch['resources']['approval']['can_write'] and ch['resources']['att_report_approve']['can_write'], s)
    s, cs = call('/api/me/capabilities', token=token('ty000001'))
    sw = {k for k, v in cs['resources'].items() if v['can_write']} if s == 200 else set()
    r.check('staff capabilities: writes limited to own requests (leave_request, punch, *_self) - no roster, contract or payroll write',
            s == 200 and {'leave_request', 'punch'} <= sw and not {'hr_people', 'employee_roster', 'employment_manage', 'hr_contract', 'payroll_config', 'payroll_run', 'payroll_confirm', 'payslip'} & sw
            and all(k.endswith('_self') or k in ('approval', 'leave_request', 'punch') for k in sw), sorted(sw))
    s, cp = call('/api/me/capabilities', token=token('hr_staff'))
    pw = {k for k, v in cp['resources'].items() if v['can_write']}
    r.check('hr_staff capabilities: can write people records but not payroll configuration or payslips',
            s == 200 and {'hr_people', 'employee_roster'} <= pw and not {'payroll_config', 'payroll_run', 'payslip'} & pw, sorted(pw))
    s, b = command('hr.person.create', 'boss', {'group_id': 1, 'company_id': 1, 'full_name': 'x'})
    r.check('read-only boss cannot create a person (403 当前岗位为只读)', s == 403 and b.get('error') == 'E_TY_FORBIDDEN', (s, b))
    s, b = command('hr.person.create', 'ty000001', {'group_id': 1, 'company_id': 1, 'full_name': 'x'})
    r.check('staff cannot create a person (403)', s == 403, (s, b))


def f_api_writes(r):
    n0 = total('hr.workspace', 'demo')
    stamp = datetime.now().strftime('%H%M%S')
    number, name = f'VFY-{stamp}', f'验证人员{stamp}'
    body = {'group_id': 1, 'company_id': 1, 'full_name': name, 'person_number': number}
    key = str(uuid.uuid4())
    s, b1 = command('hr.person.create', 'demo', body, key=key)
    r.check('hr.person.create creates a person', s == 200 and b1.get('status') == 'created' and isinstance(b1.get('person_id'), int), (s, b1))
    s, b2 = command('hr.person.create', 'demo', body, key=key)
    r.check('replaying the same Idempotency-Key + body returns the original result (replayed)',
            s == 200 and b2.get('replayed') is True and b2.get('person_id') == b1.get('person_id'), (s, b2))
    r.check('after the replay exactly one person was added', total('hr.workspace', 'demo') == n0 + 1, (n0, total('hr.workspace', 'demo')))
    s, b = command('hr.person.create', 'demo', {**body, 'full_name': name + '改'}, key=key)
    r.check('same key with changed content -> 409 E_TY_CONFLICT (no silent second write)', s == 409 and b.get('error') == 'E_TY_CONFLICT', (s, b))
    s, b = command('hr.person.create', 'demo', body)
    r.check('a new key with a duplicate permanent number is rejected (409), nothing added', s == 409 and total('hr.workspace', 'demo') == n0 + 1, (s, b))
    s, b = command('hr.person.create', 'demo', {**body, 'person_number': number + 'B'}, with_key=False)
    r.check('command without Idempotency-Key -> 422 E_IDEMPOTENCY_REQUIRED', s == 422 and b.get('error') == 'E_IDEMPOTENCY_REQUIRED', (s, b))
    s, b = command('hr.person.create', 'demo', {**body, 'person_number': number + 'C'}, key='k')
    r.check('command with a too-short Idempotency-Key -> 422', s == 422, (s, b))
    s, b = command('hr.person.create', 'demo', {'group_id': 1, 'company_id': 1, 'full_name': ''})
    r.check('empty name is rejected (4xx)', 400 <= s < 500, (s, b))
    s, found = query('hr.workspace', 'demo', q=number)
    r.check('the new person is found by permanent number with the entered name',
            s == 200 and found['total'] == 1 and found['rows'][0]['values']['full_name'] == name, (s, found.get('total')))
    s, scoped = query('hr.workspace', 'ty000001', q=number)
    r.check('and stays invisible to an unrelated staff account', s == 200 and scoped['total'] == 0, (s, scoped.get('total')))


def f_api_export(r):
    s, d = query('hr.export', 'demo')
    ok = s == 200 and d['filename'].endswith('.xlsx') and base64.b64decode(d['content_base64'])[:2] == b'PK'
    r.check('hr.export returns a real .xlsx (zip with workbook parts)', ok, s)
    n_demo = xlsx_rows(d['content_base64']) if ok else -1
    r.check('demo export has a header row plus every visible person', n_demo == total('hr.workspace', 'demo') + 1, (n_demo, total('hr.workspace', 'demo')))
    s, e = query('hr.export', 'ty000001')
    r.check("a staff member's export holds only their own row (header + 1)", s == 200 and xlsx_rows(e['content_base64']) == 2, s)
    s, _ = query('hr.export', 'vendor_cn')
    r.check('vendor accounts cannot export the roster (403)', s == 403, s)
    for name in ('learning.export', 'performance.export'):
        s, d = query(name, 'demo')
        r.check(f'{name} returns a real .xlsx', s == 200 and base64.b64decode(d['content_base64'])[:2] == b'PK', s)


READ_ONLY_QUERIES = {
    'hr.workspace': 62, 'time.workspace': 69, 'leave.workspace': 111, 'payroll.native.workspace': 61, 'learning.workspace': 3,
    'performance.workspace': 3, 'hr.legal.workspace': 40, 'hr.recruiting.workspace': 12, 'integration.esign.workspace': 4,
    'integration.reminders.workspace': 3, 'payroll.script.workspace': 5, 'payroll.contract.workspace': 3,
    'payroll.native.industry.workspace': 2, 'payroll.native.leave.workspace': 2, 'workforce.workspace': 2, 'system.personal.workspace': 4,
}


def f_api_modules(r):
    bad = []
    for name, want in READ_ONLY_QUERIES.items():
        got = total(name, 'demo')
        if name == 'hr.workspace':
            ok = isinstance(got, int) and got >= want
        else:
            ok = got == want
        if not ok:
            bad.append((name, want, got))
        r.check(f'demo reads {name}: {want} seeded rows', ok, got)
    s, w = query('system.workspace', 'demo')
    r.check('system.workspace: 23 organisations, 6 forms, resource catalogue present',
            s == 200 and w['total'] == 23 and len(w['forms']) >= 6 and len(w['resource_catalogue']) > 50, s)
    s, p = query('payroll.script.workspace', 'demo')
    r.check('payroll scripts are preview-only behind a sandbox', s == 200 and p.get('preview_only') is True and p.get('isolation_configured') is True, s)
    s, pf = query('performance.workspace', 'demo')
    r.check('performance has no external delivery connected (native only)', s == 200 and pf.get('external_delivery') == 'not_connected', s)


def f_ui_auth(r, br):
    pg = br.page()
    ui_login(pg, 'demo', 'definitely-wrong')
    try:
        pg.get_by_text('账号或口令不正确').first.wait_for(timeout=10000)
        shown = True
    except Exception:
        shown = False
    r.check('wrong password shows 账号或口令不正确 and keeps the login form', shown and pg.locator('input[name=login]').count() == 1, pg.url)
    r.check('no token is stored after a failed login', pg.evaluate(f"sessionStorage.getItem('{TOKEN_KEY}')") is None)
    pg.fill('input[name=password]', password()); pg.click('button[type=submit]'); ui_ready(pg)
    r.check('right password lands on the workbench (#work) with a stored token',
            pg.url.endswith('#work') and bool(pg.evaluate(f"sessionStorage.getItem('{TOKEN_KEY}')")), pg.url)
    r.check('workbench greets the signed-in operator', pg.get_by_text('全权限演示账号').count() > 0)
    pg.reload(); ui_ready(pg)
    r.check('a reload keeps the session (token in sessionStorage)', pg.locator('input[name=login]').count() == 0)
    pg.get_by_role('button', name='退出登录').click()
    pg.wait_for_selector('input[name=login]', timeout=10000)
    r.check('logout returns to the login form and clears the token', pg.evaluate(f"sessionStorage.getItem('{TOKEN_KEY}')") is None)
    pg.evaluate("location.hash='#payroll'"); pg.wait_for_timeout(800)
    r.check('a protected route after logout still shows the login form', pg.locator('input[name=login]').count() == 1)
    pg.evaluate(f"sessionStorage.setItem('{TOKEN_KEY}','forged-token')"); pg.reload(); pg.wait_for_timeout(2000)
    r.check('a forged stored token is rejected back to the login form', pg.locator('input[name=login]').count() == 1)
    pg.context.close()


def f_ui_nav(r, br):
    expect = {
        'demo': ['我的办理', '人事管理', '薪酬管理', '排班考勤', '绩效管理', '培训与考试', '招聘管理', '用工与服务', '数据报表', '系统设置', '集成设置'],
        'group_hr_director': ['我的办理', '人事管理', '薪酬管理', '排班考勤', '绩效管理', '培训与考试', '招聘管理', '用工与服务', '数据报表', '系统设置', '集成设置'],
        'store_hr_director': ['我的办理', '人事管理', '薪酬管理', '排班考勤', '绩效管理', '培训与考试', '招聘管理', '用工与服务', '数据报表', '系统设置'],
        'payroll': ['我的办理', '人事管理', '薪酬管理', '排班考勤', '绩效管理', '用工与服务', '数据报表'],
        'boss': ['人事管理', '薪酬管理', '排班考勤', '绩效管理', '用工与服务', '数据报表'],
        'hr_staff': ['我的办理', '人事管理', '排班考勤', '绩效管理', '用工与服务'],
        'recruiter': ['我的办理', '人事管理', '绩效管理', '招聘管理', '用工与服务'],
        'trainer': ['我的办理', '人事管理', '绩效管理', '培训与考试', '用工与服务'],
        'ty000001': ['我的办理', '人事管理', '排班考勤', '绩效管理', '用工与服务'],
    }
    for user, want in expect.items():
        pg = br.page(); ui_login(pg, user); ui_ready(pg); pg.wait_for_selector('aside nav .nav-group-button')
        got = nav_groups(pg)
        r.check(f'{user}: sidebar shows exactly the permitted groups', got == want, got)
        pg.context.close()


DEMO_DENIED = {'my/schedule', 'my/learning', 'my/performance', 'my/payslips', 'my/leave'}
STAFF_ALLOWED = {'attendance/schedule', 'attendance/daily', 'attendance/monthly', 'attendance/changes', 'my/leave', 'performance/ratings',
                 'organization', 'people', 'people/contracts', 'people/contract-reminders', 'people/certificates', 'people/items',
                 'services/vendors', 'services/workforce/collaboration', 'services/dormitory', 'my/schedule', 'my/learning',
                 'my/performance', 'my/payslips', 'my/tasks', 'my/requests', 'my/alerts'}
STAFF_PARTIAL = {'attendance/shifts', 'attendance/imports', 'attendance/versions'}   # page frame opens, data read is refused


def f_ui_routes_demo(r, br):
    pg = br.page(); ui_login(pg, 'demo'); ui_ready(pg)
    seen = []
    for route in routes():
        n0 = len(pg.errors); go(pg, route); st = page_state(pg); errs = pg.errors[n0:]
        seen.append(route)
        if route in DEMO_DENIED:
            r.check(f'demo /{route}: refused (this account has no linked person)', bool(st['alerts']) and '暂无访问权限' in st['alerts'][0], st)
        else:
            ok = bool(st['h1'] and st['h1'][0]) and not st['alerts'] and not errs
            if not ok:
                pg.screenshot(path=str(r.dir / ('demo-' + route.replace('/', '_') + '.png')))
            r.check(f'demo /{route}: renders "{(st["h1"] or ["?"])[0]}", no error panel, no console errors', ok, (st, errs))
    r.check('the sweep covered every route in the navigation table', len(seen) >= 55, len(seen))
    pg.context.close()


def f_ui_routes_staff(r, br):
    pg = br.page(); ui_login(pg, 'ty000001'); ui_ready(pg)
    for route in routes():
        n0 = len(pg.errors); go(pg, route); st = page_state(pg); errs = pg.errors[n0:]
        if route in STAFF_ALLOWED:
            ok = bool(st['h1'] and st['h1'][0]) and not st['alerts'] and not errs
            r.check(f'staff /{route}: opens for a store employee', ok, (st, errs))
            if not ok:
                pg.screenshot(path=str(r.dir / ('staff-' + route.replace('/', '_') + '.png')))
        elif route in STAFF_PARTIAL:
            r.check(f'staff /{route}: frame opens but HR-only data is refused (403)', bool(st['alerts']) and '暂无访问权限' in st['alerts'][0], st)
        else:
            r.check(f'staff /{route}: refused (暂无访问权限), no data shown', bool(st['alerts']) and '暂无访问权限' in st['alerts'][0] and not st['h1'], st)
    pg.context.close()


def f_ui_person(r, br):
    stamp = datetime.now().strftime('%H%M%S')
    name, number = f'界面验证员{stamp}', f'UI-{stamp}'
    pg = br.page(); ui_login(pg, 'demo'); ui_ready(pg); go(pg, 'people')
    before = total('hr.workspace', 'demo')
    pg.get_by_role('button', name='新建人员档案').click()
    pg.get_by_label('所属公司').select_option(index=1)
    pg.get_by_label('姓名', exact=True).fill(name)
    pg.get_by_label('永久人员编号', exact=False).fill(number)
    pg.get_by_role('button', name='建立人员档案').click()
    pg.get_by_text('办理结果已确认').wait_for(timeout=15000)
    r.check('the 新建人员档案 form confirms the operation (办理结果已确认)', True)
    pg.screenshot(path=str(r.dir / 'person-created.png'))
    if pg.locator('dialog[open]').count():
        pg.locator('dialog[open]').get_by_role('button', name='关闭').click()
    pg.get_by_placeholder('姓名、永久编号或已授权资料').fill(name); pg.get_by_role('button', name='搜索').click()
    pg.wait_for_function(f"()=>document.body.innerText.includes('{number}')", timeout=15000)
    r.check('searching the roster finds the new person by name with the entered number', pg.get_by_text(number).count() > 0)
    r.check('the database-backed API now counts exactly one more person', total('hr.workspace', 'demo') == before + 1, (before, total('hr.workspace', 'demo')))
    r.check('no console or page errors during the journey', not pg.errors, pg.errors[:3])
    pg.context.close()
    pg = br.page(); ui_login(pg, 'boss'); ui_ready(pg); go(pg, 'people')
    r.check('read-only boss opens the roster but has no 新建人员档案 button',
            pg.get_by_role('button', name='新建人员档案').count() == 0 and pg.get_by_role('button', name='导出Excel').count() == 1, page_state(pg))
    pg.context.close()
    pg = br.page(); ui_login(pg, 'ty000001'); ui_ready(pg); go(pg, 'people')
    r.check('a staff member sees only their own row in the roster UI', pg.get_by_text('TY000001').count() >= 1 and pg.get_by_text('TY000002').count() == 0)
    pg.context.close()


def f_ui_scope(r, br):
    pg = br.page(); ui_login(pg, 'demo'); ui_ready(pg); settle(pg); pg.wait_for_timeout(1500)
    def cards():
        t = pg.evaluate('()=>document.body.innerText')
        p = re.search(r'当前可见人员\s*(\d+)\s*人', t); o = re.search(r'当前可见组织\s*(\d+)\s*个', t)
        return (int(p.group(1)) if p else None, int(o.group(1)) if o else None)
    people, orgs = cards(); api_total = total('hr.workspace', 'demo')
    r.check('home card 当前可见人员 equals the API roster total, 23 organisations', people == api_total and orgs == 23, (people, orgs, api_total))
    pg.get_by_label('选择品牌公司').select_option(label='大富烤肉'); pg.wait_for_timeout(2500)
    hk_people, hk_orgs = cards()
    r.check('switching the work scope to 大富烤肉 narrows people and shows 11 organisations (10 stores + brand)',
            hk_orgs == 11 and hk_people is not None and 0 < hk_people < people, (hk_people, hk_orgs))
    pg.get_by_label('选择品牌公司').select_option(label='香香鱼米'); pg.wait_for_timeout(2500)
    cn_people, cn_orgs = cards()
    r.check('香香鱼米 shows its own people count and its 11 organisations; brands do not overlap beyond the group level',
            cn_orgs == 11 and cn_people not in (None, hk_people) and cn_people + hk_people <= people, (cn_people, cn_orgs, hk_people, people))
    r.check('no console errors while switching scope', not pg.errors, pg.errors[:3])
    pg.context.close()


def f_ui_search(r, br):
    pg = br.page(); ui_login(pg, 'demo'); ui_ready(pg); settle(pg)
    pg.get_by_role('button', name=re.compile('查找功能与页面')).click()
    pg.get_by_placeholder(re.compile('试试 工资')).fill('工资单')
    hit = pg.locator('dialog[open]').get_by_role('button', name=re.compile('工资单'))
    hit.first.wait_for(timeout=10000)
    r.check('global search 工资单 lists the 薪酬管理 page the operator may open', hit.count() >= 1)
    hit.first.click(); pg.wait_for_timeout(1500)
    r.check('opening a result navigates to that route', '#payroll/payslips' in pg.url, pg.url)
    pg2 = br.page(); ui_login(pg2, 'ty000001'); ui_ready(pg2); settle(pg2)
    pg2.get_by_role('button', name=re.compile('查找功能与页面')).click()
    pg2.get_by_placeholder(re.compile('试试 工资')).fill('工资计算'); pg2.wait_for_timeout(800)
    r.check('staff search does not offer payroll administration pages', pg2.locator('dialog[open]').get_by_role('button', name=re.compile('工资计算')).count() == 0)
    pg.context.close(); pg2.context.close()


def f_ui_export(r, br):
    pg = br.page(accept_downloads=True); ui_login(pg, 'demo'); ui_ready(pg); go(pg, 'people')
    with pg.expect_download(timeout=30000) as dl:
        pg.get_by_role('button', name='导出Excel').click()
    path = r.dir / 'roster-export.xlsx'; dl.value.save_as(str(path))
    z = zipfile.ZipFile(path)
    rows = z.read('xl/worksheets/sheet1.xml').decode().count('<row')
    r.check('导出Excel downloads a real .xlsx named 人事花名册', dl.value.suggested_filename.endswith('.xlsx') and z.testzip() is None, dl.value.suggested_filename)
    r.check('the downloaded sheet has a header plus every visible person', rows == total('hr.workspace', 'demo') + 1, (rows, total('hr.workspace', 'demo')))
    pg.context.close()


def run_cmd(r, name, cmd, cwd, env_extra=None, timeout=900, ok_re=None):
    env = {**os.environ, **(env_extra or {})}
    p = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout)
    out = (p.stdout + p.stderr)
    r.save(re.sub(r'\W+', '_', name) + '.log', out)
    return p.returncode, out


def f_repo(r):
    rc, out = run_cmd(r, 'test:frontend', ['npm', 'run', 'test:frontend'], CODE)
    m = re.search(r'ℹ pass (\d+)', out); f = re.search(r'ℹ fail (\d+)', out)
    r.check("repo: npm run test:frontend (node:test unit suite) all green", rc == 0 and m and f and f.group(1) == '0', f'rc={rc} pass={m and m.group(1)} fail={f and f.group(1)}')
    rc, out = run_cmd(r, 'check:frontend', ['npm', 'run', 'check:frontend'], CODE)
    r.check('repo: npm run check:frontend (lint/type + vite build) passes', rc == 0, out[-300:])
    chrome = {'CHROME_BIN': CHROME} if CHROME else {}
    rc, out = run_cmd(r, 'test:frontend-ui', ['npm', 'run', 'test:frontend-ui'], CODE, chrome)
    r.check("repo: npm run test:frontend-ui (the repo's own Chrome smoke test) passes", rc == 0, out[-400:])
    if shutil.which('lsof'):
        rc, out = run_cmd(r, 'verify:docs', ['npm', 'run', 'verify:docs'], CODE)
        r.check('repo: npm run verify:docs passes', rc == 0, out[-300:])
    else:
        r.block('repo: npm run verify:docs', 'needs lsof (tools/backup.mjs refuses to run without it); lsof is not installed on this host')


def f_blocked(r):
    s, so = query('integration.sso.workspace', 'demo')
    r.block('enterprise SSO sign-in (企业微信/飞书/钉钉) end to end', f'needs a real identity provider tenant and client secret; the demo group has {so.get("total") if s == 200 else "?"} SSO profiles and no outbound network is allowed')
    r.block('e-sign provider round trip (合同电子签 live signing)', 'needs vendor credentials; TYHR_ESIGN_ALLOW_LIVE=0 in the isolated run, only synthetic esign records exist')
    r.block('notification / reminder delivery to a real channel (integration.notifications, integration.reminders)', 'needs a delivery webhook or messaging credential; none is configured and the network namespace has no outbound route')
    r.block('attendance device (打卡机) sync and 集成运行', 'needs a real device/vendor endpoint (integration.runtime); only the synthetic punch facts from the seed exist')
    r.block('bank payment / salary disbursement and tax filing', 'needs bank and tax-bureau access; the demo records real_bank_payments=0 by design and the repo forbids real external connections (AGENTS.md)')
    r.block('database backup and restore (tools/backup.mjs, restore.mjs)', 'needs lsof on the host and a quiesced database; neither is available here')


FEATURES = {
    'api-health': (f_api_health, False), 'api-seed': (f_api_seed, False), 'api-roles': (f_api_roles, False),
    'api-modules': (f_api_modules, False), 'api-export': (f_api_export, False), 'api-writes': (f_api_writes, False),
    'ui-auth': (f_ui_auth, True), 'ui-nav': (f_ui_nav, True), 'ui-routes-demo': (f_ui_routes_demo, True),
    'ui-routes-staff': (f_ui_routes_staff, True), 'ui-search': (f_ui_search, True), 'ui-scope': (f_ui_scope, True),
    'ui-export': (f_ui_export, True), 'ui-person': (f_ui_person, True),
    'repo': (f_repo, False), 'blocked': (f_blocked, False),
}


def main(argv):
    wanted = argv or list(FEATURES)
    unknown = [w for w in wanted if w not in FEATURES]
    if unknown:
        print(f'unknown feature(s): {unknown}; known: {list(FEATURES)}', file=sys.stderr)
        return 2
    br = Browser() if any(FEATURES[w][1] for w in wanted) else None
    ok = True
    try:
        for name in wanted:
            fn, needs_browser = FEATURES[name]
            r = Run(name)
            try:
                fn(r, br) if needs_browser else fn(r)
            except Exception as e:  # a crash is a failure, never a skip
                r.check(f'{name} ran to completion', False, f'{type(e).__name__}: {e}')
            ok = r.finish() and ok
    finally:
        if br:
            br.close()
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
