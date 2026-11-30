// Opt-in reproducible demonstration. Every business record is defined here.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, withTx } from '../app/db.mjs';
import { createApp } from '../app/server.mjs';
import { assertCloudMigrations } from '../app/cloud-server.mjs';
import { hashPassword } from '../app/services/auth.mjs';
import * as historical from '../app/services/customer-payroll.mjs';
import { totals } from '../app/services/customer-payroll-engine.mjs';
import { historyWorkspace, exportHistory } from '../app/services/payroll-history.mjs';
import { dispatchCommand, queryWorkspace } from '../app/services/advanced-time-v2.mjs';

const database = 'tyhr_showcase_20261201';
const version = 'HK-PAYROLL-SHOWCASE-V1';
const port = 18915;
const periods = ['2026-09', '2026-10'];
const stores = [['WC', '大富烤肉·湾仔店'], ['QB', '大富烤肉·鲗鱼涌店']];
const roles = ['楼面领班', '店长', '店员', '热厨', '备料员', '收银员'];
const staff = [
  ['许照宁', 0, [['WC', '2026-08-17', '2026-09-30'], ['QB', '2026-10-01']]],
  ['梁沛言', 1, [['WC', '2026-07-03']]],
  ['何栩澄', 2, [['WC', '2026-09-12']]],
  ['周子檀', 3, [['WC', '2026-08-19']]],
  ['岑亦欢', 4, [['WC', '2026-08-23', '2026-10-21']]],
  ['邱远珩', 1, [['QB', '2026-06-17']]],
  ['沈知榆', 2, [['QB', '2026-09-02']]],
  ['程昱笙', 3, [['QB', '2026-09-07']]],
  ['邓楚晴', 5, [['QB', '2026-10-12']]],
];
const shiftTypes = [
  ['SHOW-MID', '午市班', '#3B73C7'], ['SHOW-PM', '晚市班', '#8E69B3'],
  ['SHOW-OT', '加班', '#BB8531'], ['SHOW-LEAVE', '带薪假', '#2D8679'],
];
const q = async (t, sql, params = []) => (await t.query(sql, params)).rows;
const one = async (t, sql, params) => (await q(t, sql, params))[0];
const same = (a, b) => String(a) === String(b);
const number = index => 'SHOWHK' + String(index + 1).padStart(3, '0');

async function createActors(t, groupId, credentials) {
  await t.query("SELECT setval(pg_get_serial_sequence('sys_data_scope','id'),max(id),true) FROM sys_data_scope");
  const actors = [];
  for (const { login, label, password, profile, roleCode } of credentials) {
    const role = await one(t, 'SELECT id FROM sys_role WHERE code=$1 AND is_active', [roleCode]);
    assert(role, `缺少演示角色 ${roleCode}`);
    const actor = await one(t, 'INSERT INTO sys_account(login,display_name) VALUES($1,$2) RETURNING id', [login, label]);
    const scope = await one(t, "INSERT INTO sys_data_scope(name,combinator) VALUES($1,'intersection') RETURNING id", [version + '-' + login]);
    await t.query(`INSERT INTO sys_user_role(user_id,role_id,data_scope_id,effective_from,grant_kind,grant_reason)
      VALUES($1,$2,$3,'2020-01-01','ROLE','专用本机演示')`, [actor.id, role.id, scope.id]);
    await t.query(`INSERT INTO ty_test_account_profile(account_id,group_id,profile_code,seed_version)
      VALUES($1,$2,$3,$4)`, [actor.id, groupId, profile, version]);
    await t.query(`INSERT INTO ty_access_grant(account_id,group_id,can_read,can_write,valid_from)
      VALUES($1,$2,true,true,'2020-01-01')`, [actor.id, groupId]);
    await t.query('SELECT fn_credential_set($1,$2)', [actor.id, hashPassword(password)]);
    actors.push(actor.id);
  }
  return actors;
}

