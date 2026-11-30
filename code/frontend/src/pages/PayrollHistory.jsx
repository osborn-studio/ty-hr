import React, { useState } from 'react';
import { BusinessTable, saveBase64 } from '../components/BusinessShared.jsx';
import { Badge, Button, DataTable, EmptyState, Modal, Notice, PageHeading, Stat, Tabs, useRemote } from '../components/UI.jsx';
import { canPeople } from '../domain.mjs';
import { list, moneyText, payrollQuery } from '../payroll-model.mjs';
import './PayrollWorkbench.css';

const totals = [
  ['income_total', '收入合计'],
  ['deduction_total', '扣项合计'],
  ['employee_contribution', '个人供款'],
  ['employer_contribution', '雇主供款'],
  ['payable_gross', '应发工资'],
  ['net_pay', '实发工资'],
];
const amountLabel = Object.fromEntries(totals);
const evidenceLabels = {
  worked_hours: '工作小时', overtime_hours: '加班小时', employment_type: '用工类型',
  salary_rate: '原表工资标准', employed_days: '在职天数', worked_days: '工作天数',
  age: '原表核算年龄', daily_rate: '日薪标准', paid_rest_days: '有薪休息日',
  statutory_holiday_days: '法定假日', annual_leave_days: '年假天数',
  birthday_leave_days: '生日假天数', bereavement_days: '丧假天数', marriage_days: '婚假天数',
  child_leave_days: '育儿假天数', exam_leave_days: '考试假天数', paid_sick_days: '有薪病假天数',
  injury_days: '工伤假天数', maternity_days: '产假天数', paternity_days: '侍产假天数',
  unpaid_holiday_days: '无薪假日天数', unpaid_leave_days: '无薪假天数', annual_leave_balance: '年假余额',
  full_pay_days: '全薪计薪天数', eighty_percent_days: '八成薪计薪天数', period_days: '计薪周期天数',
  input_attendance: '全勤项录入值', input_housing: '住房项录入值', input_transport: '交通项录入值',
  input_position: '岗位项录入值', input_multi_store: '跨店项录入值', input_probation: '试用期项录入值',
  input_newcomer: '新人项录入值', input_seasonal: '季节项录入值', input_family_bonus: '家庭奖励录入值',
  input_special: '特别项录入值', input_statutory_holiday: '法定假日项录入值',
  input_annual_leave: '年假项录入值', input_adjustment: '调整项录入值',
  input_sick_deduction: '病假扣项录入值', input_injury_deduction: '工伤扣项录入值',
  input_maternity_deduction: '产假扣项录入值', input_paternity_deduction: '侍产假扣项录入值',
  input_unpaid_deduction: '无薪假扣项录入值', input_adjustment_deduction: '扣款调整录入值',
  input_notice_pay: '代通知金录入值', input_severance: '遣散费录入值',
  input_long_service: '长期服务金录入值', input_settlement: '结算项录入值',
  mpf_relevant_income: '强积金有关入息', source_total_income: '原表收入合计',
  source_relevant_income: '原表有关入息', source_total_deduction: '原表扣项合计',
  source_total_income_cell: '收入合计单元格', source_relevant_income_cell: '有关入息单元格',
  source_total_deduction_cell: '扣项合计单元格', source_net_pay_cell: '实发单元格',
};
const regionName = { CN: '中国内地', HK: '中国香港' };
const itemKind = {
  earning: '收入', deduction: '扣项', employee_contribution: '个人供款',
  employer_contribution: '雇主供款', reference: '参考项', total: '合计',
};
const detailTabs = [
  { id: 'items', label: '工资项目' },
  { id: 'validation', label: '核对差异' },
  { id: 'source', label: '原表依据' },
];
const periodText = value => String(value || '').slice(0, 7);
const query = (api, endpoint, body, signal) =>
  api.request('/api/v2/query/payroll.history.' + endpoint, { method: 'POST', body, signal });

function ValidationStatus({ validation }) {
  if (validation?.ok === true) return <Badge tone="success">核对一致</Badge>;
  if (validation?.ok === false) return <Badge tone="warning">有差异</Badge>;
  return <Badge>未核对</Badge>;
}

