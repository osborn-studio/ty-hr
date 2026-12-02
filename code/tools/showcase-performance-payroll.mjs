import assert from 'node:assert/strict';
import { createBatch, previewSources, reviewPreview, saveConfiguration, approveConfiguration, workspace } from '../app/services/payroll-source.mjs';

const SHOWCASE = 'HK-PAYROLL-SHOWCASE-V1';
const MONTH = '2026-11';
const SYSTEM = 'HK_PAYROLL';
const ITEM = 'QUARTERLY_PERFORMANCE';
const BASIS = '独立合成账套的绩效奖金演示口径';

export async function seedShowcasePerformancePayroll(t, { groupId, awardId, writerId, reviewerId }) {
  assert.notEqual(String(writerId), String(reviewerId), '工资预演由两位独立操作人办理');
  const group = (await t.query('SELECT code FROM ty_group WHERE id=$1', [groupId])).rows[0];
  assert.equal(group?.code, SHOWCASE, '只支持独立香港门店演示账套');
  const candidates = await workspace(t, { userId: writerId, input: { group_id: groupId, view: 'sources', period: MONTH, q: 'SHOWHK001' } });
  const award = candidates.rows.find(row => row.domain === 'performance_award' && String(row.id) === String(awardId));
  assert(award && award.currency === 'HKD' && award.item_code === ITEM, '该员工应有一笔已核准且符合本期的香港季度奖金');

  const operation = (fn, action, input, userId = writerId) => fn(t, {
    userId, operationId: `${SHOWCASE}:BONUS-PAY:${action}`, input,
  });
  const configuration = async (kind, data, { system = SYSTEM, employmentId } = {}) => {
    const { config } = await operation(saveConfiguration, `${kind}:save`, {
      kind, company_id: award.company_id, employment_id: employmentId, system, data,
      ...(kind === 'rulebook' ? { stable_key: 'SHOWCASE-NOV-BONUS' } : {}),
      valid_from: `${MONTH}-01`, valid_to: '2026-12-01', evidence_ref: BASIS,
    });
    return (await operation(approveConfiguration, `${kind}:approve`, {
      id: config.id, expected_revision: config.revision,
    }, reviewerId)).config;
  };

  await configuration('systems', { enabled_systems: [SYSTEM] }, { system: null });
  const relationship = await configuration('relationship', {
    actual_relationship_key: 'SHOWCASE-HK-001-QB', actual_employer_key: 'SHOWCASE-QB-EMPLOYER',
    pay_subject_key: 'SHOWCASE-QB-ISSUER', tax_subject_key: 'SHOWCASE-QB-TAX',
    contribution_subject_key: 'SHOWCASE-QB-CONTRIBUTION',
    statutory_applicability: Object.fromEntries(['HK_EMP_MPF_MANDATORY', 'HK_ER_MPF_MANDATORY', 'HK_MIN_WAGE_TOPUP'].map(code => [code, {
      state: 'not_applicable', reason: '独立合成补发案例按此演示资格固定，常规工资另行核定', evidence_ref: BASIS,
    }])),
  }, { employmentId: award.employment_id });
  const rulebook = await configuration('rulebook', {
    name: '香港门店 · 绩效奖金取数样例',
    inputs: { monthly: { unit: 'currency_amount', source: 'profile', key: 'monthly' } },
    rules: [{ code: 'BASIC_MONTHLY', formula: 'monthly', unit: 'currency_amount', wage_tags: {
      hk_adw: 'include', cn_average: 'not_applicable', ordinary_wage: 'include',
    } }],
    source_treatments: { performance_award: { [ITEM]: {
      hk_adw: 'exclude', cn_average: 'not_applicable', cn_annual_leave: 'not_applicable', ordinary_wage: 'exclude',
    } } },
    statutory_requirements: [], calculation_authority: 'external_reviewed_components',
    notice: '独立奖金来源联调样例，年度法定待遇与发薪流程另行核定。',
  });
  await configuration('wage_calendar', {
    days: Array.from({ length: 30 }, (_, index) => ({
      date: `${MONTH}-${String(index+1).padStart(2, '0')}`,
      eligible_wages: '0', ordinary_wages: '0', excluded_wages: '0', excluded_days: '0',
      source_ref: '11月独立绩效奖金补发场景的演示工资口径',
    })),
  }, { employmentId: award.employment_id });
  const { batch } = await operation(createBatch, 'batch', {
    company_id: award.company_id, system: SYSTEM, period: MONTH, kind: 'supplement',
    label: '11月 · 香港门店绩效奖金预演', rulebook_id: rulebook.id, relationship_config_id: relationship.id,
  });
  const { preview } = await operation(previewSources, 'preview', {
    batch_id: batch.id, expected_revision: batch.revision, employments: [],
    sources: [{ domain: 'performance_award', id: award.id }],
  });
  const line = preview.planned.lines[0];
  assert.equal(preview.planned.lines.length, 1);
  assert.equal(line.code, ITEM);
  assert.equal(line.target, award.source_amount);
  await operation(reviewPreview, 'review', { id: preview.id, review_ref: '演示复核确认本期奖金内容与批准金额一致' }, reviewerId);
  const proof = (await t.query(`SELECT b.status AS batch_status,p.status AS preview_status,
     (SELECT count(*)::int FROM ty_pay_adoption WHERE batch_id=b.id) AS adopted_rows
     FROM ty_pay_batch b JOIN ty_pay_preview p ON p.batch_id=b.id WHERE b.id=$1 AND p.id=$2`, [batch.id, preview.id])).rows[0];
  assert.equal(proof.preview_status, 'reviewed');
  assert.equal(proof.adopted_rows, 0);
  return {
    batch_id: batch.id, preview_id: preview.id, period: MONTH, currency: award.currency,
    employee_number: award.person_number, award_id: award.id, algorithm: award.selected_algorithm,
    item_code: ITEM, amount: line.target, ...proof,
  };
}
