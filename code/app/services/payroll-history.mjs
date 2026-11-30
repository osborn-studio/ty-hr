import { id, bad, missing, q, paging, search } from './platform-core.mjs';
import { companyDescendants, ledgerDescendants } from './foundation.mjs';
import { payrollInternals } from './payroll-source.mjs';
import { totals as snapshotTotals } from './customer-payroll-engine.mjs';
import { amount, sum } from '../payroll-calculations.mjs';
import { writeXlsx, XLSX_CONTENT_TYPE } from '../xlsx-write.mjs';

const adapter = 'pseudonymized-historical-payroll-v1';
const totalNames = {
  income_total: '收入项目合计',
  deduction_total: '业务扣款合计',
  payable_gross: '应发',
  employee_contribution: '个人供款',
  employer_contribution: '雇主供款',
  net_pay: '实发',
};
const permittedView = new Set(['batches', 'rows']);
const personSearch = ['person_number', 'full_name', 'company_name'];
const hasAmounts = row => Object.keys(totalNames).some(key => typeof row?.totals?.[key] === 'string');

async function history(t, userId, input) {
  const group = id(input.group_id);
  const period = input.period || null;
  if (period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) bad('请选择有效工资月');
  const batch = input.batch_id ? id(input.batch_id) : null;
  const companies = input.company_id ? await companyDescendants(t, id(input.company_id)) : null;
  const ledgers = input.ledger_id ? await ledgerDescendants(t, id(input.ledger_id)) : null;
  const entries = await q(t, `
    SELECT r.id,r.group_id,r.company_id,r.person_id,r.employment_id,r.batch_id,
           b.label,b.period,b.currency,b.region_code,b.status,c.ledger_id,c.name company_name,
           p.full_name,p.person_number,r.validation,r.source_data,assignment.department_id
    FROM ty_payroll_batch b JOIN ty_payroll_row r ON r.batch_id=b.id AND r.group_id=b.group_id
    JOIN ty_company c ON c.id=r.company_id AND c.group_id=r.group_id
    JOIN ty_person p ON p.id=r.person_id AND p.group_id=r.group_id
    LEFT JOIN LATERAL (
      SELECT CASE WHEN count(DISTINCT a.department_id)=1 THEN min(a.department_id) END department_id
      FROM ty_position_assignment a
      WHERE a.employment_id=r.employment_id AND a.group_id=r.group_id AND a.company_id=r.company_id
        AND a.is_primary AND a.status<>'cancelled'
        AND a.valid_from < (b.period||'-01')::date + interval '1 month'
        AND (a.valid_to IS NULL OR a.valid_to > (b.period||'-01')::date)
    ) assignment ON true
    WHERE b.group_id=$1 AND b.kind='source_snapshot' AND b.status='confirmed'
      AND b.metadata->>'adapter'=$2 AND ($3::bigint IS NULL OR b.id=$3)
      AND ($4::text IS NULL OR b.period=$4)
    ORDER BY b.period DESC,b.id DESC,c.name,p.person_number,r.id`, [group, adapter, batch, period]);
  const visible = [];
  for (const raw of entries) {
    if ((companies && !companies.includes(String(raw.company_id))) ||
        (ledgers && !ledgers.includes(String(raw.ledger_id)))) continue;
    const summary = {
      id: raw.id, batch_id: raw.batch_id, label: raw.label, period: raw.period,
      currency: raw.currency, region_code: raw.region_code, status: raw.status,
      company_name: raw.company_name, full_name: raw.full_name, person_number: raw.person_number,
    };
    // Project the configured evidence only. Keep the raw snapshot and authorization scope private.
    const items = batch ? raw.source_data?.items : undefined;
    const payload = batch ? {
      ...summary,
      person_id: raw.person_id,
      items,
      totals: items ? snapshotTotals(items) : undefined,
      validation: { ok: raw.validation?.ok, differences: raw.validation?.differences },
      inputs: raw.source_data?.inputs,
      reference_totals: raw.source_data?.reference_totals,
    } : summary;
    const projected = await payrollInternals.project(t, userId, 'payroll_slips_read_all', raw, payload);
    if (!projected?.id || !projected.batch_id) continue;
    if (!await payrollInternals.project(t, userId, 'payroll_run', raw, { id: raw.id })) continue;
    visible.push({ scope: raw, row: projected });
  }
  return visible;
}

async function exportableRows(t, userId, entries, term, firstOnly = false) {
  const matches = new Set(search(entries.map(entry => entry.row), term, personSearch));
  const result = [];
  for (const { scope, row } of entries) {
    if (!matches.has(row) || !hasAmounts(row)) continue;
    const projected = await payrollInternals.project(t, userId, 'payroll_slips_read_all', scope, row, 'export');
    if (!projected?.id || !projected.batch_id || !hasAmounts(projected)) continue;
    result.push(projected);
    if (firstOnly) break;
  }
  return result;
}

function batchMetadata(row) {
  const { batch_id: id, label, period, currency, region_code, status } = row;
  return { id, label, period, currency, region_code, status };
}

function totalsFor(rows) {
  return Object.fromEntries(Object.keys(totalNames).flatMap(key => {
    const values = rows.map(row => row.totals?.[key]);
    return values.length && values.every(value => typeof value === 'string')
      ? [[key, amount(sum(values))]]
      : [];
  }));
}

export async function historyWorkspace(t, { userId, input }) {
  if (!permittedView.has(input.view)) bad('历史工资查询范围无效');
  if (input.view === 'rows' && !input.batch_id) bad('请选择历史工资批次');
  const entries = await history(t, userId, input);
  const rows = entries.map(entry => entry.row);
  if (input.view === 'batches') {
    const batches = new Map();
    for (const row of rows) {
      const key = String(row.batch_id);
      if (!batches.has(key)) batches.set(key, { ...batchMetadata(row), row_count: 0 });
      batches.get(key).row_count++;
    }
    return paging(search([...batches.values()], input.q, ['label', 'period', 'currency']), input);
  }
  if (!rows.length) missing();
  const filteredRows = search(rows, input.q, personSearch);
  const canExport = (await exportableRows(t, userId, entries, input.q, true)).length > 0;
  return {
    ...paging(filteredRows, input), batch: batchMetadata(rows[0]), summary: totalsFor(rows), can_export: canExport,
  };
}

export async function exportHistory(t, { userId, input }) {
  if (!input.batch_id) bad('请选择历史工资批次');
  const entries = await history(t, userId, input);
  const rows = await exportableRows(t, userId, entries, input.q);
  if (!rows.length) missing();
  const columns = [
    ['period', '工资月'], ['currency', '币种'], ['company_name', '发薪公司'], ['person_number', '永久编号'], ['full_name', '姓名'],
    ...Object.entries(totalNames), ['item_code', '工资项编码'], ['item_name', '工资项目'], ['item_amount', '项目金额'], ['source_cell', '来源单元格'],
  ].map(([key, label]) => ({ key, label }));
  const values = rows.flatMap(({ items, totals, ...record }) => {
    const header = { ...record, ...totals };
    return [header, ...(items || []).map(item => ({
      ...record, item_code: item.code, item_name: item.name, item_amount: item.amount, source_cell: item.source_cell,
    }))];
  });
  return {
    filename: `工资历史核对-${id(input.batch_id)}.xlsx`,
    mime: XLSX_CONTENT_TYPE,
    content_base64: writeXlsx({ sheetName: '工资历史核对', columns, rows: values }).toString('base64'),
    row_count: rows.length,
  };
}
