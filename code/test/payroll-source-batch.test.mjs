import assert from 'node:assert/strict';
import { createDb, withTx } from '../app/db.mjs';
import * as payroll from '../app/services/payroll-source.mjs';
import { dispatchCommand } from '../app/services/people-services.mjs';
import { setupReviewFixture } from './payroll-setup-review-fixture.mjs';

const db = await createDb({url: process.env.DATABASE_URL || undefined});
try {
 const { run, cfg, relations, grant } = await setupReviewFixture(db);
 await db.query('UPDATE ty_company SET parent_company_id=$1 WHERE id=$2', [44900, 44901]);
 const cn = 'CN_PAYROLL';
 const hk = 'HK_PAYROLL';
 const rule = {
  inputs: {monthly: {unit: 'currency_amount', source: 'profile', key: 'monthly'}},
  rules: [{
   code: 'BASIC_MONTHLY', formula: 'monthly', unit: 'currency_amount',
   wage_tags: {cn_average: 'include', cn_annual_leave: 'include', hk_adw: 'include', ordinary_wage: 'include'}
  }],
  statutory_requirements: []
 };
 const params = {parameters: {monthly: {value: '5000', unit: 'currency_amount'}}};
 const payBatch = async (system, book, relation) => (await run(payroll.createBatch, {
  company_id: 44900, system, rulebook_id: book.id, relationship_config_id: relation.id,
  period: '2026-10', label: '隔离批次来源核对'
 })).batch;
 await cfg('systems', 44900, null, {enabled_systems: [cn, hk]});
 const otherTax = {...relations[44901].data, tax_subject_key: 'SETUP-ANOTHER-TAX-SUBJECT'};
 await cfg('relationship', 44900, cn, otherTax, {employment_id: 44901});
 const hongKong = await cfg('relationship', 44900, hk, relations[44900].data, {employment_id: 44900});
 const cnBook = await cfg('rulebook', 44900, cn, rule);
 const hkBook = await cfg('rulebook', 44900, hk, rule);
 const local = await cfg('profile', 44900, cn, params, {employment_id: 44900});
 const partial = await cfg('profile', 44900, cn, params, {
  employment_id: 44900, valid_from: '2026-10-15', expected_head_id: local.id
 });
 const mismatch = await cfg('profile', 44900, cn, params, {employment_id: 44901});
 const descendant = await cfg('profile', 44901, cn, params, {employment_id: 44902});
 const hkProfile = await cfg('profile', 44900, hk, params, {employment_id: 44900});
 const cnBatch = await payBatch(cn, cnBook, relations[44900]);
 const hkBatch = await payBatch(hk, hkBook, hongKong);
 const base = {group_id: 44900, company_id: 44900, view: 'sources', domain: 'salary_profile'};
 const workspace = (filter, userId = 44900) => withTx(db, t => payroll.workspace(t, {
  userId, input: {...base, ...filter}
 }));
 const ids = value => value.rows.map(row => Number(row.id));
 const original = await workspace({period: '2026-10'});
 assert.deepEqual(ids(original), [partial, hkProfile, mismatch, descendant].map(row => Number(row.id)));
 const scope = {batch_id: cnBatch.id};
 const current = await workspace({...scope, page_size: 1});
 assert.equal(current.total, 1);
 assert.deepEqual(ids(current), [Number(local.id)]);
 assert.equal((await workspace({...scope, q: '刘辰安'})).total, 0);
 assert.deepEqual(ids(await workspace({batch_id: hkBatch.id})), [Number(hkProfile.id)]);

 const showNotFound = error => /^E_TY_NOT_FOUND:/.test(error.message);
 await grant(44902, 'payroll_slips_read_all', ['read'], {company: 44901});
 assert.equal((await workspace({}, 44902)).total, 4);
 for (const [filter, actor] of [
  [scope, 44902],
  [{batch_id: '999999999'}, 44902],
  [{...scope, company_id: 44901}, 44900],
  [{...scope, group_id: 44901, company_id: 44902}, 44900],
  [{...scope, period: '2026-11'}, 44900],
  [{...scope, system: hk}, 44900],
  [{...scope, ledger_id: 44901}, 44900]
 ]) await assert.rejects(() => workspace(filter, actor), showNotFound);

 const accepted = await run(payroll.previewSources, {
  batch_id: cnBatch.id, expected_revision: cnBatch.revision,
  employments: [{employment_id: 44900, profile_id: local.id}], sources: []
 });
 assert.ok(accepted.preview.planned.lines.some(row => row.code === 'BASIC_MONTHLY' && row.target === '5000.00'));
 const bound = await cfg('profile', 44900, cn, {...params, setup_rulebook_id: cnBook.id}, {
  employment_id: 44900, expected_head_id: partial.id
 });
 const revision = await cfg('rulebook', 44900, cn, rule, {stable_key: cnBook.stable_key});
 const revisedBatch = await payBatch(cn, revision, relations[44900]);
 assert.deepEqual(ids(await workspace({batch_id: revisedBatch.id})), [Number(bound.id)]);
 const otherBook = await cfg('rulebook', 44900, cn, rule, {stable_key: 'ANOTHER-CN-SCHEME'});
 const replacement = await cfg('profile', 44900, cn, {...params, setup_rulebook_id: otherBook.id}, {
  employment_id: 44900, expected_head_id: bound.id
 });
 assert.equal((await workspace({batch_id: revisedBatch.id})).total, 0);
 assert.ok(ids(await workspace({period: '2026-10'})).includes(Number(replacement.id)));
 const benefit = (await withTx(db, t => dispatchCommand(t, {
  userId: 44900, module: 'dormitory', action: 'benefit.candidate',
  operationId: 'PAYROLL-BATCH-SOURCE-BENEFIT', input: {
   employment_id: 44900, parent_key: 'SOURCE-SCOPE-BENEFIT', revision: 1, currency: 'CNY',
   target: '300.00', source_ref: '隔离核定非现金住房参考', inclusion_key: 'SOURCE-SCOPE-LEASE'
  }
 }))).row;
 const benefits = await workspace({batch_id: revisedBatch.id, domain: 'people_candidate'});
 assert.ok(ids(benefits).includes(Number(benefit.id)));
 const onlyBenefit = await run(payroll.previewSources, {
  batch_id: revisedBatch.id, expected_revision: revisedBatch.revision, employments: [],
  sources: [{domain: 'people_candidate', id: benefit.id}]
 });
 assert.ok(onlyBenefit.preview.planned.lines.some(row => row.code === 'CN_INKIND_TAX_REFERENCE' && row.target === '300.00'));
 console.log(JSON.stringify({suite: 'payroll-source-batch', driver: db.driver, passed: 19, external_calls: 0}));
} finally {
 await db.close();
}
