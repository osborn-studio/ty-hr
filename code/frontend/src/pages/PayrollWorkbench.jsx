import React,{useEffect,useState}from'react';
import{Badge,Button,DataTable,EmptyState,ErrorState,Loading,Modal,Notice,PageHeading,Stat,Tabs,useRemote}from'../components/UI.jsx';
import{BusinessTable,PrivateCommandFeedback,saveBase64,usePrivateCommands}from'../components/BusinessShared.jsx';
import PayrollPicker from'../components/PayrollPicker.jsx';
import PayrollBatchCreation from'../components/PayrollBatchCreation.jsx';
import PayrollConfiguration from'./PayrollConfiguration.jsx';
import PayrollCostSource from'../components/PayrollCostSource.jsx';
import{canRead}from'../domain.mjs';
import{CONFIG_NAMES,FICTIONAL_POLICY_NOTICE,fictionalPolicyExample,standardPolicyExample,STANDARD_POLICY_NOTICE,payrollDisplayLabel,payrollCostText,PAYROLL_CATEGORIES,PAYROLL_STATES,PAYROLL_SYSTEMS,SOURCE_NAMES,currentConfigs,list,moneyText,payrollQuery,previewInput,sourceKey,systemName}from'../payroll-model.mjs';
import './PayrollWorkbench.css';
const query=(api,op,input,signal)=>api.request('/api/v2/query/'+op,{method:'POST',body:input,signal});
const unitName=v=>({currency_amount:'金额',currency_per_hour:'元/小时',currency_per_day:'元/日',currency_per_month:'元/月',minute:'分钟',hours:'小时',day:'日',count:'次数',ratio:'比例'})[v]||v;
const sourceDisplay=r=>r.domain==='leave_pay'?(r.component==='pay'?'假期新增给薪':r.component==='reduction'?'假期正常工资应发差减':SOURCE_NAMES[r.domain]):r.domain==='contract_terms'&&r.parameter_only?'合同参数输入':SOURCE_NAMES[r.domain]||r.domain;
const stateName=v=>PAYROLL_STATES[v]||v||'—';const when=v=>v?String(v).slice(0,10):'—';
const tabs=[['batches','工资核算'],['rows','工资表与工资单'],['catalog','工资项目'],['settings','薪酬与薪税设置'],['costs','人力成本']];
export default function PayrollWorkbench({api,session,data,scope,scopeKey,notify,go,initialView='batches',initialConfigKind='systems',self=false}){
 const[view,setView]=useState(self?'rows':initialView),[page,setPage]=useState(1),[pageSize,setPageSize]=useState(10),[search,setSearch]=useState(''),[q,setQ]=useState(''),[period,setPeriod]=useState(''),[system,setSystem]=useState(''),[batch,setBatch]=useState(null),[configKind,setConfigKind]=useState(initialConfigKind),[form,setForm]=useState(null),[detail,setDetail]=useState(null),[costSource,setCostSource]=useState(null),[costValue,setCostValue]=useState(null);
 const [batchRefresh,setBatchRefresh]=useState(0);
 const statutory=['policy','enrollment','opening','batch_period'].includes(configKind),workspaceView=view==='settings'?(statutory?'stat_configs':'configs'):view;
 const filter=payrollQuery(scope,{view:workspaceView,q,page,page_size:pageSize,period,system,kind:view==='settings'?configKind:undefined});
 const state=useRemote(signal=>query(api,'payroll.native.workspace',filter,signal),JSON.stringify([scopeKey,filter]));
 const authority=useRemote(signal=>query(api,'payroll.native.workspace',payrollQuery(scope,{view:'batches',page:1,page_size:1}),signal),'pay-authority:'+scopeKey),caps=state.data?.capabilities||authority.data?.capabilities||{};
 const commands=usePrivateCommands({api,session,namespace:'payroll',notify,onCompleted:()=>{state.reload();authority.reload();setBatchRefresh(n=>n+1);}});
 useEffect(()=>{setBatch(null);setForm(null);setDetail(null);setCostSource(null);setCostValue(null);setPage(1);setQ('');setSearch('');},[scopeKey]);
 useEffect(()=>{setView(self?'rows':initialView);setPage(1);setConfigKind(initialConfigKind);},[initialView,initialConfigKind,self]);
 const changeView=id=>{if(id==='catalog'){go('payroll/setup/items');return;}setView(id);setPage(1);setQ('');setSearch('');setBatch(null);};
 const open=(kind,row={})=>{commands.clearError();setForm({kind,row});};
 const run=async(op,input)=>{const r=await commands.run('payroll.native.'+op,input);if(r)setForm(null);return r;};
 const approval=async row=>{const r=await commands.run('system.instance.submit',{group_id:scope.group_id,form_id:row.approval_requirement.form_id,subject_id:String(row.id),values:{subject_id:String(row.id)}});if(r)notify?.('已送审批，请在“我的待办”核准并执行业务。');};
 const costText=(row,field)=>{const value=row[field];return value===undefined||value===null||value===''?'—':<button className="payroll-cost-reference" title={String(value)} onClick={()=>setCostValue({label:field==='economic_component'?'成本事项':'来源依据',display:payrollCostText(row,field),value:String(value)})}>{payrollCostText(row,field)}</button>;};
 useEffect(()=>{setCostValue(null);},[view,period,system,q,page,pageSize]);
 const columns=view==='batches'?[
  {key:'label',title:'核算批次',render:r=><button className="stacked-link" onClick={()=>setBatch(r)}><b>{payrollDisplayLabel(r)}</b><small>{systemName(r.system)} · {r.currency}</small></button>},{key:'period',title:'工资归属月',render:r=>when(r.period).slice(0,7)},{key:'status',title:'状态',render:r=><Badge>{stateName(r.status)}</Badge>},{key:'revision',title:'版本'},
  {key:'actions',title:'办理',render:r=><div className="row-actions"><Button onClick={()=>setBatch(r)}>进入核算</Button>{r.allowed_actions?.confirm&&!r.approval_requirement?.required&&<Button onClick={()=>open('confirm',r)}>复核确认</Button>}{r.allowed_actions?.submit_for_approval&&<Button onClick={()=>approval(r)}>送审确认</Button>}{r.allowed_actions?.cancel&&<Button onClick={()=>open('cancel',r)}>取消批次</Button>}{r.allowed_actions?.publish&&<Button onClick={()=>open('publish',r)}>发布工资单</Button>}</div>},
 ]:view==='settings'?[
  {key:'kind',title:'配置',render:r=><button className="stacked-link" onClick={()=>setDetail(r)}><b>{r.data?.name||CONFIG_NAMES[r.kind]}</b><small>{r.company_name||'当前授权公司'}</small></button>},{key:'system',title:'体系',render:r=>systemName(r.system)},{key:'revision',title:'版本'},{key:'valid_from',title:'生效日',render:r=>when(r.valid_from)},{key:'status',title:'状态',render:r=><Badge>{stateName(r.status)}</Badge>},{key:'actions',title:'办理',render:r=><div className="row-actions"><Button onClick={()=>setDetail(r)}>查看配置</Button>{r.allowed_actions?.approve&&<Button onClick={()=>open('approve_config',r)}>复核发布</Button>}{r.data&&r.allowed_actions?.revise&&<Button onClick={()=>open('config',{...r,status:'draft',id:undefined,created_by:undefined})}>建立新修订</Button>}</div>},
 ]:view==='catalog'?[
  {key:'name',title:'工资项目',render:r=><button className="stacked-link" onClick={()=>setDetail(r)}><b>{r.name}</b><small>{r.code}</small></button>},{key:'system',title:'体系',render:r=>r.system==='COMMON'?'通用':systemName(r.system)},{key:'category',title:'账册性质',render:r=>PAYROLL_CATEGORIES[r.category]||r.category},{key:'unit',title:'单位',render:r=>unitName(r.unit)},{key:'enabled',title:'启用',render:r=>r.metadata?.mandatory_when_applicable?'适用时必需':'按方案选择'},
 ]:view==='costs'?[
  {key:'period',title:'归属月',render:r=>when(r.period).slice(0,7)},{key:'company_name',title:'公司 / 门店'},{key:'label',title:'来源批次',render:r=>payrollDisplayLabel(r)},{key:'economic_component',title:'成本事项',render:r=>costText(r,'economic_component')},{key:'currency',title:'币种'},{key:'amount',title:'成本金额',numeric:true,render:r=>moneyText(r.amount)},{key:'source_ref',title:'来源依据',render:r=>r.source_domain==='workforce_supplier'&&r.source_bill_id&&session.capabilities?.resources?.outsource_bill?.can_read?<button className="payroll-cost-reference" title={r.source_ref} onClick={()=>setCostSource(r)}>查看已确认对账</button>:costText(r,'source_ref')},
 ]:[
  {key:'person',title:'人员',render:r=><button className="stacked-link" onClick={()=>setDetail(r)}><b>{r.full_name||'授权工资记录'}</b><small>{r.person_number||''}</small></button>},{key:'company_name',title:'发薪公司'},{key:'period',title:'工资月'},{key:'currency',title:'币种'},{key:'gross',title:'现金应发',numeric:true,render:r=>moneyText(r.totals?.cash_gross)},{key:'withheld',title:'个人代扣',numeric:true,render:r=>moneyText(r.totals?.employee_withholding)},{key:'net',title:'净工资应付',numeric:true,render:r=>moneyText(r.totals?.net_wage_payable)},{key:'status',title:'状态',render:r=><Badge>{stateName(r.status)}</Badge>},
 ];
 const download=async()=>{try{const result=await query(api,'payroll.native.export',payrollQuery(scope,{period,system}));saveBase64(result);notify?.('已导出全部当前授权且已确认的工资记录');}catch(e){setDetail({error:e});}};
 const downloadCosts=async()=>{try{const result=await query(api,'payroll.native.costs.export',payrollQuery(scope,{period,system,q}));saveBase64(result);notify?.('已按当前导出权限导出人力成本明细，待核来源单独标示');}catch(e){setDetail({error:e});}};
 return <><PageHeading eyebrow="PAYROLL" title={self?'我的工资单':view==='costs'?'人力成本':'薪酬管理'} description="工资归属、税供款、实际支付各自核对；不同体系与币种分别计算。" actions={<>{!batch&&view==='batches'&&caps.can_create_batch&&<Button variant="primary" onClick={()=>open('batch')}>新建工资批次</Button>}{view==='settings'&&(caps.can_configure||caps.can_set_person_parameters)&&<Button variant="primary" onClick={()=>open('config',{kind:configKind})}>新增{CONFIG_NAMES[configKind]}</Button>}{view==='rows'&&<Button onClick={download}>导出工资表</Button>}{view==='costs'&&<Button onClick={downloadCosts}>导出成本表</Button>}{!batch&&<Button onClick={()=>{state.reload();authority.reload();}}>刷新</Button>}</>}/><PrivateCommandFeedback commands={commands}/>{batch?<NativeBatch key={batch.id+scopeKey} batch={batch} api={api} scope={scope} commands={commands} onBack={()=>{setBatch(null);state.reload();}} onAction={open} onApproval={approval} notify={notify} go={go} refreshVersion={batchRefresh} canFinance={canRead(session.capabilities,'payroll_payment')||canRead(session.capabilities,'payroll_filing')}/>:<>
 {!self&&<Tabs value={view} onChange={changeView} items={tabs.filter(([id])=>id!=='settings'||caps.can_configure||caps.can_set_person_parameters).map(([id,label])=>({id,label}))}/>}
 <section className={'panel payroll-workbench'+(view==='costs'?' payroll-cost-workbench':'')}>{view==='settings'&&<Tabs label="薪酬设置分类" value={configKind} onChange={id=>{if(id==='profile'||id==='rulebook'){go(id==='profile'?'payroll/setup/profiles':'payroll/setup/schemes');return;}setConfigKind(id);setPage(1);}} items={Object.entries(CONFIG_NAMES).filter(([id])=>id!=='formula_proposal').map(([id,label])=>({id,label}))}/>}<form className="payroll-filters" onSubmit={e=>{e.preventDefault();setQ(search);setPage(1);}}><label>搜索<input aria-label="搜索薪酬资料" value={search} onChange={e=>setSearch(e.target.value)} placeholder="姓名、编号或批次"/></label>{view!=='settings'&&<label>工资月<input aria-label="筛选工资月" type="month" value={period} onChange={e=>{setPeriod(e.target.value);setPage(1);}}/></label>}<label>算薪体系<select value={system} onChange={e=>{setSystem(e.target.value);setPage(1);}}><option value="">全部体系</option>{PAYROLL_SYSTEMS.map(([id,name])=><option value={id} key={id}>{name}</option>)}</select></label><Button type="submit">查询</Button></form>
 {list(state.data?.rows).some(standardPolicyExample)&&<Notice>{STANDARD_POLICY_NOTICE}</Notice>}{list(state.data?.rows).some(fictionalPolicyExample)&&<Notice tone="warning">{FICTIONAL_POLICY_NOTICE}</Notice>}{view==='catalog'&&<Notice>预置工资项目供方案选择；适用法定义务不能随可选项目开关关闭。参考基数、非现金及代发资金与现金工资分开。</Notice>}{view==='costs'&&state.data?.totals_complete===false&&<Notice tone="warning">存在金额不可见或尚待核定的成本来源，合计只包括当前有权查看的已核金额。</Notice>}{view==='costs'&&state.data?.by_currency&&<div className="stats-grid payroll-cost-totals">{Object.entries(state.data.by_currency).map(([currency,value])=><Stat key={currency} title="当前授权已确认成本" value={moneyText(value)} unit={currency}/>)}</div>}
 <BusinessTable state={state} columns={columns} page={page} pageSize={pageSize} setPage={setPage} setPageSize={setPageSize}/></section></>}
 {form&&form.kind==='config'&&<PayrollConfiguration api={api} scope={scope} scopeKey={scopeKey} data={data} row={form.row} kind={form.row.kind||configKind} commands={commands} onClose={()=>setForm(null)}/>}
 {form&&form.kind==='batch'&&<PayrollBatchCreation api={api} scope={scope} data={data} initial={{company_id:scope.company_id,system,period}} commands={commands} onClose={()=>setForm(null)} onCreated={b=>{setForm(null);setBatch(b);}}/>}
 {form&&['confirm','cancel','publish','approve_config'].includes(form.kind)&&<ActionForm form={form} commands={commands} onClose={()=>setForm(null)} run={run}/>}
 {costValue&&<Modal title={costValue.label} onClose={()=>setCostValue(null)}><p>{costValue.display}</p><h3>当前授权原值</h3><p className="payroll-cost-original">{costValue.value}</p></Modal>} {costSource&&<PayrollCostSource api={api} row={costSource} onClose={()=>setCostSource(null)}/>}{detail&&<PayrollDetail row={detail} onClose={()=>setDetail(null)} go={go}/>}</>;
}
const BATCH_STEPS=[
 {id:'sources',label:'选择来源',caption:'工资来源与薪税资格'},
 {id:'previews',label:'预演与采用',caption:'核算、复核和采用'},
 {id:'rows',label:'实际工资项目',caption:'查看本批工资结果'},
 {id:'finish',label:'确认与发布',caption:'确认工资、发布及导出'},
];
const BATCH_SUBJECTS=[['payment','发薪主体'],['tax','报税主体'],['contribution','供款主体']];
const BATCH_TOTALS=[
 ['person_count','工资记录人数'],
 ['cash_gross','现金应发'],
 ['personal_deductions','其他个人扣项'],
 ['employee_withholding','个人代扣合计'],
 ['employee_social','个人社保及公积金'],
 ['income_tax','本批代扣个税'],
 ['net_wage_payable','净工资应付'],
];

