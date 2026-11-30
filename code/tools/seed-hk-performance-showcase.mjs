import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDb, withTx } from '../app/db.mjs';
import { hashPassword, verifyPassword } from '../app/services/auth.mjs';
import { dispatchCommand, exportReport, queryWorkspace } from '../app/services/performance-native.mjs';
import { writeXlsx } from '../app/xlsx-write.mjs';
import { seedShowcasePerformancePayroll } from './showcase-performance-payroll.mjs';

const GROUP_CODE = 'HK-PAYROLL-SHOWCASE-V1';
const VERSION = 'HK-PERFORMANCE-SHOWCASE-V1';
const DATABASE = 'tyhr_showcase_20261201';
const AWARD_ITEM = 'QUARTERLY_PERFORMANCE';
const ACTORS = ['demo', 'show_hr', 'show_review'];
const PERSONAL_ITEMS = [
  ['SERVICE', '高峰顾客服务', '0.45'],
  ['HYGIENE', '食品卫生与交接', '0.35'],
  ['TEAM', '跨岗位协作', '0.20'],
];
const ORGANIZATION_ITEMS = [
  ['REVIEW', '顾客评价', 'score', '点评汇总'],
  ['MYSTERY', '神秘访客', 'score', '第三方访客检查表'],
  ['SVR', '区长巡访评分（SVR）', 'score', '门店巡访报告'],
  ['REMOTE', '远程巡店评分', 'score', '品牌远程巡店月汇总'],
  ['REVENUE', '营收预算达成', 'HKD', '财务损益与预算'],
  ['PROFIT', '利润预算达成', 'HKD', '财务损益与预算'],
  ['STAFFING', '兼职工时占比', 'ratio', '核定考勤月报汇总'],
  ['MATERIAL', '资料按时提交', 'ratio', '门店月报交接清单'],
  ['TRAFFIC', '临时客数', 'count', '已核门店客流汇总'],
  ['ADJUSTMENT', '人工加分', 'score', '有据复核的服务改善事项'],
];
const SELF_LOGINS = new Map([
  ['SHOWHK001', 'show_staff_01'], ['SHOWHK002', 'show_staff_02'],
  ['SHOWHK003', 'show_staff_03'], ['SHOWHK006', 'show_staff_06'],
]);
const GRADE_BANDS = [
  { min_score:'0', grade:'待提升', factor:'0.75' },
  { min_score:'75', grade:'合格', factor:'0.90' },
  { min_score:'85', grade:'良好', factor:'1.05' },
  { min_score:'93', grade:'优秀', factor:'1.18' },
];
const BONUS_POLICY = {
  confirmed:true,
  algorithm_a_aggregation:'mean',
  algorithm_a_rounding:'floor',
  algorithm_b_rounding:'half_up_2',
  rating_bands:[
    { min_score:'0', grade:'待提升', factor:'0.75' },
    { min_score:'0.82', grade:'合格', factor:'0.90' },
    { min_score:'0.94', grade:'良好', factor:'1.05' },
    { min_score:'1.02', grade:'优秀', factor:'1.18' },
  ],
};
const SCORE_RULE = [{ max:'80', deduction:'14' },{ min:'80', max:'90', deduction:'6' },{ min:'90', deduction:'0' }];
const ATTAINMENT_RULE = [{ max:'0.85', deduction:'16' },{ min:'0.85', max:'0.98', deduction:'7' },{ min:'0.98', deduction:'0' }];
const STAFFING_RULE = [{ max:'0.12', deduction:'5' },{ min:'0.12', max:'0.32', deduction:'0' },{ min:'0.32', deduction:'6' }];
const MATERIAL_RULE = [{ max:'0.90', deduction:'8' },{ min:'0.90', max:'1', deduction:'3' },{ min:'1', deduction:'0' }];
const ORG_RULES = {
  confirmed:true, score_base:'100', score_floor:'0',
  metrics: ORGANIZATION_ITEMS.slice(0,8).map(([code,label,unit],i) => ({
    code:'SHOW_'+code, label, unit,
    method:i===4 || i===5 ? 'target_attainment' : 'deduction_bands',
    weight:['0.20','0.15','0.14','0.10','0.16','0.16','0.05','0.04'][i],
    bands:[SCORE_RULE,SCORE_RULE,SCORE_RULE,SCORE_RULE,ATTAINMENT_RULE,ATTAINMENT_RULE,STAFFING_RULE,MATERIAL_RULE][i],
  })),
};

const q = async (t, sql, args=[]) => (await t.query(sql,args)).rows;
const one = async (t, sql, args=[]) => (await q(t,sql,args))[0];
const same = (left,right) => String(left)===String(right);
const date = value => (value instanceof Date ? value.toISOString() : String(value??'')).slice(0,10);