async function createDirectory(t) {
  const { id: groupId } = await one(t, 'INSERT INTO ty_group(code,name) VALUES($1,$2) RETURNING id', [version, '天意集团']);
  const { id: groupLedger } = await one(t, `INSERT INTO ty_ledger(group_id,code,name,scope_mode,region_code,currency_code)
    VALUES($1,'SHOW-GROUP','天意集团帐套','group','CN','CNY') RETURNING id`, [groupId]);
  const { id: parent } = await one(t, `INSERT INTO ty_company(group_id,ledger_id,code,name,company_kind,org_level)
    VALUES($1,$2,'SHOW-HEAD','天意集团总部','headquarters','group') RETURNING id`, [groupId, groupLedger]);
  const { id: brand } = await one(t, `INSERT INTO ty_brand(group_id,code,name,region_code,currency_code)
    VALUES($1,'SHOW-HK','大富烤肉','HK','HKD') RETURNING id`, [groupId]);
  const { id: ledger } = await one(t, `INSERT INTO ty_ledger(group_id,brand_id,code,name,scope_mode,region_code,currency_code,parent_ledger_id)
    VALUES($1,$2,'SHOW-HK','大富烤肉香港帐套','brand','HK','HKD',$3) RETURNING id`, [groupId, brand, groupLedger]);
  const { id: brandCompany } = await one(t, `INSERT INTO ty_company(group_id,ledger_id,brand_id,parent_company_id,code,name,company_kind,org_level)
    VALUES($1,$2,$3,$4,'SHOW-HK','大富烤肉香港公司','headquarters','brand') RETURNING id`, [groupId, ledger, brand, parent]);
  const jobs = [];
  for (const [index, name] of roles.entries()) jobs.push(await one(t, 'INSERT INTO ty_job(group_id,code,name) VALUES($1,$2,$3) RETURNING *', [groupId, 'SHOW-ROLE-' + index, name]));
  const companies = new Map();
  for (const [key, name] of stores) {
    const { id: id } = await one(t, `INSERT INTO ty_company(group_id,ledger_id,brand_id,parent_company_id,code,name,company_kind,org_level)
      VALUES($1,$2,$3,$4,$5,$6,'store','store') RETURNING id`, [groupId, ledger, brand, brandCompany, 'SHOW-' + key, name]);
    const { id: departmentId } = await one(t, "INSERT INTO ty_department(company_id,code,name) VALUES($1,'OPS','门店运营') RETURNING id", [id]);
    const positions = [];
    for (const job of jobs) positions.push((await one(t, `INSERT INTO ty_company_position(group_id,company_id,department_id,job_id,code,name)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING id`, [groupId, id, departmentId, job.id, job.code, job.name])).id);
    companies.set(key, { id, name, departmentId, positions });
  }
  const relations = [];
  for (const [index, [name, jobIndex, employments]] of staff.entries()) {
    const personNumber = number(index);
    const { id: personId } = await one(t, 'SELECT fn_ty_create_person($1,$2,$3,NULL) AS id', [groupId, personNumber, name]);
    for (const [companyCode, hireDate, leaveDate = null] of employments) {
      const company = companies.get(companyCode);
      const { id: employmentId } = await one(t, `INSERT INTO ty_employment(group_id,person_id,company_id,employment_type,hire_date,leave_date,status)
        VALUES($1,$2,$3,'full_time',$4,$5,$6) RETURNING id`, [groupId, personId, company.id, hireDate, leaveDate, leaveDate ? 'ended' : 'active']);
      await t.query(`INSERT INTO ty_position_assignment(group_id,company_id,employment_id,department_id,position_id,valid_from,valid_to,status)
        VALUES($1,$2,$3,$4,$5,$6,$7::date + 1,$8)`, [groupId, company.id, employmentId, company.departmentId, company.positions[jobIndex], hireDate, leaveDate, leaveDate ? 'ended' : 'active']);
      relations.push({ personId, personNumber, name, company, employmentId, hireDate, leaveDate, index, jobIndex });
    }
  }
  return { groupId, relations };
}

function dateList(period) {
  const [year, month] = period.split('-').map(Number);
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: days }, (_, i) => period + '-' + String(i + 1).padStart(2, '0'));
}