function PayrollBatchOverview({batch,positions,tab,onChange}){
 const facts=[['发薪公司',batch.company_name],['工资月',when(batch.period).slice(0,7)],['体系与币种',[systemName(batch.system),batch.currency].filter(Boolean).join(' · ')],
  ...BATCH_SUBJECTS.map(([key,title])=>[title,batch.subjects?.[key]?.name])];
 return <section className="panel payroll-batch-overview">
  <div className="payroll-batch-heading">
   <h2>{payrollDisplayLabel(batch)||'当前工资批次'}</h2>
   <Badge value={batch.status}>{stateName(batch.status)}</Badge>
  </div>
  <dl className="payroll-batch-facts">
   {facts.filter(([,value])=>value&&value!=='—').map(([title,value])=><div key={title}><dt>{title}</dt><dd>{value}</dd></div>)}
  </dl>
  <nav className="payroll-batch-steps" aria-label="本批核算流程">
   {BATCH_STEPS.map(step=><button key={step.id} type="button"
    aria-label={step.label} aria-description={positions[step.id]||step.caption}
    aria-current={tab===step.id?'step':undefined} onClick={()=>onChange(step.id)}>
    <strong>{step.label}</strong><small>{positions[step.id]||step.caption}</small>
   </button>)}
  </nav>
 </section>;
}

