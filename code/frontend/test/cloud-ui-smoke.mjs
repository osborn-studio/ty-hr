// Current browser smoke using the real cloud server and a freshly seeded in-memory database.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {chromium} from 'playwright';
import {createCloudApp} from '../../app/cloud-server.mjs';
import {withTx} from '../../app/db.mjs';
import {seed as seedWorkspace} from '../../app/services/test-workspace.mjs';
import {seed as seedAccounts} from '../../app/services/test-accounts.mjs';
import {upgradeDemo} from '../../app/services/organization.mjs';
import {seedOctober} from '../../app/services/advanced-time-demo.mjs';

for (const name of ['DATABASE_URL', 'CONTROL_URL', 'PGLITE_DATA_DIR']) {
  assert.equal(process.env[name], undefined, '此测试只接受全新的内存库，请清除 ' + name);
}
const executablePath = process.env.TYHR_TEST_BROWSER_EXECUTABLE || chromium.executablePath();
assert.ok(existsSync(executablePath), '请安装 Playwright Chromium，或设置 TYHR_TEST_BROWSER_EXECUTABLE');
assert.ok(existsSync(new URL('../../dist/index.html', import.meta.url)), '请在 code 目录先运行 npm run build');
process.env.NODE_ENV = 'test';
process.env.TYHR_DATA_MODE = 'pglite_demo';
process.env.TYHR_ESIGN_ALLOW_LIVE = '0';
delete process.env.TYHR_FRONTEND_DIR;
const app=await createCloudApp();
const checks=[];
let browser;
try{
  assert.equal(app.db.driver,'pglite');
  const password='Ty9!'+randomBytes(8).toString('base64url');
  const fixture=async(fn,input={})=>withTx(app.db,tx=>fn(tx,{userId:9000,input,passwordFactory:()=>password}));
  await app.db.exec(`
    INSERT INTO sys_account(id,login,display_name) OVERRIDING SYSTEM VALUE
      VALUES(9000,'tyhr_fixture_init','测试初始化');
    INSERT INTO sys_data_scope(id,name,combinator)
      VALUES(9000,'测试初始化范围','intersection');
    INSERT INTO sys_user_role(user_id,role_id,data_scope_id,effective_from,grant_kind,grant_reason)
      VALUES(9000,10,9000,'2020-01-01','ROLE','disposable test');
  `);
  const workspace=await fixture(seedWorkspace,{confirm_synthetic:true});
  await fixture(seedAccounts,{group_id:workspace.group_id,confirm_synthetic:true,include_work_area_assignments:true});
  await fixture(upgradeDemo);
  await fixture(seedOctober,{confirm_synthetic:true});
  const employee=(await app.db.query("SELECT a.login FROM sys_account a JOIN ty_test_account_profile p ON a.id=p.account_id WHERE p.profile_code='store_staff' AND p.person_id IS NOT NULL ORDER BY a.id LIMIT 1")).rows[0]?.login;
  assert.ok(employee);
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+app.server.address().port;
  const homepage=await fetch(origin+'/');
  assert.equal(homepage.status,200);
  assert.match(homepage.headers.get('content-security-policy'),/script-src 'self'/);
  const html=await homepage.text();
  const asset=html.match(/<script[^>]+src="(\/assets\/[^"]+)"/)?.[1];
  assert.ok(asset);
  const entry=await fetch(origin+asset);
  assert.equal(entry.status,200);
  assert.match(entry.headers.get('content-type'),/javascript/);
  assert.match(entry.headers.get('cache-control'),/immutable/);
  for(const path of ['/livez','/readyz','/app/people'])assert.equal((await fetch(origin+path)).status,200,path);
  assert.equal((await fetch(origin+'/assets/does-not-exist.js')).status,404);
  assert.equal((await fetch(origin+'/api/v2/query/hr.workspace')).status,401);
  checks.push('Node 22 单服务 HTML/真实哈希资源、深链接、缓存、CSP、健康检查和 API 401');
  browser=await chromium.launch({headless:true,executablePath});
  const errors=[];
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(/violates.*Content Security Policy/i.test(m.text()))errors.push(m.text());});
  const login=async(target,user)=>{
    await target.goto(origin);
    await target.getByLabel('账号',{exact:true}).fill(user);
    await target.getByLabel('密码',{exact:true}).fill(password);
    await target.getByRole('button',{name:'进入工作台'}).click();
    await target.getByRole('heading',{name:/工作从这里开始/}).waitFor({timeout:15000});
  };
  const go=async(target,route,heading)=>{
    await target.evaluate(hash=>{location.hash=hash;},route);
    await target.getByRole('heading',{name:heading,exact:typeof heading==='string'}).first().waitFor({timeout:10000});
  };
  await login(page,'demo');
  checks.push('真实认证与全权限演示工作台');
  await go(page,'people','人事花名册');
  const row=page.locator('main table tbody tr').first();
  const person=row.locator('button.person-link').first();
  await person.waitFor({timeout:10000});
  await person.click();
  await page.getByRole('heading',{name:'员工全貌',exact:true}).waitFor();
  checks.push('真实花名册加载并穿透人员全貌');
  await go(page,'organization','人事组织架构');
  await page.getByRole('button',{name:/香香鱼米品牌公司/}).first().waitFor({timeout:10000});
  const split=page.getByRole('separator',{name:'调整组织图与人员详情宽度'});
  await split.waitFor();
  const oldWidth=await split.getAttribute('aria-valuenow');
  await split.focus();
  await page.keyboard.press('ArrowRight');
  assert.notEqual(await split.getAttribute('aria-valuenow'),oldWidth);
  checks.push('组织节点由真实数据库加载，可用键盘调整分栏');
  const views = [
    ['payroll/setup/items', '工资项目设置', 'payroll.setup.workspace', 'items'],
    ['payroll/setup/schemes', '工资方案设置', 'payroll.native.workspace', 'configs'],
    ['payroll/setup/profiles', '员工工资档案', 'payroll.setup.workspace', 'profiles'],
    ['payroll', '薪酬管理', 'payroll.native.workspace', 'batches'],
    ['attendance/schedule', '排班工作台', 'time.workspace', 'schedule'],
    ['attendance/daily', '考勤日报', 'time.workspace', 'daily'],
    ['attendance/monthly', '考勤月报', 'time.workspace', 'monthly'],
  ];
  for (const [route, heading, operation, view] of views) {
    const query = page.waitForResponse(response => response.url().endsWith('/api/v2/query/' + operation)
      && response.ok() && (!view || response.request().postDataJSON()?.view === view), {timeout:14000});
    try {
      await Promise.all([query, go(page, route, heading)]);
    } catch (error) {
      throw new Error(route + ' 真实业务接口未就绪', {cause:error});
    }
    checks.push(route+' 页面真实查询');
  }
  const mobile=await browser.newPage({viewport:{width:390,height:844},isMobile:true});
  mobile.on('pageerror',e=>errors.push(e.message));
  await login(mobile,employee);
  assert.equal(await mobile.getByRole('button',{name:'打开业务导航'}).getAttribute('aria-expanded'),'false');
  assert.equal(await mobile.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await go(mobile,'payroll','暂无访问权限');
  checks.push('员工手机门户独立、无全页横滚和薪酬管理直达受限');
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({node:process.version,driver:app.db.driver,passed:checks.length,checks}));
}catch(error){console.error('完成的验收步骤',JSON.stringify(checks));throw error;}
finally{
  await browser?.close();
  if(app.server.listening)await new Promise(r=>{app.server.closeAllConnections();app.server.close(r);});
  await app.stopBackgroundWorkers?.();
  await app.db.close();
}