async function addAttendance(t, groupId, relations, actors, period) {
  const [writer, reviewer] = actors;
  const label = Number(period.slice(-2)) + '月';
  const { id: baseId } = await one(t, `INSERT INTO ty_roster_period(group_id,period,label,synthetic_version,created_by)
    VALUES($1,$2,$3,$4,$5) RETURNING id`, [groupId, period + '-01', label + '门店班表', version, writer]);
  const cases = { days: 0, segments: 0, punches: 0, corrections: 0 };
  for (const relation of relations) {
    const { index, company, personId, employmentId, hireDate, leaveDate } = relation;
    for (const date of dateList(period)) {
      if (date < hireDate || (leaveDate && date > leaveDate)) continue;
      const day = Number(date.slice(-2));
      const demoDay = index === 0 && date === '2026-10-08';
      const rest = !demoDay && (day + index) % 7 >= 5;
      const leave = !rest && !demoDay && day === 15 && index % 2 === 1;
      const split = demoDay || (!rest && !leave && (day + index) % 9 === 0);
      const segments = rest ? [] : leave ? [['SHOW-LEAVE','11:00','19:00']] : split ? [['SHOW-MID','11:00','14:00'],['SHOW-PM','17:00','22:00']] : [['SHOW-MID','11:00','19:00']];
      if (!rest && !leave && day === 21) segments.push(['SHOW-OT', '22:15', '23:15']);
      const { id: dayId } = await one(t, `INSERT INTO ty_roster_day(period_id,person_id,employment_id,home_company_id,work_date,day_kind,calendar_note)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [baseId, personId, employmentId, company.id, date, rest ? 'rest' : leave ? 'annual_leave' : 'work', '天意集团业务演示']);
      cases.days++;
      for (const [i, [code, start, end]] of segments.entries()) {
        const startAt = date + ' ' + start, endAt = date + ' ' + end;
        const { id: segmentId } = await one(t, `INSERT INTO ty_roster_segment(day_id,segment_no,shift_code,work_company_id,department_id,start_at,end_at,overtime,leave_kind)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [dayId, i + 1, code, company.id, company.departmentId, startAt, endAt, code === 'SHOW-OT', leave ? 'annual_leave' : null]);
        cases.segments++;
        if (leave) continue;
        const corrected = demoDay && i === 1;
        const punchedIn = demoDay && i === 0 ? date + ' 11:08' : startAt;
        for (const [direction, punchedAt] of corrected ? [['in', punchedIn]] : [['in', punchedIn], ['out', endAt]]) {
          await t.query(`INSERT INTO ty_time_punch(segment_id,direction,punched_at,source,source_ref)
            VALUES($1,$2,$3,'synthetic',$4)`, [segmentId, direction, punchedAt, version + ':' + segmentId + ':' + direction]);
          cases.punches++;
        }
        if (corrected) {
          await t.query(`INSERT INTO ty_time_correction(segment_id,direction,corrected_at,reason,reviewed_by)
            VALUES($1,'out',$2,'值班交接确认晚市下班为22:00，复核补卡',$3)`, [segmentId, endAt, reviewer]);
          cases.corrections++;
        }
      }
    }
  }
  await t.query("UPDATE ty_roster_period SET status='closed',closed_at=clock_timestamp(),closed_by=$2 WHERE id=$1", [baseId, reviewer]);
  const run = (action, args, actor) => dispatchCommand(t, { operation: 'time.' + action, operationId: version + ':' + period + ':' + action, userId: actor, input: { group_id: groupId, period, ...args } });
  const plan = (await run('plan.create', { source_period_id: baseId, label: label + ' · 门店正式班表' }, writer)).plan;
  await run('plan.publish', {id: plan.id, expected_revision: plan.revision, reason: '门店班表已核准' }, reviewer);
  const report = (await run('report.create', { source_plan_id: plan.id, label: label + ' · 考勤核定' }, writer)).report_version;
  await run('report.confirm', { id: report.id, expected_revision: report.revision, reason: '核对日明细、补卡和假期后确认' }, reviewer);
  return { planId: plan.id, reportId: report.id, ...cases };
}