function overlaps(row, starts, ends) {
  return date(row.hire_date)<ends && (!row.leave_date || date(row.leave_date)>=starts);
}

async function protect(t,g) {
  const data = {
    people: await q(t,'SELECT * FROM ty_person WHERE group_id=$1 ORDER BY id',[g]),
    employments: await q(t,'SELECT * FROM ty_employment WHERE group_id=$1 ORDER BY id',[g]),
    accounts: await q(t,'SELECT a.id,a.status,a.login,c.pwd_hash,p.profile_code FROM sys_account a JOIN ty_test_account_profile p ON p.account_id=a.id LEFT JOIN sys_user_credential c ON c.user_id=a.id WHERE p.group_id=$1 AND a.login=ANY($2) ORDER BY a.id',[g,ACTORS]),
    historical: await q(t,'SELECT * FROM ty_payroll_batch WHERE group_id=$1 ORDER BY id',[g]),
    historicalRows: await q(t,'SELECT * FROM ty_payroll_row WHERE group_id=$1 ORDER BY id',[g]),
  };
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

async function seedEmployeeAccounts(t, groupId, people, password) {
  const accounts = new Map();
  const staffRole = await one(t,"SELECT id FROM sys_role WHERE code='store_staff' AND is_active");
  assert(staffRole,'缺少现有员工角色');
  for(const [personNumber,login] of SELF_LOGINS) {
    const person = people.find(row => row.person_number===personNumber && !row.leave_date);
    assert(person,'缺少需绑定的演示店员 '+personNumber);
    const label = person.full_name+' · 员工绩效演示';
    const existing = await one(t,`SELECT a.id,a.status,p.group_id,p.person_id,p.company_id,p.seed_version,c.pwd_hash
      FROM sys_account a LEFT JOIN ty_test_account_profile p ON p.account_id=a.id
      LEFT JOIN sys_user_credential c ON c.user_id=a.id WHERE a.login=$1`,[login]);
    let accountId;
    if(existing) {
      assert(existing.status==='active' && same(existing.group_id,groupId) && same(existing.person_id,person.person_id)
        && same(existing.company_id,person.company_id) && existing.seed_version===VERSION && verifyPassword(password,existing.pwd_hash),
      '同名账号已有其他绑定、状态或密码 '+login);
      accountId=existing.id;
    } else {
      const actor = await one(t,'INSERT INTO sys_account(login,display_name) VALUES($1,$2) RETURNING id',[login,label]);
      const scope = await one(t,"INSERT INTO sys_data_scope(name,combinator) VALUES($1,'intersection') RETURNING id",[VERSION+'-'+login]);
      await t.query(`INSERT INTO sys_user_role(user_id,role_id,data_scope_id,effective_from,grant_kind,grant_reason)
        VALUES($1,$2,$3,'2020-01-01','ROLE','合成绩效员工端演示')`,[actor.id,staffRole.id,scope.id]);
      await t.query(`INSERT INTO ty_test_account_profile(account_id,group_id,person_id,company_id,profile_code,seed_version)
        VALUES($1,$2,$3,$4,'store_staff',$5)`,[actor.id,groupId,person.person_id,person.company_id,VERSION]);
      await t.query(`INSERT INTO ty_access_grant(account_id,group_id,company_id,can_read,can_write,valid_from)
        VALUES($1,$2,$3,true,true,'2020-01-01')`,[actor.id,groupId,person.company_id]);
      await t.query('SELECT fn_credential_set($1,$2,false)',[actor.id,hashPassword(password)]);
      accountId=actor.id;
    }
    accounts.set(personNumber,{ id:accountId,login,label,password });
  }
  return accounts;
}

function periodOrganization(period, index, { pending=false, protectedStore=false }={}) {
  const month=Number(period.slice(-2));
  const n=index*3+(month%4);
  const values=[
    {value:String(88+n),unit:'score'},
    {value:String(82+n),unit:'score'},
    {value:String(86+n),unit:'score'},
    {value:String(88+n),unit:'score',sample_count:month===9?'1':'2'},
    {value:String(640000+n*10500),target:'680000',unit:'HKD'},
    {value:String(62500+n*2150),target:'71000',unit:'HKD'},
    {value:index===0?'0.238':'0.295',unit:'ratio'},
    {value:index===0?'1.00':'0.94',unit:'ratio'},
    {value:String(182+n*7),unit:'count',display_only:true},
    {value:month===10&&index===0?'1.5':'0',unit:'score',display_only:true,reason:month===10&&index===0?'有门店服务补救复盘与复核记录':'本月无额外加分'},
  ];
  if(protectedStore) {
    values[4]={value:'1',target:'1',unit:'HKD',treatment:'新店保护示例。配置经批准的达标等值口径，1/1仅供取数验收，非实际营收与预算。'};
    values[5]={value:'1',target:'1',unit:'HKD',treatment:'新店保护示例。配置经批准的达标等值口径，1/1仅供取数验收，非实际利润与预算。'};
  }
  if(pending) values[5]={unit:'HKD',status:'pending',reason:'已申请财务补交本月利润预算，缺值不按零或达标计入。'};
  return Object.fromEntries(ORGANIZATION_ITEMS.map(([code,label,unit,source],i)=>['SHOW_'+code,{
    label,source,status:'verified',...values[i],
  }]));
}

function xlsxOrgRows(companies, period) {
  const keys=['company_id','period','metric_code','values_json','evidence_ref'];
  return writeXlsx({
    sheetName:'门店经营已核输入',
    columns:keys.map(key=>({key,label:key})),
    rows:companies.map((company,i)=>({
      company_id:String(company.id),period,metric_code:'operating',
      values_json:JSON.stringify(periodOrganization(period,i)),
      evidence_ref:'合成经营月报：点评、神秘访客、区长巡访、远程巡店、财务损益、核定工时及补充记录',
    })),
  }).toString('base64');
}

async function seedBusiness(t,group,people,companies,actors,employees) {
  const writer=actors.get('demo');
  const manager=actors.get('show_hr');
  const reviewer=actors.get('show_review');
  const call=(action,input,key,actor=writer)=>dispatchCommand(t,{
    userId:actor.id, operation:'performance.'+action,
    operationId:VERSION+':'+key, input:{group_id:group.id,...input},
  });
  const scenes=[];
  const mark=(key,input)=>scenes.push({key,...input});
  const personalItems=[];
  for(const [code,name,weight,unit='score'] of [
    ...PERSONAL_ITEMS,...ORGANIZATION_ITEMS.map(([code,name,unit])=>[code,name,null,unit]),
  ]) {
    const metric=(await call('metric.save',{
      code:'SHOW_'+code,name,unit,kind:weight?'behavior':'quantitative',
      direction:code==='STAFFING'?'none':'up',
    },'metric-'+code)).metric;
    await call('metric.publish',{id:metric.id,expected_revision:metric.revision},'metric-publish-'+code,reviewer);
    if(weight) personalItems.push({metric_id:metric.id,code:metric.code,label:name,unit:'score',score_min:'0',score_max:'100',weight});
  }
  const coreConfig={
    items:personalItems,
    rating_bands:GRADE_BANDS,
    appeal:{enabled:true,days:30,block_bonus:true},
    bonus_policy:BONUS_POLICY,
  };
  const managerRole={code:'supervisor',weight:'1',minimum_count:1,review_required:true};
  async function newTemplate(key,name,mode,config) {
    const template=(await call('template.save',{code:'SHOW_'+key,name,mode,config:{...coreConfig,...config}},key+'-template')).template;
    await call('template.publish',{id:template.id,expected_revision:template.revision},key+'-template-publish',reviewer);
    return template;
  }
  const operatingTemplate=await newTemplate('OPERATING','香港门店经营绩效与奖金','operating_bonus',{
    roles:[managerRole],organization_weight:'0.60',organization_rules:ORG_RULES,
  });
  const quarterlyTemplate=await newTemplate('QUARTER','第3期门店管理责任与奖金','operating_bonus',{
    roles:[],organization_weight:'1',organization_rules:ORG_RULES,
  });
  const developmentTemplate=await newTemplate('FEEDBACK','门店服务协作：自评、主管与互评','standard',{
    organization_weight:'0',
    roles:[
      {code:'self',weight:'0.15',minimum_count:1,review_required:true},
      {...managerRole,weight:'0.55'},
      {code:'peer',weight:'0.30',minimum_count:3,review_required:true},
    ],
    anonymous_peer:true,anonymous_minimum:3,bonus_policy:{confirmed:false},
  });

  async function createPlan(key,label,template,starts,ends,payout) {
    return (await call('plan.create',{
      label,template_id:template.id,company_ids:companies.map(c=>c.id),
      starts_on:starts,ends_on:ends,payout_period:payout,canonical_business_key:VERSION+'-'+key,
    },key+'-plan')).plan;
  }
  async function targetFor(plan,person,key,description) {
    const goals=[{code:'SHOW_SERVICE',description},{code:'SHOW_HYGIENE',description:'完成食品卫生检查与交接记录'},{code:'SHOW_TEAM',description:'按岗位分工改善交班与支援响应'}];
    let target=(await call('target.save',{plan_id:plan.id,employment_id:person.employment_id,goals},key+'-target')).target;
    target=(await call('target.goals',{id:target.id,goals,confirm:true,expected_revision:target.revision},key+'-goal')).target;
    return (await call('target.progress',{id:target.id,expected_revision:target.revision,
      progress:[{description:'完成一轮目标对照与门店现场反馈',completion:'0.75'}]},key+'-progress')).target;
  }
  async function assignmentFor(target,key,role='supervisor',rater=manager,approver=reviewer) {
    return (await call('assignment.save',{target_id:target.id,role_code:role,
      rater_account_id:rater.id,reviewer_account_id:approver.id,reason:'按本次考核的职责安排独立评分与复核'},key+'-assign')).assignment;
  }
  async function rate(assignment,key,offset,{stage='reviewed',rater=manager,approver=reviewer}={}) {
    const values=Object.fromEntries(personalItems.map((item,i)=>[item.code,{score:String(78+(offset*7+i*5)%20)}]));
    const current=(await call(stage==='draft'?'rating.save':'rating.submit',{
      assignment_id:assignment.id,expected_revision:assignment.revision,values,
      comment:'依据服务现场、卫生交接及协作观察填写；改进项为高峰前提醒与问题闭环。',
    },key+'-rate',rater)).assignment;
    if(stage!=='reviewed'&&stage!=='returned') return current;
    return (await call('rating.review',{
      assignment_id:assignment.id,expected_revision:current.revision,
      approve:stage==='reviewed',reason:stage==='reviewed'?'复核已核工作记录和评分标准。':'请补充当班记录及扣分依据，再提交复核。',
    },key+'-rating-review',approver)).assignment;
  }
  async function calculate(target,key,{approve=true,publish=true,calibration=false}={}) {
    const options={};
    if(calibration) {
      const {result:original}=await call('result.calculate',{target_id:target.id},key+'-original');
      assert(original.score!=null);
      options.calibrated_score=Math.min(Number(original.score)+1.5,100).toFixed(6);
      options.calibration_reason='核对门店服务补救复盘及另班支援记录后，按拟定1.5分加分额度调整，成绩上限100分。';
    }
    const result=(await call('result.calculate',{target_id:target.id,propose:true,...options},key+'-result')).result;
    assert(result.score!=null,'绩效试算缺失 '+key);
    if(!approve) return {result};
    const approved=(await call('result.approve',{
      id:result.id,expected_revision:result.revision,reason:'逐项核对评分与数据依据，独立核准本期成绩。',
    },key+'-approve',reviewer)).result;
    if(!publish) return {result:approved};
    const publication=(await call('result.publish',{ids:[approved.id]},key+'-publish')).publication_ids[0];
    return {result:approved,publication};
  }
  async function organization(plan,period,key,{ importWorkbook=false, showMissing=false }={}) {
    if(importWorkbook) {
      const staged=(await call('import.preview',{
        plan_id:plan.id,kind:'org_input',namespace:VERSION+'-'+key,
        filename:period+' 香港门店绩效指标.xlsx',sheet_name:'门店经营已核输入',
        content_base64:xlsxOrgRows(companies,period),
      },key+'-import-preview')).import;
      assert.equal(staged.status,'validated',JSON.stringify(staged.issues));
      const applied=(await call('import.commit',{id:staged.id,expected_revision:staged.revision},key+'-import-commit')).import;
      assert.equal(applied.status,'applied');
      mark('organization_excel',{plan_id:plan.id,period,import_id:staged.id});
    }
    for(const [index,company] of companies.entries()) {
      const pending=showMissing&&index===0;
      const protectedStore=showMissing&&index===1;
      const row=importWorkbook?await one(t,'SELECT id,revision FROM ty_pr_org_input WHERE plan_id=$1 AND company_id=$2 AND period=$3::date',
        [plan.id,company.id,period+'-01']):(await call('org_input.save',{
          plan_id:plan.id,company_id:company.id,period,metric_code:'operating',
          values:periodOrganization(period,index,{pending,protectedStore}),
          evidence_ref:pending?'常态店利润预算待财务补交，其他项已采集':
            protectedStore?'新店保护案例：营收与利润缺预算，采用经审核的达标等值演示口径；其余指标按月核实':
            '合成经营月报：点评与访客、区长巡访、远程巡店、财务损益、工时及资料记录',
        },key+'-org-input-'+index)).org_input;
      assert(row,'经营指标缺失');
      if(!pending) await call('org_input.verify',{id:row.id,expected_revision:row.revision},key+'-org-verify-'+index,reviewer);
      if(showMissing) mark(pending?'budget_pending':'protected_store_approved_example',{plan_id:plan.id,company_id:company.id,org_input_id:row.id,period});
    }
  }
  async function bonusInputs(target,key,entries) {
    for(const [period,attainment,bonusBase,ratio,verified] of entries) {
      const row=(await call('bonus_month.save',{
        target_id:target.id,period,attainment,bonus_base:bonusBase,base_unit:'monthly',eligibility_weight:ratio,currency:'HKD',
        evidence_ref:'合成奖金基准核对，含经营达成率、月度职级档及在岗资格比例',
        source_ref:{kind:'showcase_confirmed_store_report',period,grade_band_basis:'合成岗位奖金月基准'},
      },key+'-bonus-month-'+period)).bonus_month;
      if(verified) await call('bonus_month.verify',{id:row.id,expected_revision:row.revision},
        key+'-bonus-month-verify-'+period,reviewer);
    }
  }
  async function compare(target,result,key,entries,{algorithm=null,approve=false,payout='2026-11',purpose='STORE_OPERATION'}={}) {
    await bonusInputs(target,key,entries);
    const trial=(await call('bonus.preview',{result_id:result.id,purpose_code:purpose,item_code:AWARD_ITEM,currency:'HKD'},
      key+'-bonus-preview')).trial;
    if(!algorithm) return {trial};
    assert.equal(trial.issues.length,0,'试算未满足预期 '+key+' '+JSON.stringify(trial.issues));
    let award=(await call('bonus.select',{trial_id:trial.id,algorithm,payout_period:payout,reason:'对照A与B后选用方案'+algorithm+'，此选择适用于本次演示。'},
      key+'-bonus-select')).bonus;
    if(approve) award=(await call('bonus.approve',{id:award.id,expected_revision:award.revision,
      reason:'已独立复核经营达成、当月在岗比例、方案和发薪归属。'},key+'-bonus-approve',reviewer)).bonus;
    return {trial,award};
  }

  const operatingPlans=[];
  let mainBonus, mainPerson;
  for(const [index,[period,payout,end]] of [['2026-09','2026-10','2026-10-01'],['2026-10','2026-11','2026-11-01']].entries()) {
    const key='monthly-'+period;
    const plan=await createPlan(key,Number(period.slice(-2))+'月香港门店经营绩效与奖金',operatingTemplate,period+'-01',end,payout);
    operatingPlans.push(plan);
    const candidates=people.filter(person=>overlaps(person,period+'-01',end));
    const tasks=[];
    for(const [number,person] of candidates.entries()) {
      const tkey=key+'-'+person.person_number;
      const target=await targetFor(plan,person,tkey,'完成本月门店经营及服务目标，按已核经营数据和岗位表现复核。');
      const approvalActor=index===1&&number===2?writer:reviewer;
      const assignment=await assignmentFor(target,tkey,'supervisor',manager,approvalActor);
      tasks.push({person,target,assignment,tkey,number,approvalActor});
    }
    await call('plan.launch',{id:plan.id,expected_revision:plan.revision},key+'-launch');
    await organization(plan,period,key,{importWorkbook:index===1});
    for(const {person,target,assignment,tkey,number,approvalActor} of tasks) {
      const context={plan_id:plan.id,person_number:person.person_number,person_id:person.person_id,target_id:target.id};
      if(index===1&&number===1) { mark('rating_pending',{...context,assignment_id:assignment.id});continue; }
      if(index===1&&number===2) {
        const rated=await rate(assignment,tkey,number,{stage:'submitted',approver:approvalActor});
        mark('rating_review_pending',{...context,assignment_id:rated.id});continue;
      }
      await rate(assignment,tkey,number+index,{approver:approvalActor});
      const result=await calculate(target,tkey,{approve:!(index===1&&number===3),publish:!(index===1&&number===4),calibration:index===1&&number===8});
      if(!result.publication) {
        mark(index===1&&number===3?'result_review_pending':'approved_unpublished',{...context,result_id:result.result.id});
        continue;
      }
      if(person.person_number==='SHOWHK001') {
        await call('result.acknowledge',{publication_id:result.publication},tkey+'-ack',employees.get(person.person_number));
        mark('cross_store_published',{...context,result_id:result.result.id,publication_id:result.publication,period,company_id:person.company_id});
      }
      const appealPerson=index===1&&person.person_number==='SHOWHK006';
      if(appealPerson) {
        const {appeal}=await call('appeal.submit',{publication_id:result.publication,
          reason:'晚市峰值支援记录尚未计入，申请复核交班与顾客服务项目。',
          evidence_ref:'合成交接班次与门店服务支援登记'},tkey+'-appeal',employees.get(person.person_number));
        mark('appeal_pending',{...context,appeal_id:appeal.id,publication_id:result.publication});
      }
      if(index===0&&number>2)continue;
      const principal=index===1&&person.person_number==='SHOWHK001';
      const approvedHistory=index===0&&number===0;
      const proposal=index===1&&number===7;
      const openDraftInput=index===1&&number===8;
      const mode=principal||approvedHistory?'A':proposal?'B':null;
      const {trial,award}=await compare(target,result.result,tkey,
        [[period,principal?'0.9675':number%2===0?'0.9285':'1.0367',principal?'1710.55':(1565+number*137.17).toFixed(2),
          number===8?'0.75':'1',!openDraftInput]],
        {algorithm:mode,approve:principal||approvedHistory,payout});
      if(principal) {
        assert(trial.algorithm_a_amount!==trial.algorithm_b_amount,'主角的A、B应有差别');
        mainBonus=award;mainPerson=person;
      }
      mark(principal?'payroll_bonus_main':appealPerson?'appeal_blocks_bonus':openDraftInput?'bonus_base_pending':
        proposal?'algorithm_b_pending':approvedHistory?'historical_bonus_verified':'algorithm_comparison',{
        ...context,period,result_id:result.result.id,trial_id:trial.id,algorithm_a:trial.algorithm_a_amount,
        algorithm_b:trial.algorithm_b_amount,issues:trial.issues,award_id:award?.id??null,award_status:award?.status??null,
      });
    }
    if(index===0) {
      await call('plan.update',{id:plan.id,expected_revision:Number(plan.revision)+1,status:'completed',reason:'本期绩效已完成评分、复核与发布。'},key+'-complete');
    }
  }

  const quarterKey='quarter-3';
  const quarterPlan=await createPlan(quarterKey,'香港门店第3期（8—10月）奖金对照',quarterlyTemplate,'2026-08-01','2026-11-01','2026-11');
  const quarterStaff=people.filter(p=>['SHOWHK002','SHOWHK006'].includes(p.person_number)&&!p.leave_date);
  const quarterTargets=[];
  for(const person of quarterStaff) {
    const key=quarterKey+'-'+person.person_number;
    quarterTargets.push({person,key,target:await targetFor(quarterPlan,person,key,'按各月实际负责门店核对经营达成、在岗资格及奖金月基准。')});
  }
  await call('plan.launch',{id:quarterPlan.id,expected_revision:quarterPlan.revision},quarterKey+'-launch');
  for(const period of ['2026-08','2026-09','2026-10']) await organization(quarterPlan,period,quarterKey+'-'+period);
  for(const [i,{person,key,target}] of quarterTargets.entries()) {
    const {result}=await calculate(target,key);
    const {trial,award}=await compare(target,result,key,[
      ['2026-08','0.9035',(1250+i*120).toFixed(2),'1',true],
      ['2026-09','0.9887',(1450+i*140).toFixed(2),'1',true],
      ['2026-10','1.0342',(1690+i*158).toFixed(2),i?'0.90':'1',true],
    ],{algorithm:i?'B':null,purpose:'THIRD_PERIOD_MANAGEMENT'});
    assert(trial.algorithm_a_amount!==trial.algorithm_b_amount,'三个月期末方案应有明示差异');
    mark('three_month_bonus_compare',{plan_id:quarterPlan.id,person_number:person.person_number,target_id:target.id,
      result_id:result.id,trial_id:trial.id,award_id:award?.id??null,award_status:award?.status??null,
      algorithm_a:trial.algorithm_a_amount,algorithm_b:trial.algorithm_b_amount,months:trial.details.months.length});
  }

  const feedbackKey='collaboration';
  const feedback=await createPlan(feedbackKey,'10月门店协作发展反馈',developmentTemplate,'2026-10-01','2026-11-01','2026-11');
  const feedbackCases=[];
  for(const number of ['SHOWHK001','SHOWHK002']) {
    const person=people.find(row=>row.person_number===number&&!row.leave_date);
    const key=feedbackKey+'-'+number;
    const target=await targetFor(feedback,person,key,'按本人、主管和协作同事评价，形成下一期交班改进目标。');
    const self=employees.get(number);
    const peers=[...employees].filter(([n])=>n!==number).map(([,actor])=>actor);
    const assignments=[];
    for(const [i,[role,rater]] of [['self',self],['supervisor',manager],...peers.map(peer=>['peer',peer])].entries()) {
      const taskKey=key+'-'+role+'-'+i;
      assignments.push({role,rater,taskKey,assignment:await assignmentFor(target,taskKey,role,rater,reviewer)});
    }
    feedbackCases.push({person,key,target,assignments});
  }
  await call('plan.launch',{id:feedback.id,expected_revision:feedback.revision},feedbackKey+'-launch');
  for(const [index,{person,key,target,assignments}] of feedbackCases.entries()) {
    for(const [i,{role,rater,taskKey,assignment}] of assignments.entries()) {
      const state=index===1&&role==='self'?'draft':index===1&&i===2?'returned':index===1&&i===3?'submitted':'reviewed';
      await rate(assignment,taskKey,index*3+i,{stage:state,rater});
      if(state!=='reviewed') mark('feedback_'+state,{plan_id:feedback.id,person_number:person.person_number,
        target_id:target.id,role,assignment_id:assignment.id});
    }
    if(index===0) {
      const {result,publication}=await calculate(target,key);
      mark('feedback_published',{plan_id:feedback.id,person_number:person.person_number,target_id:target.id,result_id:result.id,
        publication_id:publication,role_counts:result.source_snapshot.roles.map(role=>({role:role.role,count:role.count}))});
    }
  }

  const pending=await createPlan('november','11月门店经营绩效数据准备',operatingTemplate,'2026-11-01','2026-12-01','2026-12');
  const pendingPerson=people.find(row=>row.person_number==='SHOWHK001'&&!row.leave_date);
  await targetFor(pending,pendingPerson,'november-prepare','补齐常态店预算和新店保护口径后再启动评分。');
  await organization(pending,'2026-11','november',{showMissing:true});

  assert(mainBonus && mainPerson && mainBonus.status==='approved');
  const mainAward={
    id:mainBonus.id,company_id:mainPerson.company_id,person_id:mainPerson.person_id,
    person_number:mainPerson.person_number,employment_id:mainPerson.employment_id,
    period:'2026-11',item_code:AWARD_ITEM,algorithm:mainBonus.algorithm,amount:mainBonus.target_amount,currency:'HKD',
    writer_id:writer.id,reviewer_id:reviewer.id,
  };
  return {scenes,main_award:mainAward,
    plans: [...operatingPlans,quarterPlan,feedback,pending].map(({id,label})=>({id,label})),
  };
}

export async function seedHongKongShowcasePerformance(database,{confirmSynthetic=false,password}={}) {
  assert(confirmSynthetic===true && typeof password==='string' && password.length>0,'需要确认合成演示及明确提供本地登录口令');
  return withTx(database,async t=>{
    const current=await one(t,'SELECT current_database() name');
    assert.equal(current.name,DATABASE);
    const group=await one(t,'SELECT id,code FROM ty_group WHERE code=$1 FOR UPDATE',[GROUP_CODE]);
    assert(group && Number((await one(t,'SELECT count(*) n FROM ty_group')).n)===1,'仅支持单独的公开合成演示环境');
    const proof=await one(t,"SELECT after_data FROM ty_audit WHERE action='seed' AND entity_kind='payroll_showcase' AND entity_id=$1",[group.id]);
    assert(proof?.after_data?.version===GROUP_CODE && proof.after_data.synthetic_only===true,'缺少公开合成演示初始化来源');
    const before=await protect(t,group.id);
    const companies=await q(t,"SELECT id,code FROM ty_company WHERE group_id=$1 AND company_kind='store' ORDER BY code",[group.id]);
    assert.equal(companies.length,2);
    assert.deepEqual(companies.map(c=>c.code),['SHOW-QB','SHOW-WC']);
    const people=await q(t,`SELECT e.id employment_id,e.person_id,e.company_id,e.hire_date,e.leave_date,p.person_number,p.full_name
      FROM ty_employment e JOIN ty_person p ON p.id=e.person_id WHERE e.group_id=$1 AND e.status<>'cancelled'
      ORDER BY p.person_number,e.id`,[group.id]);
    assert.equal(people.length,10);
    assert.equal(new Set(people.map(p=>p.person_number)).size,9);
    assert(people.every(p=>/^SHOWHK00[1-9]$/.test(p.person_number)));
    const actorRows=await q(t,`SELECT a.id,a.login FROM sys_account a
      JOIN ty_test_account_profile p ON p.account_id=a.id WHERE p.group_id=$1 AND a.status='active'
      AND a.login=ANY($2) AND p.person_id IS NULL AND p.seed_version=$3`,[group.id,ACTORS,GROUP_CODE]);
    assert.equal(actorRows.length,3);
    const actors=new Map(actorRows.map(a=>[a.login,a]));
    const employees=await seedEmployeeAccounts(t,group.id,people,password);
    const existing=await one(t,"SELECT after_data FROM ty_audit WHERE action='seed' AND entity_kind='hk_showcase_performance' AND entity_id=$1 AND after_data->>'version'=$2",[group.id,VERSION]);
    if(existing?.after_data?.complete) return {receipt:{...existing.after_data,replayed:true},employee_accounts:[...employees.values()]};
    const data=await seedBusiness(t,group,people,companies,actors,employees);
    const auditor=actors.get('demo');
    const stats={};
    for(const view of ['metrics','templates','plans','targets','results','org_inputs','bonus_months','trials','bonus','appeals','imports']) {
      const page=await queryWorkspace(t,{userId:auditor.id,input:{group_id:group.id,view,page_size:1}});
      stats[view]=page.total;
    }
    assert.equal(stats.plans,5);
    assert.equal(stats.appeals,1);
    const owner=employees.get('SHOWHK001');
    const ownerResults=await queryWorkspace(t,{userId:owner.id,input:{group_id:group.id,self:true,view:'results',page_size:100}});
    assert.equal(ownerResults.total,3);
    assert(ownerResults.rows.every(row=>same(row.person_id,data.main_award.person_id)));
    const xlsx=await exportReport(t,{userId:auditor.id,input:{group_id:group.id,view:'results',q:'SHOWHK001'}});
    assert.equal(xlsx.row_count,ownerResults.total);
    const payroll=await seedShowcasePerformancePayroll(t,{groupId:group.id,awardId:data.main_award.id,
      writerId:data.main_award.writer_id,reviewerId:data.main_award.reviewer_id});
    assert.equal(payroll.adopted_rows,0);
    assert.equal(await protect(t,group.id),before,'员工、雇佣、原账号及两期历史工资须保持原状');
    const receipt={version:VERSION,complete:true,synthetic_only:true,group_id:group.id,
      total_by_view:stats,personal_results:ownerResults.total,exported_person_results:xlsx.row_count,
      unchanged_historical_payroll:true,external_calls:0,payments:0,payroll_preview:payroll,...data,
    };
    await t.query("INSERT INTO ty_audit(actor_id,action,entity_kind,entity_id,after_data) VALUES($1,'seed','hk_showcase_performance',$2,$3::jsonb)",
      [auditor.id,group.id,JSON.stringify(receipt)]);
    return {receipt,employee_accounts:[...employees.values()]};
  });
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  assert.equal(process.argv.length,4,'使用 --confirm-synthetic <本机运行资料目录>');
  assert.equal(process.argv[2],'--confirm-synthetic');
  const directory=resolve(process.argv[3]);
  const paths=name=>resolve(directory,name);
  const runtime=JSON.parse(await readFile(paths('runtime.private.json'),'utf8'));
  const document=JSON.parse(await readFile(paths('accounts.private.json'),'utf8'));
  const url=new URL(runtime.database_url);
  assert(['postgres:','postgresql:'].includes(url.protocol)&&['127.0.0.1','localhost'].includes(url.hostname)
    && !url.search && url.pathname==='/'+DATABASE && runtime.host==='127.0.0.1' && runtime.port===18915,'只可连接本机独立演示');
  const localPassword=process.env.TYHR_SHOWCASE_STAFF_PASSWORD || document.accounts.find(a=>a.login==='demo')?.password;
  assert(localPassword,'本机演示需提供员工端登录口令或已有演示账号文件');
  const database=await createDb({url:url.href});
  const temporaryAccountPath=paths('accounts-performance-'+process.pid+'.tmp');
  const temporaryReceiptPath=paths('performance-receipt-'+process.pid+'.tmp');
  try {
    const {receipt,employee_accounts:accounts}=await seedHongKongShowcasePerformance(database,{confirmSynthetic:true,password:localPassword});
    const old=document.accounts.filter(a=>!accounts.some(b=>b.login===a.login));
    const material=accounts.map(({login,label,password})=>({login,label,password}));
    await writeFile(temporaryAccountPath,JSON.stringify({...document,accounts:[...old,...material]},null,2)+'\n',{flag:'wx',mode:0o600});
    await rename(temporaryAccountPath,paths('accounts.private.json'));
    await writeFile(temporaryReceiptPath,JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});
    await rename(temporaryReceiptPath,paths('performance-receipt.json'));
    console.log(JSON.stringify({version:receipt.version,replayed:Boolean(receipt.replayed),views:receipt.total_by_view,
      award_id:receipt.main_award.id,period:receipt.main_award.period,unchanged_historical_payroll:true}));
  } finally {
    await Promise.all([rm(temporaryAccountPath,{force:true}),rm(temporaryReceiptPath,{force:true}),database.close()]);
  }
}