function HistorySummary({ values, currency }) {
  const fields = totals.filter(([key]) => values?.[key] != null);
  if (!fields.length) return null;
  return <div className="payroll-batch-totals" aria-label="工资核对汇总">
    {fields.map(([key, label]) => <Stat key={key} title={label} value={moneyText(values[key])} unit={currency}/>)}
  </div>;
}

function displayEvidence(value) {
  if (value === true) return '是';
  if (value === false) return '否';
  if (value === '' || value == null) return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function EvidenceTable({ title, values }) {
  const rows = Object.entries(values || {}).map(([field, value]) => ({
    id: field, label: evidenceLabels[field] || amountLabel[field] || field, value: displayEvidence(value),
  }));
  if (!rows.length) return null;
  return <>
    <h3>{title}</h3>
    <DataTable rows={rows} columns={[
      { key: 'label', title: '字段' }, { key: 'value', title: '记录值' },
    ]} searchable={false}/>
  </>;
}

function HistoryDetail({ row, currency, onClose, openPerson }) {
  const [tab, setTab] = useState('items');
  const differences = list(row.validation?.differences);
  return <Modal wide title={row.full_name || '历史工资明细'} onClose={onClose}>
    <div className="row-actions">
      {[row.person_number, row.company_name, currency].filter(Boolean).join(' · ')}
      <ValidationStatus validation={row.validation}/>
      {row.person_id && openPerson && <Button onClick={() => openPerson(row.person_id)}>查看员工全貌</Button>}
    </div>
    <HistorySummary values={row.totals} currency={currency}/>
    <Tabs label="历史工资明细分区" items={detailTabs} value={tab} onChange={setTab}/>
    {tab === 'items' && <DataTable rows={list(row.items)} columns={[
      { key: 'name', title: '工资项目' }, { key: 'code', title: '编号' },
      { key: 'kind', title: '性质', render: item => itemKind[item.kind] || item.kind || '—' },
      { key: 'amount', title: '金额', numeric: true, render: item => moneyText(item.amount) },
      { key: 'source_cell', title: '原表单元格' },
    ]} searchable={false}/>}
    {tab === 'validation' && (differences.length ? <DataTable rows={differences} columns={[
      { key: 'code', title: '核对项目', render: item => amountLabel[item.code] || item.code },
      { key: 'source_amount', title: '原表', numeric: true, render: item => moneyText(item.source_amount) },
      { key: 'calculated_amount', title: '复算', numeric: true, render: item => moneyText(item.calculated_amount) },
      { key: 'difference', title: '差异', numeric: true, render: item => moneyText(item.difference) },
    ]} searchable={false}/> : <EmptyState title={row.validation?.ok === true ? '已核对项目一致' : '暂无逐项差异记录'}/>)}
    {tab === 'source' && (Object.keys(row.inputs || {}).length || Object.keys(row.reference_totals || {}).length ? <>
      <EvidenceTable title="原表输入" values={row.inputs}/>
      <EvidenceTable title="原表合计" values={row.reference_totals}/>
    </> : <EmptyState title="暂无可查看的原表依据"/>)}
  </Modal>;
}

function HistoryTable({ api, scope, batch, onOpen, openPerson }) {
  const [month, setMonth] = useState('');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [detail, setDetail] = useState(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const input = payrollQuery(scope, {
    view: batch ? 'rows' : 'batches',
    batch_id: batch?.id, period: batch ? periodText(batch.period) : month,
    q, page, page_size: pageSize,
  });
  const state = useRemote(signal => query(api, 'workspace', input, signal), JSON.stringify(input));
  const meta = state.data?.batch ?? batch;

  async function download() {
    setDownloadError('');
    setDownloading(true);
    try {
      const exportScope = payrollQuery(scope, { batch_id: batch.id, period: periodText(batch.period), q });
      const result = await query(api, 'export', exportScope);
      saveBase64(result);
    } catch (error) {
      setDownloadError(error.message);
    } finally {
      setDownloading(false);
    }
  }

  const columns = batch ? [
    { key: 'name', title: '人员', render: row => <button className="stacked-link" onClick={() => setDetail(row)}>
      <b>{row.full_name || '工资明细'}</b><small>{row.person_number || '—'}</small>
    </button> },
    { key: 'company_name', title: '单位 / 门店' },
    { key: 'payable_gross', title: '应发工资', numeric: true, render: row => moneyText(row.totals?.payable_gross) },
    { key: 'employee_contribution', title: '个人供款', numeric: true, render: row => moneyText(row.totals?.employee_contribution) },
    { key: 'deduction_total', title: '扣项合计', numeric: true, render: row => moneyText(row.totals?.deduction_total) },
    { key: 'net_pay', title: '实发工资', numeric: true, render: row => moneyText(row.totals?.net_pay) },
    { key: 'validation', title: '核对结果', render: row => <ValidationStatus validation={row.validation}/> },
  ] : [
    { key: 'label', title: '历史批次', render: row => <button className="text-link" onClick={() => onOpen(row)}>
      {row.label || '历史工资批次'}
    </button> },
    { key: 'period', title: '工资月', render: row => periodText(row.period) || '—' },
    { key: 'region_code', title: '地区', render: row => regionName[row.region_code] || row.region_code || '—' },
    { key: 'currency', title: '币种' },
    { key: 'row_count', title: '记录数', numeric: true },
    { key: 'actions', title: '操作', render: row => <Button onClick={() => onOpen(row)}>查看核对</Button> },
  ];

  return <>
    {batch && <section className="panel payroll-batch-overview">
      <div className="payroll-batch-heading">
        <h2>{meta.label || '历史批次'}</h2>
        <Badge>历史快照</Badge>
      </div>
      <div className="row-actions">
        {[periodText(meta.period), regionName[meta.region_code] || meta.region_code, meta.currency].filter(Boolean).join(' · ')}
        {state.data?.can_export === true && <Button busy={downloading} onClick={download}>{q ? '导出查询结果' : '导出本批历史工资'}</Button>}
      </div>
      {downloadError && <Notice tone="danger">{downloadError}</Notice>}
      <HistorySummary values={state.data?.summary} currency={meta.currency}/>
    </section>}
    <section className="panel payroll-workbench">
      <form className="payroll-filters" onSubmit={event => { event.preventDefault(); setQ(search.trim()); setPage(1); }}>
        {!batch && <label>工资月<input aria-label="历史工资月" type="month" value={month}
          onChange={event => { setMonth(event.target.value); setPage(1); }}/></label>}
        <label>搜索<input type="search" aria-label={batch ? '搜索批次人员' : '搜索历史批次'}
          placeholder={batch ? '姓名或永久编号' : '历史批次名称'} value={search}
          onChange={event => setSearch(event.target.value)}/></label>
        <Button type="submit">查询</Button>
        <Button onClick={state.reload}>刷新</Button>
      </form>
      <BusinessTable state={state} columns={columns} page={page} pageSize={pageSize} setPage={setPage} setPageSize={setPageSize}/>
    </section>
    {detail && <HistoryDetail row={detail} currency={meta.currency} onClose={() => setDetail(null)} openPerson={openPerson}/>}
  </>;
}

export default function PayrollHistory({ api, go, scope, session }) {
  const [batch, setBatch] = useState(null);
  const openPerson = canPeople(session?.capabilities) ? id => go(`people/detail/${id}`) : undefined;
  return <>
    <PageHeading eyebrow="PAYROLL" title="历史工资核对"
      description="查阅已确认的历史工资快照、原表依据和复算差异。新批次从工资计算办理。"
      actions={batch ? <Button onClick={() => setBatch(null)}>返回历史批次</Button> :
        <Button onClick={() => go('payroll')}>进入工资计算</Button>}/>
    <HistoryTable key={batch?.id ?? 'batches'} api={api} scope={scope} batch={batch} onOpen={setBatch} openPerson={openPerson}/>
  </>;
}