function makePayrollRow(relation, period, work) {
  const { personNumber, name, personId, company, employmentId, index, jobIndex } = relation;
  const basic = (jobIndex === 1 ? 21600 : 14200) + index * 330;
  const ot = Number(work.overtime) / 60 * 82;
  const meal = Number(work.workdays) * 32;
  const incentive = index === 0 ? (period === '2026-10' ? 880 : 650) : 280 + 40 * index;
  const lateness = Number(work.late) * 2;
  const gross = basic + ot + meal + incentive - lateness;
  const mpf = Math.min(1500, gross * 0.05);
  const items = [
    ['BASE', '基本工资', 'earning', basic], ['OVERTIME', '加班工资', 'earning', ot],
    ['MEAL', '餐费补贴', 'earning', meal], ['INCENTIVE', '门店绩效奖金', 'earning', incentive],
    ['LATE', '迟到扣项', 'deduction', lateness], ['MPF_EE', '雇员 MPF', 'employee_contribution', mpf],
    ['MPF_ER', '雇主 MPF', 'employer_contribution', mpf],
  ].map(([code, label, kind, amount], i) => ({ code, name: label, kind, amount: amount.toFixed(2), source_cell: String.fromCharCode(69 + i) + (index + 2) }));
  const { employer_cost, ...sourceTotals } = totals(items);
  return {
    source_key: period + '-' + personNumber, source_person_number: personNumber, source_person_name: name,
    source_company_name: company.name, source_period: period, person_id: personId, employment_id: employmentId, company_id: company.id,
    items, source_totals: sourceTotals,
    inputs: { worked_hours: (Number(work.worked) / 60).toFixed(2), overtime_hours: (Number(work.overtime) / 60).toFixed(2), worked_days: String(work.workdays), employment_type: '全职' },
    reference_totals: { source_total_income: sourceTotals.income_total, source_total_income_cell: 'L' + (index + 2), source_net_pay_cell: 'M' + (index + 2) },
  };
}

async function addBatch(t, groupId, relations, actors, period, reportId) {
  const [writer, reviewer] = actors;
  const totalsByEmployment = await q(t, `SELECT employment_id,sum(worked_minutes)::int worked,sum(overtime_minutes)::int overtime,
      sum(late_minutes)::int late,count(*) FILTER (WHERE worked_minutes>0)::int workdays
    FROM ty_time_report_line WHERE report_id=$1 AND receiving_store_only=false
    GROUP BY employment_id HAVING count(worked_minutes)>0`, [reportId]);
  const rows = totalsByEmployment.map(work => makePayrollRow(relations.find(rel => same(rel.employmentId, work.employment_id)), period, work));
  assert(rows.some(row => row.source_person_number === number(0)), '演示员工须在两期都有工资记录');
  const { batch } = await historical.createBatch(t, { userId: writer, input: {
    group_id: groupId, currency: 'HKD', region_code: 'HK', period, label: Number(period.slice(-2)) + '月 · 香港门店工资核对', rows,
    metadata: { adapter: 'pseudonymized-historical-payroll-v1', filename: period + ' 香港门店演示工资表' },
  } });
  const verified = await historical.validateBatch(t, { userId: reviewer, batchId: batch.id });
  assert.equal(verified.ok, true, '工资项目与应发、供款及实发必须通过系统复算');
  await historical.confirmBatch(t, { userId: reviewer, batchId: batch.id });
  const workspace = await historyWorkspace(t, { userId: writer, input: { group_id: groupId, batch_id: batch.id, view: 'rows' } });
  const sheets = await exportHistory(t, { userId: writer, input: { group_id: groupId, batch_id: batch.id, q: number(0) } });
  assert(workspace.can_export && workspace.rows.length > 0 && sheets.row_count === 1 && sheets.content_base64, '工资核对及单人导出须走正式接口');
  const monthly = await queryWorkspace(t, { userId: writer, input: { group_id: groupId, period, view: 'monthly', report_version_id: reportId, q: number(0) } });
  assert(monthly.rows.some(row => row.person_number === number(0)), '月报应能按员工编号查询');
  return { batchId: batch.id, payrollRows: rows.length, itemCount: rows.reduce((total, row) => total + row.items.length, 0) };
}

