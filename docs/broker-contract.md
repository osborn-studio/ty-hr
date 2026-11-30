# 领域REST/Broker契约 V1

本契约由 ty-hr 定义。云数据库适配器须显式配置能力、查询和命令三个地址及服务端凭据。外部地址使用 HTTPS，经过运维核准的同机侧车可使用回环 HTTP。浏览器只访问同源 Node，数据库口令和 Broker 服务凭据保存在服务端。

## 启动和身份

`TYHR_DATA_MODE=broker`不创建PostgreSQL连接、PGlite、物理帐套数据库或后台Node子进程。单个Node进程提供React构建、登录与业务REST。正式PostgreSQL模式使用`TYHR_DATA_MODE=postgres`和`DATABASE_URL`。未指定连接会失败；`pglite_demo`只允许明确的非生产隔离演示。

GET能力探针须返回：

```json
{"protocol":"tyhr-domain-port/1","atomic_commands":true,"session_identity":true,"scoped_authorization":true,"idempotency":true,"decimal_strings":true}
```

千问整套系统移植验收启用 `TYHR_BROKER_REQUIRE_FULL_READINESS=1`。适配器还须返回 `ready: true` 和 `operations: [{ "name": "auth.session", "kind": "query" }, ...]`。适配器在自身持久化和依赖就绪时声明 `ready`，并根据实际注册的处理器生成 `operations`。Node 按当前版本核对认证、查询和命令的完整覆盖及操作类型。可在仓库的 `code/` 目录导出当前版本需要的清单供比对。

```sh
node --input-type=module -e "import { describeBrokerOperations } from './app/broker-app.mjs'; console.log(JSON.stringify(describeBrokerOperations(), null, 2))"
```

探针只核对声明。千问沙盒仍须分别验证真实处理器的授权、原子性、并发和回执。`/livez` 检查 Node 存活，`/readyz` 重新校验适配器，探针失败后暂停请求转发，直到探针重新成功。Node 对每个业务请求先调用 `auth.session`，取得服务端绑定的 `userId`。业务命令须在同一原子执行中重新验证有效会话、角色、范围、字段、状态及版本。

认证操作包括 `auth.login`、`auth.session`、`auth.me`、`auth.capabilities`、`auth.password` 和 `auth.logout`。提供者负责口令摘要、限流、过期及吊销，并对照 PostgreSQL 模式验证 React 登录及改密行为。浏览器以 `Authorization: Bearer <token>` 发送会话。`auth.session` 的结果返回 `status: "ok"`、正安全整数 `userId` 和初始口令标志 `mustChange`，或返回 `status: "missing"`、`"expired"`、`"revoked"`。提供者以会话决定操作者。平台只提供表 CRUD 时，增设支持领域事务和会话授权的网关或 RPC。

## 查询和命令

查询请求POST至配置的查询地址；命令POST至命令地址：

```json
{"protocol":"tyhr-domain-port/1","name":"leave.adjustment.apply","input":{"id":123},"context":{"userId":7,"sessionToken":"SERVER_BOUND_SESSION"},"request_id":"trace-uuid","operation_id":"STABLE_OPERATION_UUID"}
```

`operation_id`仅命令必需，客户端通过`Idempotency-Key`提供并保留至得到确定回执。Node生成追踪号不代替业务幂等号。经济义务还必须有稳定来源根，不能以换操作号规避重复发放。所有金额及额度为精确Decimal字符串，日期、分钟、时区和版本显式。

查询返回`{"result":...}`。命令还返回：

```json
{"result":{"adjustment":{"id":123,"status":"applied"}},"receipt":{"operation_id":"STABLE_OPERATION_UUID","atomic":true}}
```

命令原子完成当前授权、基线校验、状态/余额更改、业务幂等记录及outbox。失败整组回滚；同号同内容重试返回原结果但重验当前读取授权；同号不同内容冲突。过期、撤权、字段权限变化不得借旧回执下载历史敏感载荷。提供者应提供按原操作号对账能力及稳定业务回执，不能要求失败后换号。

可确定的业务拒绝通过 HTTP 4xx 和 `{ "error": { "code": "E_TY_CONFLICT", "message": "对外可见的拒绝原因" } }` 返回。消息只包含用户可见的业务信息。命令遇到网络超时、非契约错误响应、无效 JSON、丢失或不匹配回执时，Node 返回 `E_BROKER_EXECUTION_UNKNOWN`。保留原编号，通过 `system.command.status` 或相应业务的对账查询核实，避免重发产生重复影响。查询失败返回错误，保留页面原有数据或错误状态。服务凭据保存在服务端环境配置；客户端拒绝跟随重定向。

## Node入口

POST `/api/v2/query/{registered_name}`用于只读查询；POST `/api/v2/command/{registered_name}`用于所有持久写入。表单体直接为input。即便“预演”会创建待复核意图，也必须使用command（例如`leave.adjustment.preview`）。未登记名称及任意SQL接口不开放。

现有REST兼容映射和领域注册表逐模块迁移，未开放的路径明确404，不能调用旧页面或返回模拟成功。Broker客户端及HTTP壳已用独立回环提供者验证；具体千问/钉钉云数据库尚须接实际契约进行沙盒适配，不能据此宣称已经外部实连。

应用端支持按注册操作传输并授权读取附件。目标沙盒应验证 8 MiB 附件的整程传输、摘要一致、租户隔离和凭据托管，以及入口请求和响应配额。Broker 模式的公开登录入口列表为空，SSO 和集成回调入口返回 503，后台任务由提供者侧承接。正式启用这些能力前，分别验证企业单点登录、签名回调和防重放、待办和提醒投递、招聘与电子签同步、薪资参数脚本审批与执行等任务的实际运行结果。