function PayrollBatchSummary({summary,currency,system}){
 if(!summary)return null;
 const metrics=BATCH_TOTALS.filter(([key])=>summary[key]!==undefined&&summary[key]!==null);
 if(!metrics.length)return null;
 return <div className="payroll-batch-result-summary" aria-label="本批授权范围汇总">
  <h3>本批授权范围汇总</h3>
  <div className="payroll-batch-totals">
   {metrics.map(([key,title])=><Stat key={key}
    title={key==='employee_social'&&system==='HK_PAYROLL'?'个人强积金':title}
    value={summary[key]} unit={key==='person_count'?'人':currency}/>)}
  </div>
 </div>;
}

function NativeBatch({batch,api,scope,commands,onBack,onAction,onApproval,notify,go,refreshVersion,canFinance}){
 const [tab,setTab]=useState(()=>batch.sources_adopted||batch.status==='confirmed'?'rows':
  ['calculated','reviewed','cancelled'].includes(batch.status)?'previews':'sources');
 const [page,setPage]=useState(1),[pageSize,setPageSize]=useState(10);
 const [q,setQ]=useState(''),[search,setSearch]=useState(''),[domain,setDomain]=useState('');
 const [selected,setSelected]=useState(new Map()),[enrollments,setEnrollments]=useState([]);
 const [preview,setPreview]=useState(null),[error,setError]=useState(null),[review,setReview]=useState(null);
 const [downloading,setDownloading]=useState(false);
 const local={group_id:scope.group_id,company_id:batch.company_id};
 const filter={batch_id:batch.id,period:String(batch.period).slice(0,7),system:batch.system};
 const batchQuery=payrollQuery(local,{...filter,view:'batches',page:1,page_size:1});
 const currentBatch=useRemote(signal=>query(api,'payroll.native.workspace',batchQuery,signal),JSON.stringify([batchQuery,refreshVersion]));
 const actualBatch=list(currentBatch.data?.rows)[0];
 const actions=actualBatch?.allowed_actions||{};
 const status=actualBatch?.status||batch.status;
 const confirmed=status==='confirmed',adopted=confirmed||actualBatch?.sources_adopted===true;
 const editable=!confirmed&&status!=='cancelled';
 const positions={
  sources:status==='draft'&&selected.size?'已选 '+selected.size+' 项':undefined,
  previews:adopted||status==='reviewed'?'已复核':status==='calculated'?'待复核':undefined,
  rows:adopted?'已采用':undefined,
  finish:confirmed?'已确认':adopted?'待确认':undefined,
 };
 const tableView=tab==='sources'?'sources':tab==='previews'?'previews':'rows';
 const body=payrollQuery(local,{...filter,view:tableView,q,page,page_size:pageSize,domain:tableView==='sources'?domain:undefined});
 const state=useRemote(signal=>query(api,'payroll.native.workspace',body,signal),JSON.stringify([body,refreshVersion]));

 const changeTab=next=>{setTab(next);setPage(1);setQ('');setSearch('');setError(null);};
 const reload=()=>{currentBatch.reload();state.reload();};
 const toggle=row=>setSelected(old=>{
  const next=new Map(old),key=sourceKey(row);
  if(next.has(key))next.delete(key);else next.set(key,row);
  return next;
 });
 const generate=async()=>{
  setError(null);
  if(!actualBatch||!actions.preview)return;
  try{
   const input=previewInput(actualBatch,[...selected.values()],enrollments.map(row=>row.id));
   const result=await commands.run('payroll.native.sources.preview',input);
   if(result?.result.preview){setPreview(result.result.preview);changeTab('previews');}
  }catch(cause){setError(cause);}
 };
 const adopt=async row=>{
  const result=await commands.run('payroll.native.sources.adopt',{id:row.id});
  if(result){changeTab('rows');notify?.('已采用到实际工资项目，请复核并确认批次');}
 };
 const send=async row=>{
  const result=await commands.run('system.instance.submit',{group_id:scope.group_id,form_id:row.approval_requirement.form_id,subject_id:String(row.id),values:{subject_id:String(row.id)}});
  if(result)go?.('my/requests');
 };
 const download=async()=>{
  if(!confirmed||!actions.export)return;
  setError(null);setDownloading(true);
  try{
   const result=await query(api,'payroll.native.export',payrollQuery(local,filter));
   saveBase64(result);
   notify?.('已导出本批已确认且当前有权导出的工资');
  }catch(cause){setError(cause);}
  finally{setDownloading(false);}
 };

 const sourceColumns=[
  {key:'select',title:'选择',render:r=><input aria-label={'选择'+(r.full_name||r.id)} type="checkbox" checked={selected.has(sourceKey(r))} onChange={()=>toggle(r)} disabled={!actions.preview||commands.busy}/>},
  {key:'name',title:'人员 / 事项',render:r=><span className="stacked-link"><b>{r.full_name||SOURCE_NAMES[r.domain]}</b><small>{r.person_number}</small></span>},
  {key:'domain',title:'来源',render:sourceDisplay},
  {key:'company_name',title:'公司'},
  {key:'source_amount',title:'来源目标参考',numeric:true,render:r=>r.parameter_only?'参数输入，不额外现金':r.domain==='salary_profile'?'按方案计算':r.domain==='time_report'?'已核分钟来源':moneyText(r.source_amount)},
  {key:'revision',title:'版本'},
 ];
 const previewColumns=[
  {key:'id',title:'预演版本',render:r=><Button onClick={()=>setPreview(r)}>查看预演 #{r.id}</Button>},
  {key:'status',title:'状态',render:r=><Badge>{stateName(r.status)}</Badge>},
  {key:'actions',title:'办理',render:r=><div className="row-actions">
   {editable&&r.allowed_actions?.review&&!r.approval_requirement?.required&&<Button disabled={commands.busy} onClick={()=>setReview(r)}>独立复核</Button>}
   {editable&&r.allowed_actions?.submit_for_approval&&<Button busy={commands.busy} onClick={()=>send(r)}>送审</Button>}
   {editable&&r.approval_requirement?.required&&!r.allowed_actions?.submit_for_approval&&<span>按审批待办复核</span>}
   {editable&&r.allowed_actions?.adopt&&<Button busy={commands.busy} onClick={()=>adopt(r)}>采用到工资</Button>}
  </div>},
 ];
 const resultColumns=[
  {key:'full_name',title:'人员'},{key:'person_number',title:'永久编号'},
  {key:'gross',title:'本次应发',numeric:true,render:r=>moneyText(r.totals?.cash_gross)},
  {key:'deductions',title:'个人扣项',numeric:true,render:r=>moneyText(r.totals?.personal_deductions)},
  {key:'withholding',title:'个人代扣',numeric:true,render:r=>moneyText(r.totals?.employee_withholding)},
  {key:'social',title:batch.system==='HK_PAYROLL'?'个人强积金':'个人社保及公积金',numeric:true,render:r=>moneyText(r.statutory_withholding?.employee_social)},
  ...(batch.system==='CN_PAYROLL'?[{key:'tax',title:'本批代扣个税',numeric:true,render:r=>moneyText(r.statutory_withholding?.income_tax)}]:[]),
  {key:'net',title:'净工资应付',numeric:true,render:r=>moneyText(r.totals?.net_wage_payable)},
  {key:'items',title:'项目',render:r=><Button onClick={()=>setPreview({row:r})}>查看项目</Button>},
 ];

 return <>
  <div className="row-actions payroll-batch-navigation">
   <Button onClick={onBack}>← 返回工资批次</Button>
   <Button onClick={reload}>刷新</Button>
  </div>
  <PayrollBatchOverview batch={actualBatch||batch} positions={positions} tab={tab} onChange={changeTab}/>
  {currentBatch.error&&<ErrorState error={currentBatch.error} retry={reload}/>}
  {standardPolicyExample(batch)&&<Notice>{STANDARD_POLICY_NOTICE}</Notice>}
  {fictionalPolicyExample(batch)&&<Notice tone="warning">{FICTIONAL_POLICY_NOTICE}</Notice>}
  <section className="panel native-payroll-batch">
   {tableView==='rows'&&<PayrollBatchSummary summary={state.data?.summary} currency={batch.currency} system={batch.system}/>}
   {error&&<Notice tone="danger">{error.message}</Notice>}
   {tab==='finish'?<div className="padded compact payroll-batch-finish">
    <h3>确认、发布与导出</h3>
    <Notice>{confirmed?'工资已确认。工资单发布、财务导出和实际支付分别办理。':
     status==='cancelled'?'本批已取消。可在预演与采用查看历史记录。':
     adopted?'工资项目已采用，请按本批审批要求复核确认。':'请先完成预演、独立复核并采用到工资。'}</Notice>
    <div className="row-actions">
     {actions.confirm&&!actualBatch?.approval_requirement?.required&&<Button variant="primary" disabled={commands.busy} onClick={()=>onAction('confirm',actualBatch)}>复核确认</Button>}
     {actions.submit_for_approval&&<Button variant="primary" busy={commands.busy} onClick={()=>onApproval(actualBatch)}>送审确认</Button>}
     {confirmed&&actions.publish&&<Button variant="primary" disabled={commands.busy} onClick={()=>onAction('publish',actualBatch)}>发布工资单</Button>}
     {confirmed&&actions.export&&<Button busy={downloading} onClick={download}>导出本批工资表</Button>}
     {confirmed&&canFinance&&<Button onClick={()=>go('payroll/finance')}>工资付款与申报</Button>}
     {actions.cancel&&<Button disabled={commands.busy} onClick={()=>onAction('cancel',actualBatch)}>取消批次</Button>}
    </div>
   </div>:<>
    {tab==='sources'&&actions.preview&&<div className="padded compact">
     <Notice>来源金额用于核对。预演会结合本月薪税资格、已确认工资和占用，计算本次净差。</Notice>
     <div className="payroll-selected">
      <b>已选 {selected.size} 个来源</b>
      <a className="text-link" href="#payroll/contracts">合同给薪核定与采用说明</a>
      {[...selected.values()].map(row=><button className="tag" key={sourceKey(row)} onClick={()=>toggle(row)}>{row.full_name||sourceDisplay(row)} · {sourceDisplay(row)} ×</button>)}
     </div>
     <details>
      <summary>本批人员的已核薪税资格</summary>
      <p className="subtle">选择本批人员的资格。申报期和供款期以已核批次设置为准。</p>
      <PayrollPicker api={api} scope={{group_id:scope.group_id}} operation="payroll.native.statutory.workspace" kind="enrollment"
       label="参保与纳税资格" value={enrollments} onChange={setEnrollments} multiple system={batch.system}/>
     </details>
     <Button variant="primary" disabled={!selected.size} busy={commands.busy} onClick={generate}>预演工资与法定项目</Button>
    </div>}
    <form className="payroll-filters" onSubmit={event=>{event.preventDefault();setQ(search);setPage(1);}}>
     {tab==='sources'&&<label>来源类别<select aria-label="来源类别" value={domain} onChange={event=>{setDomain(event.target.value);setPage(1);}}>
      <option value="">全部来源</option>
      {Object.entries(SOURCE_NAMES).filter(([key])=>key!=='payroll_calculation').map(([key,title])=><option key={key} value={key}>{title}</option>)}
     </select></label>}
     <label>搜索<input value={search} aria-label="搜索本批来源或记录" onChange={event=>setSearch(event.target.value)}/></label>
     <Button type="submit">查询</Button>
    </form>
    <BusinessTable state={state} columns={tab==='sources'?sourceColumns:tab==='previews'?previewColumns:resultColumns}
     page={page} pageSize={pageSize} setPage={setPage} setPageSize={setPageSize}/>
   </>}
  </section>
  {preview&&<Modal title="核算项目与来源" wide onClose={()=>setPreview(null)}>
   {preview.row?<PayrollDetailContent row={preview.row}/>:<><Badge>{stateName(preview.status)}</Badge><DataTable rows={list(preview.planned?.lines).map((r,i)=>({...r,id:i}))} columns={[{key:'item_name',title:'项目'},{key:'category',title:'性质',render:r=>PAYROLL_CATEGORIES[r.category]},{key:'target',title:'累计目标',numeric:true},{key:'prior_confirmed',title:'原已确认',numeric:true},{key:'delta',title:'本次净差',numeric:true},{key:'source_domain',title:'来源',render:r=>SOURCE_NAMES[r.source_domain]||r.source_domain}]} searchable={false}/><Notice>复核通过后可采用到本批工资。批次确认后可发布工资单。</Notice></>}
  </Modal>}
  {review&&<Modal title="独立复核来源预演" onClose={()=>setReview(null)}>
   <form onSubmit={async event=>{
    event.preventDefault();
    const reviewRef=new FormData(event.currentTarget).get('reason');
    const result=await commands.run('payroll.native.sources.review',{id:review.id,review_ref:reviewRef});
    if(result)setReview(null);
   }}>
    <label>复核依据<input name="reason" required minLength={4}/></label>
    <PrivateCommandFeedback commands={commands}/>
    <div className="modal-actions"><Button onClick={()=>setReview(null)}>返回</Button><Button type="submit" variant="primary" busy={commands.busy}>复核通过</Button></div>
   </form>
  </Modal>}
 </>;
}
function ActionForm({form,commands,onClose,run}){const {kind,row}=form,[reason,setReason]=useState(''),[ack,setAck]=useState(false),names={confirm:'确认工资',cancel:'取消批次',publish:'发布工资单',approve_config:'复核发布配置'};return <Modal title={names[kind]} onClose={onClose}><form onSubmit={e=>{e.preventDefault();const stat=['policy','enrollment','opening','batch_period'].includes(row.kind),op=kind==='confirm'?'batch.confirm':kind==='cancel'?'batch.cancel':kind==='publish'?'slips.publish':stat?'statutory.config.approve':'config.approve',input=kind==='publish'?{batch_id:row.id,publication_ref:reason}:{id:row.id,expected_revision:row.revision,...(kind==='cancel'?{reason}:{})};run(op,input);}}><Notice>{kind==='confirm'?'确认前会重新核验全部来源、原义务余额与规则；工资确认不等于银行已支付。':kind==='cancel'?'释放本批尚未确认的采用占用，保留原历史和已确认工资。':kind==='publish'?'仅发布已确认的工资项目给本人，银行支付另行办理。':'新版本经独立复核后生效，已确认工资保留原版本。'}</Notice>{['cancel','publish'].includes(kind)&&<label>办理依据<input required minLength={4} value={reason} onChange={e=>setReason(e.target.value)}/></label>}<label className="checkbox"><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/>已核对本次范围、版本和依据</label><PrivateCommandFeedback commands={commands}/><div className="modal-actions"><Button onClick={onClose}>返回</Button><Button type="submit" variant="primary" busy={commands.busy} disabled={!ack}>确定办理</Button></div></form></Modal>;}
function PayrollDetail({row,onClose,go}){return <Modal title={row.name||payrollDisplayLabel(row)||CONFIG_NAMES[row.kind]||row.full_name||'薪酬明细'} wide onClose={onClose}>{standardPolicyExample(row)&&<Notice>{STANDARD_POLICY_NOTICE}</Notice>}{fictionalPolicyExample(row)&&<Notice tone="warning">{FICTIONAL_POLICY_NOTICE}</Notice>}{row.error?<Notice tone="danger">{row.error.message}</Notice>:row.items||row.totals?<><PayrollDetailContent row={row}/>{row.person_id&&go&&<Button onClick={()=>go('people/detail/'+row.person_id)}>员工全貌</Button>}</>:row.metadata?<><p>{row.code} · {PAYROLL_CATEGORIES[row.category]}</p><DataTable rows={list(row.metadata.configuration_requirements).map((v,i)=>({id:i,value:v}))} columns={[{key:'value',title:'启用核定条件'}]} searchable={false}/></>:<DataTable rows={Object.entries(row.data||{}).filter(([key])=>!internalConfigKey(key)).map(([key,value])=>({id:key,key,value}))} columns={[{key:'key',title:'配置事项',render:r=>configLabels[r.key]||r.key},{key:'value',title:'内容',render:r=><ConfigContent value={r.value} field={r.key} demo={row.data?.synthetic_only===true||fictionalPolicyExample(row)}/>}]} searchable={false}/>}</Modal>;}
function PayrollDetailContent({row}){return <><div className="facts-grid">{[['现金应发',row.totals?.cash_gross],['个人扣项',row.totals?.personal_deductions],['个人代扣',row.totals?.employee_withholding],['净工资应付',row.totals?.net_wage_payable]].map(([name,v])=><div className="fact" key={name}><span>{name}</span><b>{moneyText(v)} {row.currency||''}</b></div>)}</div><DataTable rows={list(row.items)} columns={[{key:'name',title:'项目',render:r=>r.name||r.code},{key:'category',title:'账册性质',render:r=>PAYROLL_CATEGORIES[r.category]||r.category},{key:'amount',title:'本次金额',numeric:true,render:r=>moneyText(r.amount)}]} searchable={false}/><Notice>本页显示工资义务；资金支付和税供款回执独立保存。</Notice></>;}

const configLabels={name:'配置名称',rule_scope:'核算范围',minimum_guard_review:'最低工资核验',minimum_wage_review:'最低工资核验',minimum_wage_standard:'最低工资适用标准',minimum_wage_review_required:'必须核验最低工资',classification_verified:'给薪分类已核',coverage:'法定最低工资适用',non_working_cash:'非工作时间给薪',other_work_minutes:'另核受指示工作分钟',working_minutes:'工资保障工作分钟',required_total_cash:'最低保证现金合计',hourly_rate:'适用每小时工资',official_pack:'官方参数包',source_urls:'官方资料',employer_rate_source:'单位费率来源',annual_extension_source_status:'年度延续原文核查',assessment_basis:'单位及人员核定依据',allocation_basis:'工资分摊依据',enabled_systems:'已启用算薪体系',actual_relationship_key:'法律关系编号',actual_employer_key:'法律雇主',pay_subject_key:'发薪主体',tax_subject_key:'税款主体',contribution_subject_key:'供款主体',parameters:'人员工资参数',inputs:'输入变量',rules:'工资项目与公式',wage_tags:'工资范围核定',source_treatments:'来源待遇',statutory_applicability:'法定适用资格',statutory_requirements:'法定义务要求',days:'逐日工资与排除',periods:'逐期参保与费用参数',type:'政策类型',brackets:'累计税档',scope_by_item:'计入与排除范围',deductible_codes:'税前扣除项目',policy_id:'已核政策版本',opening_id:'已核期初版本',subject_key:'税或供款主体',plan_key:'参保或纳税计划',cumulative_start_period:'累计费用资格起始月',tax_period:'预计扣税月',contribution_period:'供款归属月',expected_payment_date:'预计支付日',cutoff_period:'期初截止月',income:'累计收入',deductible:'累计个人险金扣除',basic:'基本费用',special:'专项等扣除',other:'其他扣除',tax_recognized:'已核扣税目标',employee_target:'个人供款已核目标',employer_target:'雇主供款已核目标',document_hash:'凭据摘要',source_locator:'资料定位',employee_rate:'个人费率',employer_rate:'雇主费率',employee_cap:'个人供款上限',employer_cap:'雇主供款上限',lower:'下限',upper:'上限',rate:'税率',quickDeduction:'速算扣除',formula:'公式',code:'项目编码',unit:'单位',key:'参数编码',value:'核定值',source:'取数来源',status:'状态',state:'核定状态',reason:'依据',evidence_ref:'核定凭据',hk_adw:'香港平均工资',cn_average:'内地平均工资',cn_annual_leave:'内地年假工资',ordinary_wage:'正常工资基数',eligible_wages:'计入工资',excluded_wages:'排除工资',excluded_days:'排除日数',ordinary_wages:'正常工资',date:'日期',source_ref:'来源依据'};
const internalConfigKey=k=>['compiled','synthetic_only','all_synthetic','mock_notifications','legal_effect','policy_values'].includes(k);
function ConfigContent({value,field,demo=false}){if(value===null)return <span>{field==='upper'?'明确无上限':'未核定 / 未提供'}</span>;if(typeof value!=='object'){const labels={include:'计入',exclude:'排除',not_applicable:'不适用',pending_review:'待核',true:'是',false:'否',CN_PAYROLL:'中国内地',HK_PAYROLL:'中国香港',profile:'工资档案',time_report:'已核考勤',approved:'已核准'};return <span>{labels[String(value)]||(demo?String(value).replaceAll('全虚构','演示').replaceAll('虚构','演示').replaceAll('虚拟','演示'):String(value))}</span>;}return <details className="payroll-config-detail"><summary>{Array.isArray(value)?value.length+'项记录':Object.keys(value).filter(k=>!internalConfigKey(k)).length+'项设置'}</summary><dl>{Object.entries(value).filter(([key])=>!internalConfigKey(key)).map(([key,v])=><React.Fragment key={key}><dt>{Array.isArray(value)?'第'+(Number(key)+1)+'项':configLabels[key]||key}</dt><dd><ConfigContent value={v} field={key} demo={demo}/></dd></React.Fragment>)}</dl></details>;}
