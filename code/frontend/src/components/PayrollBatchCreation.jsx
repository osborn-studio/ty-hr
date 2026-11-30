import React, { useState } from 'react';
import { Button, ErrorState, Modal, Notice, useRemote } from './UI.jsx';
import { PrivateCommandFeedback } from './BusinessShared.jsx';
import PayrollPicker from './PayrollPicker.jsx';
import { PAYROLL_SYSTEMS, list, payrollQuery } from '../payroll-model.mjs';

const workspace = '/api/v2/query/payroll.native.workspace';
const subjectFields = [
  ['actual_employer_key', '实际雇主'],
  ['pay_subject_key', '发薪主体'],
  ['tax_subject_key', '报税主体'],
  ['contribution_subject_key', '社保或供款主体'],
];

export default function PayrollBatchCreation({ api, scope, commands, onClose, onCreated, initial }) {
  const [company, setCompany] = useState(initial?.company_id || scope.company_id || '');
  const [system, setSystem] = useState(PAYROLL_SYSTEMS.some(([id]) => id === initial?.system) ? initial.system : 'CN_PAYROLL');
  const [period, setPeriod] = useState(/^\d{4}-(0[1-9]|1[0-2])$/.test(initial?.period || '') ? initial.period : '');
  const [name, setName] = useState('');
  const [kind, setKind] = useState('regular');
  const [relation, setRelation] = useState(null);
  const [book, setBook] = useState(null);
  const companiesQuery = payrollQuery(scope, { view: 'companies', page: 1, page_size: 200 });
  const companies = useRemote(signal => api.request(workspace, {
    method: 'POST', body: companiesQuery, signal,
  }), JSON.stringify(companiesQuery));
  const companyRows = list(companies.data?.rows);
  const hasCompany = companyRows.some(row => String(row.id) === String(company));
  const domainsReady = hasCompany && Boolean(period);
  const optionScope = { group_id: scope.group_id, company_id: company, period };
  const optionKey = [company, system, period].join(':');

  function changeScope(set, value) {
    set(value);
    setRelation(null);
    setBook(null);
    commands.clearError();
  }

  async function submit(event) {
    event.preventDefault();
    if (!domainsReady || !relation || !book) return;
    const result = await commands.run('payroll.native.batch.create', {
      company_id: company, system, period, label: name, kind,
      relationship_config_id: relation.id, rulebook_id: book.id,
    });
    if (result?.result.batch) onCreated(result.result.batch);
  }

  return <Modal title="新建工资批次" wide onClose={onClose}>
    <form className="business-form" onSubmit={submit}>
      <fieldset disabled={commands.busy}>
        <div className="form-fields">
          <label>发薪公司
            <select aria-label="发薪公司" required value={hasCompany ? company : ''} disabled={companies.loading}
              onChange={event => changeScope(setCompany, event.target.value)}>
              <option value="">请选择公司或门店</option>
              {companyRows.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}
            </select>
          </label>
          <label>算薪体系
            <select value={system} onChange={event => changeScope(setSystem, event.target.value)}>
              {PAYROLL_SYSTEMS.map(([id, title, currency]) => <option key={id} value={id}>{title} · {currency}</option>)}
            </select>
          </label>
          <label>工资月
            <input required type="month" value={period} onChange={event => changeScope(setPeriod, event.target.value)}/>
          </label>
          <label>批次名称<input required value={name} onChange={event => setName(event.target.value)}/></label>
          <label>批次类型
            <select value={kind} onChange={event => setKind(event.target.value)}>
              <option value="regular">常规工资</option>
              <option value="supplement">补发</option>
              <option value="correction">更正净差</option>
              <option value="cost_only">费用成本</option>
            </select>
          </label>
        </div>
        {companies.error && <ErrorState error={companies.error} retry={companies.reload}/>}
        {domainsReady ? <div className="payroll-picker-grid" key={optionKey}>
          <div>
            <PayrollPicker api={api} scope={optionScope} system={system} kind="relationship" batchOptions
              label="已核雇主与发薪主体" value={relation} onChange={setRelation}/>
            {relation && subjectFields.some(([key]) => relation.data?.[key]) && <div className="facts-grid">
              {subjectFields.filter(([key]) => relation.data?.[key]).map(([key, title]) => <div className="fact" key={key}>
                <span>{title}</span><b>{relation.data[key]}</b>
              </div>)}
            </div>}
          </div>
          <PayrollPicker api={api} scope={optionScope} system={system} kind="rulebook" batchOptions
            label="已批准工资方案" value={book} onChange={setBook}/>
        </div> : <Notice>选择发薪公司和工资月后，查看适用的主体和工资方案。</Notice>}
      </fieldset>
      <PrivateCommandFeedback commands={commands}/>
      <div className="modal-actions">
        <Button onClick={onClose}>返回</Button>
        <Button type="submit" variant="primary" busy={commands.busy}
          disabled={!domainsReady || !relation || !book}>建立批次</Button>
      </div>
    </form>
  </Modal>;
}