if (process.argv.length !== 4 || process.argv[2] !== '--confirm-synthetic') throw new Error('使用 --confirm-synthetic <本机运行资料目录> 启动全合成演示');
const target = new URL(process.env.DATABASE_URL || 'http://invalid');
if (target.protocol !== 'postgresql:' && target.protocol !== 'postgres:') throw new Error('须提供本机 PostgreSQL 连接');
if (!['127.0.0.1', 'localhost'].includes(target.hostname) || target.pathname !== '/' + database || target.search || target.hash)
  throw new Error('仅允许无连接参数的本机专用演示数据库 ' + database);
const out = resolve(process.argv[3]);
await mkdir(out, { recursive: true, mode: 0o700 });
for (const filename of ['accounts.private.json', 'runtime.private.json', 'fixture-receipt.json']) {
  const exists = await lstat(resolve(out, filename)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (exists) throw new Error('输出目录已有演示资料，请保留目录并使用已有服务');
}
delete process.env.CONTROL_URL;
delete process.env.PGLITE_DATA_DIR;
process.env.DATABASE_URL = target.href;
const maintenance = new URL(target);
maintenance.pathname = '/postgres';
const admin = await createDb({ url: maintenance.href });
try {
  const existing = await one(admin, 'SELECT 1 FROM pg_database WHERE datname=$1', [database]);
  if (!existing) await admin.query('CREATE DATABASE ' + database);
} finally {
  await admin.close();
}
const existingDb = await createDb({ url: target.href });
try {
  const { relation } = await one(existingDb, "SELECT to_regclass('public.ty_group') relation");
  if (relation && await one(existingDb, 'SELECT id FROM ty_group LIMIT 1'))
    throw new Error('专用演示库已有数据，保持原状并直接启动服务');
} finally {
  await existingDb.close();
}
const app = await createApp({ skipDemoSeed: true });
try {
  await assertCloudMigrations(app.db);
  const credentials = [
    ['show_hr', '集团人事 · 演示经办', 'group_hr_director', 'ty_group_hr_director'],
    ['show_review', '集团人事 · 演示复核', 'group_hr_director', 'ty_group_hr_director'],
    ['demo', '全权限演示', 'demo', 'admin'],
  ].map(([login, label, profile, roleCode]) => ({ login, label, profile, roleCode, password: randomBytes(15).toString('base64url') + 'A7!' }));
  const receipt = await withTx(app.db, async t => {
    await t.query('LOCK TABLE ty_group IN EXCLUSIVE MODE');
    assert.equal((await one(t, 'SELECT count(*)::int n FROM ty_group')).n, 0, '专用演示库已有数据，保持原状并直接启动服务');
    const { groupId, relations } = await createDirectory(t);
    const actors = await createActors(t, groupId, credentials);
    for (const [code, name, color] of shiftTypes) await t.query(`INSERT INTO ty_shift_definition(group_id,code,name,color,description,updated_by)
      VALUES($1,$2,$3,$4,'门店业务演示',$5)`, [groupId, code, name, color, actors[0]]);
    const results = [];
    for (const period of periods) {
      const attendance = await addAttendance(t, groupId, relations, actors, period);
      const payroll = await addBatch(t, groupId, relations, actors, period, attendance.reportId);
      results.push({ period, ...attendance, ...payroll });
    }
    await t.query("INSERT INTO ty_audit(actor_id,action,entity_kind,entity_id,after_data) VALUES($1,'seed','payroll_showcase',$2,$3::jsonb)",
      [actors[0], groupId, JSON.stringify({ version, synthetic_only: true })]);
    return { version, groupId, people: staff.length, employments: relations.length, synthetic_only: true, results };
  });
  const save = (filename, value) => writeFile(resolve(out, filename), JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  await save('accounts.private.json', { host: '127.0.0.1', port, accounts: credentials.map(({login, label, password}) => ({ login, label, password })) });
  await save('runtime.private.json', { database_url: target.href, database, port, host: '127.0.0.1', code_dir: fileURLToPath(new URL('..', import.meta.url)) });
  await save('fixture-receipt.json', receipt);
  console.log(JSON.stringify(receipt));
} finally {
  await app.db.close();
}
