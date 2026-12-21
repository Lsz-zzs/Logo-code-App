# 「收集管家」微信小程序 · 部署与上线方案

> 代码基线：`1750d0ca8e590a04ffb2a35f044450347a621424`（`work-collector-miniapp/`）
> 文档性质：**方案与核对文档**。本文不代表已部署、已上传体验版或已提审；沙箱内无 AppID、云环境、真实模板与微信客户端，所有环境相关动作均标注「待用户环境验证」。
> 本次只读核对范围：`README.md`、`docs/deployment.md`、`project.config.json`、`cloudfunctions/*/package.json`、`cloudfunctions/scheduler/config.json`、`tools/db/*`、`cloudfunctions/common/lib/{actor,constants,subscribe}.js`、`cloudfunctions/{scheduler,worker,exportSvc,fileSvc,msgSvc,taskAdmin}/index.js`、`miniprogram/{app.js,app.json,utils/config.js,services/cloud.js,pages/mine/index.js}`。
> 沙箱内实际执行（只读，未改代码）：`npm test`→178/178；`npm run check`→91 JS / 48 JSON / 结构通过；`npm run check:rules`→10 集合 / 29 索引 / 4 条关键查询覆盖；`npm run bench` 因根依赖未安装（未执行 `npm install`，避免改动工作区）提示缺少 `exceljs`，未复跑。

---

## 0. 一页结论

| 维度 | 结论 | 说明 |
| --- | --- | --- |
| 方案完备性 | 可执行 | 102 个编号项（77 个部署/验收步骤 + 25 个检查项），覆盖环境、数据层、函数、配置、客户端、验收、上线、回滚 |
| 数据层 | 可落地 | 10 集合 / 29 索引 / 全集合 `read=false,write=false` 与 `tools/db/*.json` 一致；控制台需手工创建 |
| 云函数 | 可落地（有前置） | 9 函数 + `common` 打包，`npm ci --omit=dev` + `prepare:functions` + “所有文件”上传；**`wx-server-sdk 4.0.3` 运行时兼容性待验证** |
| 客户端 | 待用户环境 | 沙箱无法编译/预览/上传体验版，AppID 与 `CLOUD_ENV` 仍为占位 |
| 发布 | **NO-GO（当前）** | 11 条真机/云 AC、2000×30 导出 60s、订阅消息、内容安全权限、隐私指引与类目均未闭环 |
| 文档一致性 | 发现 17 处不一致 | 见 §9；其中索引表漏 4 条、`config/app.limits` 不生效、worker 调用面表述、`dailyMaintenance` 手工执行建议不可执行，属于会误导部署的项 |

---

## 1. 环境准备

> 责任角色：`用户/业务方`=提供主体、资质、模板、openid；`运维`=本文执行方；`开发`=代码侧配合；`测试`=验收执行。

### 1.1 步骤

| # | 事项 | 操作路径 | 预期结果 / 证据 | 责任 |
| --- | --- | --- | --- | --- |
| E1 | 确认小程序主体与 AppID | 微信公众平台 `mp.weixin.qq.com` → 设置 → 基本设置 | 已认证主体；记录 AppID（`wx` 开头 18 位）；AppSecret 只保存在密码库，**不入库、不写入任何受控文件** | 用户 |
| E2 | 名称查重 | 公众平台 → 设置 → 基本设置 → 小程序名称 | “收集管家”可用，或确定备用名；改名会影响登录页/标题文案（`app.json` `navigationBarTitleText`），改名需同步改文案（本阶段不改代码） | 用户 |
| E3 | 选择服务类目并提交资质 | 公众平台 → 设置 → 基本设置 → 服务类目 | 类目建议“教育 → 教育信息服务”或“工具 → 办公”（以平台可选项与主体资质为准）；审核状态为“已通过”。**内容安全接口要求已认证 + 类目匹配** | 用户 |
| E4 | 开通云开发并创建测试环境 | 开发者工具 → 云开发 → 开通 → 新建环境，命名如 `collector-test` | 环境状态“可用”，记录环境 ID（形如 `collector-test-9gxxxx`） | 用户/运维 |
| E5 | 创建正式环境 | 同上，命名如 `collector-prod` | 独立环境 ID；**两套环境不共用集合与存储** | 用户/运维 |
| E6 | 记录环境与套餐 | 云开发控制台 → 设置 → 环境/套餐 | 两个环境 ID、套餐类型、到期时间写入部署记录（不要写进 Git） | 运维 |
| E7 | 核对套餐与配额（含存储容量） | 云开发控制台 → 资源/用量、计费 | 见 §8.3 容量测算：2000 人 × 30 文件在 10MB 上限下理论峰值 **600GB**，2MB 均值也约 **120GB**；必须在开通前确定套餐或按量额度，否则上传到中后期会因存储额度失败 | 用户/运维 |
| E8 | 申请内容安全接口权限 | 公众平台 → 开发管理 → 接口设置 → 内容安全 | `security.imgSecCheck` / `security.msgSecCheck` 可用；未开通时同步检测调用会失败（代码为 fail-open 仅记标记，见 `P2-09`），**合规风险需用户书面确认** | 用户 |
| E9 | 配置隐私保护指引 | 公众平台 → 设置 → 服务内容声明 → 用户隐私保护指引 | 声明收集：姓名、部门、学号、手机号、用户选择的文件、openid；用途、保留期（180 天）与 `pages/common/privacy` 文案一致；状态“已生效” | 用户 |
| E10 | 申请订阅消息模板 | 公众平台 → 功能 → 订阅消息 → 公共模板库 | **只需 2 个模板**：①截止/任务提醒（字段建议 `thing1` 任务名、`time2` 截止时间、`thing3` 提示）②退回/修改通知（同结构，`thing3` 放退回原因）。催办复用这两个模板（见 §4.1、§9-I9），**没有独立“催办”模板**；记录模板 ID 与真实字段 key | 用户 |
| E11 | 取首个管理员 openid | 管理员用微信扫码进入小程序（需先完成 E12 或临时开发者权限）→ 登录一次 → 云开发控制台 → 数据库 → `users` → 复制该行 `_id` | 得到 `o` 开头的 openid（28 位左右）；该值将写入 `config/app.adminWhitelist` | 用户/运维 |
| E12 | 配置体验成员与开发者权限 | 公众平台 → 管理 → 成员管理 → 体验成员/项目成员 | 测试与验收人员被加入体验成员；开发者被加入项目成员（可上传代码） | 用户 |

### 1.2 环境准备核对点

- [ ] 两个环境 ID 均可用，且 `miniprogram/utils/config.js → CLOUD_ENV` 只指向当前要发布的环境。
- [ ] AppSecret 未出现在仓库任何文件（`git grep -n "secret"` 为空即通过）。
- [ ] 订阅消息模板字段与代码默认 `thing1/time2/thing3` 一致；不一致时必须改 `cloudfunctions/common/lib/subscribe.js` 的 `buildData`（属代码改动，本阶段不做）。
- [ ] 隐私指引中的联系方式、保留期限已由业务方书面确认（默认 180 天仅写在文档，代码未做自动清理）。

---

## 2. 云开发初始化（集合 / 规则 / 索引 / 存储）

> 控制台路径统一为：微信开发者工具 → 顶部「云开发」→ 选择环境 → 「数据库」/「存储」。
> 所有对象名**必须逐字一致**，代码中集合名为常量（`cloudfunctions/common/lib/constants.js → COLLECTIONS`）。

### 2.1 10 个集合（D1–D2）

| # | 集合 | 用途 | 关键主键 |
| --- | --- | --- | --- |
| 1 | `users` | 用户资料与角色缓存 | `_id = openid` |
| 2 | `tasks` | 任务主表（draft/published/closed/archived） | 自增 ID |
| 3 | `submissions` | 名单行 = 应交记录 | `_id = taskId__userId` |
| 4 | `submission_files` | 附件票据/结果/软删除 | `_id = f_{taskId}_{ts}_{rand}` |
| 5 | `reminders` | 提醒配置快照（`taskAdmin` 建/改任务时 `syncReminderConfig` 写入） | `_id = taskId` |
| 6 | `reminder_logs` | 提醒/催办/退回日志（幂等） | `_id = 幂等键` |
| 7 | `messages` | 站内消息（必达通道） | `_id = 幂等键` |
| 8 | `exports` | 导出任务与文件元数据 | 自增 ID |
| 9 | `audit_logs` | 审计日志（只写） | 自增 ID |
| 10 | `config` | 全局配置 `app` 与作业锁 `job_lock_*` | 固定 `_id` |

操作步骤：

| # | 操作 | 预期 |
| --- | --- | --- |
| D1 | 云开发控制台 → 数据库 → 集合管理 | 看到“集合管理”列表；若为首次，列表为空 |
| D2 | 逐个“新建集合”，输入上表 10 个名称（不要用“示例集合”） | 列表出现 10 个集合，名称完全一致（区分下划线） |

### 2.2 安全规则（D3）

对每个集合：集合行 → 「权限设置」→ 选「自定义安全规则」→ 粘贴：

```json
{
  "read": false,
  "write": false
}
```

| # | 操作 | 预期 |
| --- | --- | --- |
| D3 | 10 个集合逐一设置上述规则并保存 | 每个集合权限列显示“自定义安全规则”；客户端 `wx.cloud.database()` 直接读写全部返回权限错误（这是预期，客户端只走云函数） |

> 注意：不要选“所有用户可读”或“仅创建者可读写”预设，否则等于放开客户端直连，与 `tools/db/collections.json` 声明不符。

### 2.3 29 条索引（D4–D9）

> 控制台：集合 → 「索引管理」→ 「新建索引」→ 填索引名 → 逐行添加字段与排序 → 保存。索引名与字段顺序**必须一致**（`[R]` 为 `indexes.json → required` 中的关键查询，缺一即 `npm run check:rules` 失败）。

| # | 集合 | 索引名 | 字段（顺序敏感） | 用途 |
| --- | --- | --- | --- | --- |
| 1 | users | `idx_role_status` | `role` asc, `status` asc | 成员选择/全员快照 |
| 2 | users | `idx_created` | `createdAtMs` asc | 用户分页 |
| 3 | users | `idx_status_created` | `status` asc, `createdAtMs` asc | 活跃用户快照 |
| 4 | tasks | `idx_status_deadline` **[R]** | `status` asc, `deadlineMs` asc | `closeTasks` 截止置位扫描 |
| 5 | tasks | `idx_status_created` | `status` asc, `createdAtMs` desc | 管理端任务列表 |
| 6 | tasks | `idx_created` | `createdAtMs` desc | 任务排序 |
| 7 | tasks | `idx_status_closed_notify` **[R]** | `status` asc, `closedNotified` asc, `closedNotifyTouchedAtMs` asc | 截止通知续跑轮转 |
| 8 | submissions | `idx_task_status` | `taskId` asc, `status` asc | 统计/名单 |
| 9 | submissions | `idx_task_updated` | `taskId` asc, `updatedAtMs` desc | 名单排序/导出扫描 |
| 10 | submissions | `idx_user_updated` | `userId` asc, `updatedAtMs` desc | 我的任务 |
| 11 | submissions | `idx_task_revision_deadline` | `taskId` asc, `status` asc, `revisionDeadlineMs` asc | 任务内超期修改 |
| 12 | submissions | `idx_status_revision_deadline` **[R]** | `status` asc, `revisionDeadlineMs` asc | 跨任务修改期过期扫描 |
| 13 | submissions | `idx_search` | `searchKey` asc | 姓名/部门/学号搜索（**命中存疑，见 §9-I15**） |
| 14 | submission_files | `idx_submission_status` | `submissionId` asc, `status` asc | 附件列表/必填校验 |
| 15 | submission_files | `idx_task_status` | `taskId` asc, `status` asc | 导出清单 |
| 16 | submission_files | `idx_ticket_expire` **[R]** | `status` asc, `ticketExpireAtMs` asc | 超时票据清理 |
| 17 | submission_files | `idx_uploaded` | `uploadedAtMs` asc | 按上传时间扫描 |
| 18 | reminders | `idx_task_user` | `taskId` asc, `userId` asc | 提醒配置快照（集合实际有写入，索引照建） |
| 19 | reminder_logs | `idx_task_user_created` | `taskId` asc, `userId` asc, `createdAtMs` desc | 10 分钟限频 |
| 20 | reminder_logs | `idx_task_type_created` | `taskId` asc, `type` asc, `createdAtMs` desc | 日志汇总 |
| 21 | reminder_logs | `idx_created` | `createdAtMs` desc | 全局日志 |
| 22 | messages | `idx_user_created` | `userId` asc, `createdAtMs` desc | 消息列表 |
| 23 | messages | `idx_user_read` | `userId` asc, `readAtMs` asc | 未读数 |
| 24 | messages | `idx_user_biz` | `userId` asc, `bizKey` asc | 消息幂等 |
| 25 | messages | `idx_task_type_biz` | `taskId` asc, `type` asc, `bizKey` asc | 截止通知对账 |
| 26 | exports | `idx_task_created` | `taskId` asc, `createdAtMs` desc | 导出历史 |
| 27 | exports | `idx_status_expire` | `status` asc, `expireAtMs` asc | 导出过期清理 |
| 28 | audit_logs | `idx_target` | `targetType` asc, `targetId` asc | 审计检索 |
| 29 | audit_logs | `idx_created` | `createdAtMs` desc | 审计时间序 |

| # | 操作 | 预期 |
| --- | --- | --- |
| D4 | 建 users 3 条（1–3） | 索引列表 3 条，状态“生效中” |
| D5 | 建 tasks 4 条（4–7） | 4 条生效；`idx_status_closed_notify` 字段顺序不可调换 |
| D6 | 建 submissions 6 条（8–13） | 6 条生效；第 12 条是 `1750d0c` 新增，必须建 |
| D7 | 建 submission_files 4 条（14–17） | 4 条生效 |
| D8 | 建 reminder_logs 3 条（19–21）+ reminders 1 条（18） | 4 条生效 |
| D9 | 建 messages 4 条（22–25）+ exports 2 条（26–27）+ audit_logs 2 条（28–29） | 8 条生效；9 个集合合计 29 条 |

### 2.4 云存储目录与权限（D10）

| 项 | 要求 | 依据 |
| --- | --- | --- |
| 权限 | 存储 → 权限设置 → “仅创建者可读写”（**必须手动确认，不能依赖默认值**） | `README` §9、`docs/deployment.md` §7；默认可能是“所有用户可读”，会导致附件可被任意人用 fileID 读取 |
| 附件目录 | `attachments/{env}/{taskId}/{openid}/{ruleKey}/{timestamp}-{rand}.{ext}` | `cloudfunctions/fileSvc/index.js:251-252` |
| 导出目录 | `exports/{env}/{taskId}/{exportId}.{xlsx\|csv}` | `cloudfunctions/exportSvc/index.js:183-184` |
| `{env}` 来源 | `config/app.env`（缺省 `test`） | 同上；**该字段真实影响存储路径前缀**，prod 必须写 `prod` 或真实环境标识 |
| 管理员下载 | 不开放公共读；由 `fileSvc.getFileUrl` 换 2 小时临时链接 | `LIMITS.tempUrlTtlMs` |
| 容量告警 | 存储 → 用量 → 设置告警阈值（建议 70%/85%） | 见 §8.3 |

| # | 操作 | 预期 |
| --- | --- | --- |
| D10 | 存储 → 权限设置改为“仅创建者可读写”；确认目录为空即可，目录由上传自动创建 | 权限列显示“仅创建者可读写”；用非上传者账号访问 fileID 应失败（待真机验证） |

### 2.5 初始化核对点（D11）

| # | 操作 | 预期输出 |
| --- | --- | --- |
| D11 | 本地 `cd work-collector-miniapp && npm run check:rules` | 三行：`✓ 集合 10 个，全部 read=false / write=false`、`✓ 索引 29 个，引用集合均存在`、`✓ 关键查询 4 条，均有索引前缀覆盖`（沙箱已复跑，结果一致） |

> 该命令只校验仓库内 JSON 声明，**不能证明控制台已建**。控制台需人工核对：10 个集合、每集合索引条数与上表一致、10/10 权限为自定义 false。

---

## 3. 云函数部署

### 3.1 函数清单与依赖（F1）

| # | 函数 | 依赖 | 部署包特征 |
| --- | --- | --- | --- |
| 1 | `auth` | `wx-server-sdk 4.0.3` + `@collector/common` | 小 |
| 2 | `taskUser` | 同上 | 小 |
| 3 | `taskAdmin` | 同上 | 小 |
| 4 | `fileSvc` | 同上 | 小 |
| 5 | `submitSvc` | 同上 | 小 |
| 6 | `msgSvc` | 同上 | 小 |
| 7 | `exportSvc` | 同上 + `exceljs 4.4.0` | 最大（ExcelJS） |
| 8 | `scheduler` | 同上 | 小 + `config.json` 触发器 |
| 9 | `worker` | 同上 | 小 |
| — | `common` | 无外部依赖（纯逻辑） | 不单独部署，复制进 9 个函数 |

| # | 操作 | 预期 |
| --- | --- | --- |
| F1 | `for d in auth taskUser taskAdmin fileSvc submitSvc msgSvc exportSvc scheduler worker; do test -f cloudfunctions/$d/package-lock.json && echo "$d ok"; done` | 9 行 `ok`（lock 文件齐全，`npm ci` 可用） |

### 3.2 本地打包（F2–F3）

```bash
cd work-collector-miniapp
for dir in auth taskUser taskAdmin fileSvc submitSvc msgSvc exportSvc scheduler worker; do
  (cd cloudfunctions/$dir && npm ci --omit=dev)
done
npm run prepare:functions
```

| # | 操作 | 预期输出 |
| --- | --- | --- |
| F2 | 执行上面的 `npm ci --omit=dev` 循环 | 每个目录输出 `added N packages`，退出码 0；`cloudfunctions/*/node_modules/wx-server-sdk` 存在 |
| F3 | `npm run prepare:functions` | 9 行 `✓ <函数名> -> node_modules/@collector/common` + `共处理 9 个云函数。` |

核对点：

```bash
ls cloudfunctions/exportSvc/node_modules/@collector/common/index.js
ls cloudfunctions/auth/node_modules/wx-server-sdk/package.json
```

两行均存在才可上传。`@collector/common` 目录必须是**实体目录**（不是指向 `../common` 的软链），否则上传后报 `Cannot find module '@collector/common'`。

### 3.3 上传顺序与运行配置（F4–F10）

> 工具内：左侧「云开发」→「云函数」→ 右键函数目录 → **上传并部署：所有文件**。
> **不要选“上传并部署：云端安装依赖”**（`file:` 依赖在云端无法解析）。

| # | 函数 | 顺序理由 | 建议超时 | 建议内存 | 运行环境 |
| --- | --- | --- | --- | --- | --- |
| F4 | `auth` | 登录是所有链路入口，先部署便于验证环境 | 10s | 256MB | Nodejs 16.13 或 18.15（待验证，见 §3.5） |
| F5 | `taskUser`、`taskAdmin` | 建任务/发布依赖 | 30s | 256MB | 同上 |
| F6 | `fileSvc`、`submitSvc`、`msgSvc` | 上传/提交/消息 | 30s | 256MB | 同上 |
| F7 | `exportSvc` | ExcelJS + 600 次分页查询，最易超时 | **60s** | **512MB**（不足时 1024MB） | 同上 |
| F8 | `worker` | 内部预算 40s（`BUDGET_MS=40000`） | **60s** | **512MB** | 同上 |
| F9 | 逐个设置运行配置 | 控制台 → 云函数 → 函数 → 版本与配置 → 超时/内存 → 保存 | — | — | — |
| F10 | `scheduler`（最后部署，见 F11 触发器） | 触发器会立即开始跑，必须在 §4 配置完成后启用 | **60s** | **512MB** | 同上 |

| # | 操作 | 预期 |
| --- | --- | --- |
| F9 补充 | 对每个函数执行 F9 的配置动作并记录到部署记录 | 9 个函数的超时/内存与上表一致（控制台“版本与配置”可复核） |
| F10 | 上传 `scheduler` → 再右键「上传触发器」（或在控制台 → 云函数 → scheduler → 触发器 → 新建，逐条粘贴） | 触发器列表 3 条，见 §3.4 |

> 说明：仓库**未声明**任何函数级超时/内存（无 `config.json` 中的运行时字段），上表是部署动作，不是代码内置值。60s 为云开发事件型函数常见上限，若控制台可选更高值，`exportSvc` 可放宽到 120s 作为兜底。

### 3.4 scheduler 三个触发器（F11）

`cloudfunctions/scheduler/config.json` 实际内容：

| 名称 | cron（7 段：秒 分 时 日 月 周 年） | 频率 | 作用 |
| --- | --- | --- | --- |
| `closeTasks` | `0 */5 * * * * *` | 每 5 分钟 | 截止置位、`pending→overdue`、`submitted→submitted_locked`、写 `task_closed`；补扫修改期过期 |
| `scanReminders` | `0 */10 * * * * *` | 每 10 分钟 | 阈值提醒（订阅尽力 + 站内必达 + 幂等），单轮 ≤300 人 / ≤30 任务 |
| `dailyMaintenance` | `0 10 3 * * * *` | 每日 03:10 | 票据/导出清理、僵死导出置失败、图片 pending 降级、统计对账、名单续跑、存量迁移 |

| # | 操作 | 预期 |
| --- | --- | --- |
| F11 | 上传触发器后，控制台 → 云函数 → scheduler → 触发器 | 3 条，名称与 cron 完全一致；等 10 分钟在「日志」看到 `[scheduler] closeTasks {...}` 与 `scanReminders {...}`；`dailyMaintenance` 次日 03:10 出现 |

> 触发器时区为 UTC+8；日志里若只有 `E_FORBIDDEN 仅允许定时触发器调用`，说明触发器未生效或手动调用方式错误（该函数**只接受 `event.Type === 'Timer'`**，见 §9-I11）。

### 3.5 wx-server-sdk 4.0.3 运行时兼容性（待验证）

| 事实 | 证据 |
| --- | --- |
| 9 个函数均锁定 `wx-server-sdk 4.0.3`，其传递依赖 `@cloudbase/node-sdk 3.19.1`、`protobufjs ^7.2.4` | `cloudfunctions/*/package.json`、`package-lock.json` |
| 本地仅做过 API 存在性验证（`init/database/getWXContext/callFunction/uploadFile/deleteFile/getTempFileURL/openapi`），未在真实运行时执行 | `README` §10 |
| 云函数运行时可选 Nodejs 版本与 4.x 的 `engines` 约束未在本仓库声明 | `package.json` 无 `engines` |

**验证方法（待用户环境验证）**：`auth` 部署后，在控制台「云端测试」用 `{"action":"login"}` 调用（无 openid 时应返回 `{ ok:false, code:"E_AUTH_REQUIRED" }`，而不是模块加载错误）；再在小程序真机调用一次登录。若出现 `SyntaxError`/`Cannot find module`/`node:xxx` 报错，优先把运行时切到 Nodejs 18.15，仍失败则记录错误码并回退方案（升级/降级 SDK 属代码改动，本阶段不做）。

### 3.6 环境变量

- 代码中**没有任何 `process.env` 读取**（`grep -rn "process.env" cloudfunctions --include=*.js` 为空），因此不需要配置函数环境变量。
- 云函数通过 `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })` 绑定**部署所在环境**：把函数部署到哪个环境就作用于哪个环境，test/prod 必须各部署一套。
- 架构文档提到的 `ADMIN_OPENIDS` 引导变量在代码中不存在，管理员只认 `config/app.adminWhitelist`（见 §9-I5）。

---

## 4. 配置与种子数据

### 4.1 `config/app` 字段（S1）

| 字段 | 类型 | 必填 | 生效性（已核对代码） | 说明 |
| --- | --- | --- | --- | --- |
| `env` | string | 是 | **生效**：`fileSvc`/`exportSvc` 用作云存储路径前缀，缺省 `test` | prod 必须写正式环境标识 |
| `adminWhitelist` | string[] | 是 | **生效**：`common/lib/actor.js:77` 实时判定角色；为空则管理端不可用 | 至少 1 个 openid；增删立即生效，无需重新登录 |
| `contentCheckEnabled` | boolean | 否 | **生效**：`taskAdmin`/`auth` 返回给前端的开关；缺省 true | 关闭后不调内容安全（合规风险） |
| `subscribeTemplates.deadline.templateId` | string | 是 | **生效**：`subscribe.js:getTemplate`，空串/`PLACEHOLDER` 前缀视为未配置 | 截止/催办提醒 |
| `subscribeTemplates.deadline.page` | string | 是 | **生效**：订阅消息落地页，默认 `pages/user/task-detail/index` | 点击消息进入详情 |
| `subscribeTemplates.revision.templateId` | string | 是 | **生效** | 退回/催办提醒 |
| `subscribeTemplates.revision.page` | string | 是 | **生效** | 同上 |
| `limits.maxParticipants` / `maxExportRows` / `maxFilesPerTask` | number | 否 | **不生效**：`actor.js:72` 合并后无消费点，业务全部使用 `C.LIMITS` 常量 | 改配置不会改变上限，见 §9-I6 |

> 与 `tools/db/seed-config.mjs` 写入内容一致（`env/adminWhitelist/contentCheckEnabled/subscribeTemplates/limits`），无额外字段。

### 4.2 写入 `config/app`（S2–S3）

**方式 A：脚本（推荐，可复现）**

```bash
cd work-collector-miniapp
npm i --no-save @cloudbase/node-sdk
CLOUDBASE_ENV=<环境ID> \
CLOUDBASE_SECRET_ID=<腾讯云SecretId> \
CLOUDBASE_SECRET_KEY=<腾讯云SecretKey> \
node tools/db/seed-config.mjs \
  --admin=<管理员openid> \
  --template-deadline=<截止提醒模板ID> \
  --template-revision=<退回提醒模板ID>
```

> 用 `--no-save` 而不是文档里的 `npm i -D`，避免改写 `package.json`/`package-lock.json` 造成工作区脏（见 §9-I5）。
> 密钥只放在当前 shell 环境变量里，不要写进 `.env` 或脚本文件；执行完 `unset`。

预期输出：

```text
✓ 已写入 config/app
{
  "env": "<环境ID>",
  "adminWhitelist": ["oXXXX..."],
  "contentCheckEnabled": true,
  "subscribeTemplates": { "deadline": {...}, "revision": {...} },
  "limits": { "maxParticipants": 2000, "maxExportRows": 2000, "maxFilesPerTask": 30 }
}
```

若出现 `! adminWhitelist 为空，管理端不可用`，说明 `--admin` 没传，需重跑。

**方式 B：控制台手填**（无密钥时）

控制台 → 数据库 → `config` → 新增记录 → 文档 ID 填 `app` → 粘贴：

```json
{
  "env": "<环境ID>",
  "adminWhitelist": ["oXXXXXXXXXXXXXXXX"],
  "contentCheckEnabled": true,
  "subscribeTemplates": {
    "deadline": { "templateId": "", "page": "pages/user/task-detail/index" },
    "revision": { "templateId": "", "page": "pages/user/task-detail/index" }
  },
  "limits": { "maxParticipants": 2000, "maxExportRows": 2000, "maxFilesPerTask": 30 }
}
```

| # | 操作 | 预期 |
| --- | --- | --- |
| S2 | 执行方式 A 或 B（**test 与 prod 各执行一次**） | 控制台 `config` 集合出现 `_id=app` 文档，字段与上表一致 |
| S3 | 控制台打开该文档复核 | `adminWhitelist` 非空；`env` 与当前环境一致；两个 `templateId` 非空；JSON 无多余 `_id` 字段冲突 |

### 4.3 小程序端配置（S4）

`miniprogram/utils/config.js` 当前值：

```js
CLOUD_ENV: 'YOUR_CLOUD_ENV_ID',
SUBSCRIBE_TEMPLATE_IDS: { deadline: '', revision: '' },
SUBSCRIBE_FIELD_KEYS: { title: 'thing1', deadline: 'time2', remark: 'thing3' },
APP_VERSION: '1.0.0',
PRIVACY_UPDATED_AT: '2026-12-21'
```

| # | 操作 | 预期 |
| --- | --- | --- |
| S4 | 替换 `CLOUD_ENV` 为真实环境 ID；填入两个模板 ID；按真实模板核对字段 key；`PRIVACY_UPDATED_AT` 改为隐私指引生效日 | 该文件仅本地/发布分支修改；改完 `wx.cloud.init` 不再打印“云环境 ID 尚未配置”警告（`services/cloud.js:16-18`） |

> 客户端模板 ID 只用于 `wx.requestSubscribeMessage`（`pages/mine/index.js:91`、`pages/user/task-detail/index.js:303`）；为空时点击“开启提醒”提示“管理员尚未配置订阅消息”，服务端提醒仍写站内消息并记 `skipped_no_template`。

### 4.4 页面路径核对（S5）

`app.json` 实际 11 个页面（与 `16-docs-index.md` §5.2 一致）：

| # | 路径 | 角色 |
| --- | --- | --- |
| 1 | `pages/login/index` | 公共 |
| 2 | `pages/profile/index` | 公共 |
| 3 | `pages/user/tasks/index` | 用户 |
| 4 | `pages/user/task-detail/index` | 用户 |
| 5 | `pages/messages/index` | 公共 |
| 6 | `pages/mine/index` | 公共 |
| 7 | `pages/admin/tasks/index` | 管理 |
| 8 | `pages/admin/task-edit/index` | 管理 |
| 9 | `pages/admin/task-stats/index` | 管理 |
| 10 | `pages/admin/participants/index` | 管理 |
| 11 | `pages/common/privacy/index` | 公共 |

tabBar：`custom: true`，4 项（任务/管理/消息/我的），首项按角色切换；自定义组件目录 `miniprogram/custom-tab-bar/` 存在，`npm run check` 已校验。

| # | 操作 | 预期 |
| --- | --- | --- |
| S5 | 核对订阅模板落地页填的是 `pages/user/task-detail/index`（带 `?taskId=`） | 点击订阅消息能进入任务详情（待真机） |

### 4.5 全局上限口径（S6）

以下值来自 `cloudfunctions/common/lib/constants.js → LIMITS`（客户端 `miniprogram/utils/constants.js` 为同步副本，`tests/constants.test.js` 校验一致性）：

| 项 | 值 | 影响 |
| --- | --- | --- |
| 单任务参与人 | 2000 | 发布/追加/全员快照上限 |
| 导出行数 | 2000 | 超出需分批 |
| 单人附件数 | 30 | 发布时校验 `sum(maxCount) ≤ 30` |
| 单文件大小 | 类型默认 10MB；全局 `maxFileSizeMB=20` | 见 §9-I17 |
| 上传票据 TTL | 2 小时 | 确认上传超时即拒绝 |
| 临时链接 TTL | 2 小时 | 导出链接 2 小时（需求写 24h，偏差 D-1） |
| 导出文件保留 | 7 天 | 由 `dailyMaintenance` 清理 |
| 导出僵死 | 10 分钟 | 自动置 failed |
| 修改期默认 | 24 小时 | 退回后窗口 |
| 催办限频/上限 | 10 分钟 / 200 人 | — |
| 提醒单轮 | 300 人 / 30 任务；截止通知 10 任务/轮、15s 预算 | 2000 人截止通知需多轮 |

| # | 操作 | 预期 |
| --- | --- | --- |
| S6 | 与业务方确认上表口径；如需调整，改 `constants.js` 并同步小程序副本（属代码改动，本阶段不做） | 业务方书面确认；`npm test` 仍 178/178 |

### 4.6 迁移与种子执行顺序（S7）

新环境是空库，**无需迁移**；以下顺序针对“已有数据的老环境升级”，按依赖先后执行：

| 顺序 | 项目 | 触发方式 | 说明 |
| --- | --- | --- | --- |
| 1 | `users.privacyAgreedAtMs` | `dailyMaintenance` 自动分页补 `0`（每轮 ≤2000），或控制台批量补 | 补 0 后用户下次登录必须重新同意隐私；未补时缺失字段按 `0` 处理（`actor.js:33`），同样拦截 PII |
| 2 | `tasks.closedNotified` + `closeEpoch` | `dailyMaintenance → migrateLegacyTasks`（每轮 ≤2000） | 历史 `closed` 任务默认置“已通知”，避免升级当天批量补发；需要补发的任务把 `closedNotified` 置 false |
| 3 | `tasks` 需重发截止通知 | 把 `closeEpoch` 置 0，下一轮 `closeTasks` 递增 | 重开再关闭会生成新 `bizKey`（`task_closed:{taskId}:e{epoch}`） |
| 4 | `submissions` 超期修改 | `closeTasks` 每 5 分钟 + `dailyMaintenance` 兜底；可调 `worker {"job":"expireRevisions"}` 立即补扫 | 单轮 ≤1000 行，`truncated=true` 需再次调用 |
| 5 | `messages` 去重核对 | 控制台按 `userId + bizKey` 抽查 | 新版本用确定性 `_id` 防重 |

| # | 操作 | 预期 |
| --- | --- | --- |
| S7 | 新环境：确认 `users`/`tasks` 为空 → 跳过；老环境：先备份 → 手动触发一次 `dailyMaintenance`（等触发器或次日 03:10）→ 抽查 3 条用户与 3 个已截止任务 | `privacyAgreedAtMs` 为数字（0 或时间戳）；`closedNotified` 为布尔；`closeEpoch ≥ 1` |

### 4.7 配置与触发器的启用顺序（S8）

| # | 操作 | 原因 |
| --- | --- | --- |
| S8 | 顺序固定为：集合/规则/索引 → `config/app` → 云函数（除 scheduler）→ 小程序端配置 → 最后上传 scheduler 触发器 | 触发器一启用就会读 `config/app` 并写库；先配置后启用可避免首轮大量 `E_*` 噪音日志与误发消息 |

---

## 5. 小程序端（微信开发者工具）

> **沙箱无法执行本节**：无 AppID、无微信开发者工具 GUI、无微信客户端。以下步骤均需在用户环境执行，本文不声称已验证。

| # | 操作 | 具体做法 | 预期 |
| --- | --- | --- | --- |
| M1 | 导入项目 | 开发者工具 → 导入 → 目录选 `work-collector-miniapp/` → AppID 填真实值（或先选测试号再改） | 项目面板出现 `miniprogram/` 与 `cloudfunctions/` 两棵树；`project.config.json` 的 `miniprogramRoot`/`cloudfunctionRoot` 被识别 |
| M2 | 替换 AppID | 打开 `project.config.json`，`appid` 由 `wx0000000000000000` 改为真实 AppID；或工具「详情 → 基本信息 → AppID」修改（会写回该文件） | 工具右上角显示真实 AppID；`git status` 出现该文件改动——**不要提交**，见 §9-I8 |
| M3 | 确认基础库与编译设置 | 详情 → 本地设置：基础库 ≥ **2.16.1**（`project.config.json` 为 `libVersion: 3.3.4`）；ES6 转 ES5 开、增强编译开、上传时压缩关（`minified:false`） | 编译无“基础库过低”提示 |
| M4 | 编译 | 工具「编译」；如提示 npm 相关，可忽略（`nodeModules:false`，客户端无第三方依赖，**不需要“构建 npm”**） | 控制台无红色报错；首屏为登录页（未登录） |
| M5 | 云环境联调 | 确认 `miniprogram/utils/config.js → CLOUD_ENV` 已替换；编译后登录一次 | 控制台无“云环境 ID 尚未配置”警告；`users` 出现当前 openid 记录 |
| M6 | 上传体验版 | 工具右上角「上传」→ 版本号 `1.0.0`、备注（如“部署联调版”）→ 公众平台 → 管理 → 版本管理 → 开发版本 → 「选为体验版」 | 开发版本列表出现该版本；体验版二维码可扫码 |
| M7 | 真机预览 | 工具「预览」→ 手机扫码；重点验证 iOS 日期解析、`chooseMessageFile`、`openDocument`、`shareFileMessage`、自定义 tabBar 角色切换 | 与 `docs/deployment.md` §8 的 30 条冒烟逐条对应；结果记录到验收表 |

> 最低基础库版本建议在小程序后台「设置 → 基本设置 → 基础库最低版本」同步设置为 2.16.1，否则低版本用户会看到代码兜底提示（`services/cloud.js` 的 `wx.cloud` 缺失分支）。

---

## 6. 验收与压测

### 6.1 11 条真机/云 AC（阻塞发布）

来源：`13-acceptance.md` §3.3。全部标「待用户环境验证」，当前**未通过**。

| # | AC | 级别 | 内容 | 补测方式 | 通过判据 |
| --- | --- | --- | --- | --- | --- |
| Q1 | A-01 | P0 | 未登录打开 → 登录页、不展示任务数据 | 真机冷启动 + 清除缓存 | 首屏为 `pages/login/index`，无任务卡片闪现 |
| Q2 | H-09 | P0 | 点击订阅消息进入任务详情 | 真机授权后等 1h 提醒 | 收到服务通知，点击进入对应 `taskId` 详情 |
| Q3 | J-06 | P0 | 提交后 5 秒内管理端可见 | 双端真机计时 | 用户提交后 ≤5s 管理端进度页刷新可见 |
| Q4 | K-02 | P0 | Excel/WPS 打开不乱码、可筛选 | 导出后桌面打开 | 列头中文正常、可筛选、无乱码 |
| Q5 | K-03 | P0 | 转发到文件传输助手 | 真机 `shareFileMessage` | 文件成功转发且可打开 |
| Q6 | K-05 | P1 | 2000 人导出 ≤60s | 云环境压测（见 Q10） | 云函数耗时 ≤60s，无超时失败 |
| Q7 | K-09 | P1 | csv 用 Excel 打开不乱码 | 桌面打开 | BOM 生效、中文正常 |
| Q8 | L-06 | P0 | 弱网提交提示与重试、不出现“假已提交” | 工具弱网 + 真机 | 失败提示可重试，刷新后状态未变“已提交” |
| Q9 | M-01 | P0 | 首屏 ≤1.5s | 性能面板/真机 | 冷启动到首屏可交互 ≤1.5s |
| Q10 | M-02 | P0 | 10MB 上传成功率与失败提示 | 真机真实网络 | 成功上传并可预览；超限有明确提示 |
| Q11 | M-03 | P1 | 统计页 2000 人 ≤2s | 压测任务打开进度页 | 五卡数据 ≤2s 渲染完成 |

> 另有 3 条“无法验证”（C-06 需求前置互斥、M-05 iOS/Android 打开 doc/xlsx、M-06 低版本降级提示），不阻塞但需产品/设备条件。

### 6.2 2000 人 × 30 文件导出 60s 与 600 次查询（Q12）

**测试数据构造（关键）**：“全员”只快照**已登录且未停用**的普通用户，无法凭空生成 2000 个真实微信账号。建议在 **test 环境**直接向 `users` 写入 2000 条测试用户（`_id` 为 `test_` 前缀的伪 openid、`role=user`、`status=active`、`profileComplete=true`），再用 `scopeType=assigned` + 这 2000 个 `_id` 建任务。名单物化与导出只读 `users`/`submissions`，不校验 openid 真实性；**仅限 test 环境，prod 禁止**。

| # | 操作 | 记录项 | 判据 |
| --- | --- | --- | --- |
| Q12-1 | test 环境写入 2000 条 `users` 测试记录 | 写入条数 | 2000 |
| Q12-2 | 管理员建任务：指定 2000 人、2 个附件分组、`sum(maxCount) ≤ 30`、截止 ≥10 分钟后 | `tasks.rosterCount` | 发布后 `rosterState=ready`、`rosterCount=2000` |
| Q12-3 | 构造 60000 条 `submission_files`（可用脚本直写 test 库，字段 `taskId/submissionId/userId/status=active/uploadedAtMs`） | 条数 | 60000 |
| Q12-4 | 管理员真机触发导出 → 云开发控制台 → 云函数 → `exportSvc` → 日志 | 单次 `create` 耗时；`exports` 文档 `createdAtMs → updatedAtMs` | ≤60s；`status=done`；`size` 合理 |
| Q12-5 | 同一次导出前后记录「数据库监控 → 请求次数」差值 | 查询次数 | 与 `10`/`12` 的“624 读 / 600 页”基线同量级；显著偏离需排查循环 |
| Q12-6 | 导出文件人工打开 | 行数/列/分组数量 | 2000 行（未交者也占行）、文件清单与五桶统计一致 |

> 本地参照值：`npm run bench` 记录 `totalMs 343–351ms`（内存库组装），`10`/`12` 记录 2000×30 导出 24.2s（内存库、624 读 / 600 页）、云端推算 18–48s。**这些都不是线上耗时**，对外引用必须带“测试基线，非生产结论”。
> 若实测超 60s：先看 `exportSvc` 日志里分页耗时占比；代码已支持 csv 兜底，可先降级格式；改异步 worker 属代码改动，本阶段不做。

### 6.3 索引命中（Q13）

| 检查 | 方法 | 判据 |
| --- | --- | --- |
| 索引是否创建 | 控制台逐集合核对索引名/字段/顺序（§2.3 表） | 29/29 一致 |
| 关键扫描是否命中 | `closeTasks`（`status+deadlineMs`）、截止通知（`status+closedNotified+closedNotifyTouchedAtMs`）、修改期过期（`status+revisionDeadlineMs`）、票据清理（`status+ticketExpireAtMs`）四类各跑一轮，记录耗时与“数据库请求次数” | 2000 人任务单轮扫描耗时不随总行数线性增长；无“全集合扫描”告警（如控制台有慢查询/性能分析入口，导出其截图作为证据） |
| 搜索索引存疑项 | 管理端名单搜索关键词，观察耗时；对照 `taskAdmin/index.js:703` 使用无锚点 `db.RegExp({options:'i'})` | 若耗时随集合增大明显上升，说明 `idx_search` 未命中；需改前缀匹配或接受现状（记为已知项，不改代码） |

> 云开发控制台若无 `explain` 能力，以“建索引前后同一查询耗时对比 + 数据库请求次数”作为替代证据，并在部署记录中注明方法。

### 6.4 租约/事务双实例并发（Q14）

| 步骤 | 操作 | 判据 |
| --- | --- | --- |
| Q14-1 | test 环境建一个已截止、200 人的任务，令 `closedNotified=false`、`closedNotifyCount=0` | 任务状态符合 |
| Q14-2 | 控制台「云端测试」对 `worker` 同时发起两次 `{"job":"notifyClosedTask","taskId":"<id>"}`（两次快速点击） | 两次均返回成功或其中一次 `pendingNotify`；`messages` 中该任务 `task_closed` 条数 **正好 200**，无重复 `_id` |
| Q14-3 | 检查 `tasks.closedNotifyLeaseUntilMs`、`closedNotifyCount` | 结束后 `closedNotified=true`、`closedNotifyCount=200`、`leaseUntilMs=0` |
| Q14-4 | 并发提交同一份材料（`submitSvc.submit` 同一 `baseVersion`） | 仅一次成功，另一次 `E_CONFLICT`；`version` 只 +1 |
| Q14-5 | 并发 `closeTasks` 与 `notifyClosedTask` | 无重复消息；日志无“租约获取失败”导致的永久 `closedNotified=false` |

### 6.5 内容安全权限与回调（Q15）

| 项 | 现状（代码事实） | 需用户环境验证 |
| --- | --- | --- |
| 文本检测 | `msgSecCheck` 同步，`contentCheckEnabled=false` 时不调用 | 违规文本被拒；正常文本放行 |
| 图片同步检测 | ≤1MB 图片在 `confirmUpload` 调 `imgSecCheck`，命中 87014 则删除云文件、票据 `rejected` | 需要接口权限；无权限时表现为 fail-open（仅记标记） |
| 图片异步检测 | >1MB 或同步不可用 → `mediaCheckAsync`，状态 `media_check=pending` | 需要接口权限 |
| 异步结果回调 | **仓库未实现回调云函数**；需公众平台「开发管理 → 消息推送」配置 HTTP 服务再写库 | 未接则 24h 后 `dailyMaintenance` 降级 `unknown`，转人工复核 |
| 人工复核 | 管理端进度页 → 更多 → 图片复核，可查看/通过/下架 | `pending/unknown` 对他人隐藏，管理员可见“待审核 + 数量” |

判据：上传 >1MB 图片 → 详情显示“待审核”；导出对应行标注“（待审核）”；复核“下架”后 `submissions.status` 回写、五桶统计闭合。

### 6.6 订阅消息实际下发（Q16）

| 步骤 | 操作 | 判据 |
| --- | --- | --- |
| Q16-1 | `config/app` 两个模板 ID 已填；用户端点“开启提醒”并同意 | `users.subQuota[templateId]` 增加 |
| Q16-2 | 把任务截止设为 1 小时内，等 `scanReminders`（每 10 分钟） | `reminder_logs` 出现 `status=sent`（订阅通道）与站内消息；用户收到服务通知 |
| Q16-3 | 未授权用户 | 记录 `43101` 或 `skipped_no_template`，站内消息仍送达 |
| Q16-4 | 管理员退回并填原因 | 用户收到 revision 模板消息（`thing3` 为退回原因），点击进入详情 |
| Q16-5 | 催办 | 复用 deadline/revision 模板（按行状态选择），10 分钟内重复催办显示“已跳过” |

### 6.7 验收执行顺序

| # | 顺序 | 内容 |
| --- | --- | --- |
| Q17 | 1 | `docs/deployment.md` §8 的 30 条冒烟（登录→资料→建任务→发布→上传→提交→退回→催办→统计→导出→截止→延期→提醒→越权→…→修改期落库） |
| Q18 | 2 | 11 条真机/云 AC（§6.1） |
| Q19 | 3 | 压测与并发（§6.2–6.4）、内容安全与订阅（§6.5–6.6） |
| Q20 | 4 | 记录证据：截图/导出文件/云函数日志/耗时表，归档到验收记录 |

---

## 7. 上线流程

| # | 阶段 | 操作 | 说明/判据 |
| --- | --- | --- | --- |
| R1 | 提审前自检 | 完成 §8 检查表全部勾选，go/no-go 为 GO | 任一阻断项未清 → 不提审 |
| R2 | 提交审核 | 公众平台 → 管理 → 版本管理 → 开发版本 → 「提交审核」；填写功能页面、测试账号（管理员 + 普通用户各一）、类目 | 审核单号生成；测试账号需能走通“建任务→上传→提交→导出” |
| R3 | 审核期配置 | 确认 prod 云环境、`config/app`、触发器、订阅模板、内容安全均已就绪 | 审核员可能直接触发上传与导出 |
| R4 | 发布 | 审核通过 → 「发布」；如需灰度，选择「分阶段发布」（按比例放量，观察崩溃/错误率） | 线上版本号与提交一致 |
| R5 | 灰度观察 | 观察云函数错误率、`E_*` 分布、触发器执行、存储增长；建议至少观察 1 个 `dailyMaintenance` 周期 | 错误率与基线无显著抬升 |
| R6 | 回滚 | 小程序：版本管理 → 「版本回退」到上一线上版本；云函数：控制台 → 云函数 → 版本与配置 → 版本记录 → 回滚到上一版本；配置：改回 `config/app`（立即生效，无需发版） | 回滚后 10 分钟内核心链路恢复 |
| R7 | 数据备份与保留 | 上线前对 prod 做一次全量导出备份（`users/tasks/submissions/submission_files/reminder_logs/messages/exports/audit_logs/config`）；确认控制台是否提供数据库回档及保留天数（以套餐为准） | 备份文件离线保存；**180 天保留是政策口径，代码未实现自动清理**（仅导出文件 7 天由 `dailyMaintenance` 删除） |
| R8 | 监控告警 | 云开发 → 监控：函数调用次数/错误率/耗时 P99、数据库读写、存储容量；触发器失败；订阅消息配额；设置告警接收人（值班手机/企业微信） | 告警规则截图归档；故障排查入口见 §7.1 |

### 7.1 故障排查入口

| 现象 | 入口 | 首查项 |
| --- | --- | --- |
| 页面空白/请求全失败 | 开发者工具 Console + 云开发 → 云函数日志 | `CLOUD_ENV` 是否替换；环境 ID 是否存在 |
| `Cannot find module '@collector/common'` | 云函数日志 | 是否用“所有文件”上传；`prepare:functions` 是否执行 |
| 管理端无“管理”tab | 数据库 `config/app.adminWhitelist` | openid 是否精确匹配；改后无需重新登录 |
| 提醒不发 | `reminder_logs`、`scanReminders` 日志 | 模板 ID、`43101`、`skipped_no_template`、10 分钟限频 |
| 截止不生效 | `tasks` + `closeTasks` 日志 | 触发器是否存在；`status/deadlineMs` |
| 通知未发完 | `tasks.closedNotified/closedNotifyCount/closedNotifyCursor` | 15s 预算续跑；租约是否残留 |
| 导出一直生成中 | `exports.status/updatedAtMs`、`exportSvc` 日志 | 10 分钟僵死自动置 failed；60s 超时 |
| 统计对不上 | `tasks.rosterState`、`dailyMaintenance` 日志 | 名单是否 building；用管理端“修复名单” |
| 内容安全异常 | `submission_files.mediaCheck` | 权限是否开通；pending 是否积压 |

---

## 8. 上线检查表、Go/No-Go 与成本

### 8.1 上线检查表（逐项勾选）

| # | 检查项 | 方式/命令 | 预期证据 | 责任 | 勾选 |
| --- | --- | --- | --- | --- | --- |
| C1 | 真实 AppID 已配置且未入库 | 工具详情页 / `git status` | AppID 截图；`project.config.json` 无真实值提交 | 用户/开发 | [ ] |
| C2 | 主体认证、类目、名称均通过 | 公众平台后台 | 三处状态截图 | 用户 | [ ] |
| C3 | 隐私保护指引已生效且与页面一致 | 后台 + 真机隐私页 | 指引截图 + 页面截图 | 用户 | [ ] |
| C4 | 两个云环境可用、套餐与存储额度确定 | 云开发控制台 | 环境 ID 与套餐截图 | 用户/运维 | [ ] |
| C5 | 10 个集合已创建 | 控制台数据库 | 集合列表截图 | 运维 | [ ] |
| C6 | 10/10 安全规则为 `read:false/write:false` | 控制台权限列 | 截图（10 张或合成图） | 运维 | [ ] |
| C7 | 29 条索引已创建且字段顺序一致 | 控制台索引管理 | 逐集合索引截图 | 运维 | [ ] |
| C8 | 4 条关键索引覆盖 | `npm run check:rules` | 三行输出 | 运维 | [ ] |
| C9 | 存储权限“仅创建者可读写” | 控制台存储权限 | 截图 | 运维 | [ ] |
| C10 | 9 个云函数部署成功（所有文件） | 云函数列表 | 9 个函数“正常”状态截图 | 开发 | [ ] |
| C11 | 函数超时/内存按表配置 | 版本与配置 | 9 条配置截图 | 运维 | [ ] |
| C12 | `wx-server-sdk 4.0.3` 运行时可用 | `auth` 云端测试 + 真机登录 | 返回 `E_AUTH_REQUIRED` 而非模块错误 | 开发 | [ ] |
| C13 | 3 个触发器生效 | 触发器列表 + 10 分钟日志 | 触发器截图 + 日志 | 运维 | [ ] |
| C14 | `config/app` 已写入（test/prod 各一份） | 控制台/seed 输出 | 文档截图；`adminWhitelist` 非空 | 运维 | [ ] |
| C15 | 客户端 `CLOUD_ENV`/模板 ID 已替换 | `utils/config.js` | 文件 diff（不提交） | 开发 | [ ] |
| C16 | 管理员 openid 生效 | 真机角色切换 | 首 tab 为“管理”的截图 | 测试 | [ ] |
| C17 | 30 条冒烟全通过 | `docs/deployment.md` §8 | 逐条结果表 | 测试 | [ ] |
| C18 | 11 条真机/云 AC 全通过 | §6.1 | 逐条证据 | 测试 | [ ] |
| C19 | 2000×30 导出 ≤60s、约 600 查询 | §6.2 | 耗时表 + 日志 | 测试 | [ ] |
| C20 | 租约/事务双实例并发无重复 | §6.4 | 消息条数 = 名单人数 | 测试 | [ ] |
| C21 | 订阅消息真实下发（含 43101 降级） | §6.6 | `reminder_logs` + 通知截图 | 测试 | [ ] |
| C22 | 内容安全权限生效/回调方案确认 | §6.5 | 接口返回截图；合规确认书 | 用户/开发 | [ ] |
| C23 | 备份已完成、回档能力已确认 | 控制台/导出 | 备份文件清单 | 运维 | [ ] |
| C24 | 180 天保留与导出 7 天已书面确认 | 邮件/会议纪要 | 确认记录 | 用户 | [ ] |
| C25 | 监控告警已配置并验证一次 | 云开发监控 | 告警规则 + 测试告警 | 运维 | [ ] |

### 8.2 Go / No-Go 门槛

| 门槛 | 通过条件 | 当前 |
| --- | --- | --- |
| G1 环境 | C1–C4 全部勾选 | 未通过（无 AppID/环境） |
| G2 数据层 | C5–C9 全部勾选，`check:rules` 通过 | 部分（仓库声明通过，控制台未建） |
| G3 云函数 | C10–C13 全部勾选 | 未通过 |
| G4 配置 | C14–C16 全部勾选 | 未通过 |
| G5 真机验收 | C17–C18 全部通过 | 未通过（11 条待验） |
| G6 性能与并发 | C19–C20 通过 | 未通过 |
| G7 平台合规 | C21–C25 通过 | 未通过 |
| **提审（R2）** | G1–G7 全部通过 | **NO-GO** |
| **对外宣称“已上线”** | 发布完成 + 灰度观察通过 | **NO-GO** |

### 8.3 成本估算（标注：估算，需以控制台计费页为准）

资源模型（按“1 个 2000 人任务/月、人均 30 文件”估算）：

| 资源 | 计算 | 量级 |
| --- | --- | --- |
| 附件文件数 | 2000 × 30 | 60,000 个/任务 |
| 附件存储 | 60,000 × 均值 2MB | **≈120GB/任务** |
| 附件存储（上限） | 60,000 × 10MB | **≈600GB/任务** |
| 导出文件 | 2000 行 xlsx | 数 MB/次，保留 7 天 |
| 云函数调用 | 上传/确认/列表/提交/统计/轮询 ≈ 每人 20–30 次 + 导出 | 4–6 万次/任务 |
| 数据库读 | 导出约 600 次分页/次；统计聚合、名单翻页 | 10 万+ 次/任务 |
| 定时触发器 | `closeTasks` 288/天 + `scanReminders` 144/天 + 日维护 1/天 | ≈1.3 万次/月 |
| 订阅消息 | 每用户每模板 1 次授权 = 1 次发送 | 与提醒人数同阶 |

结论与建议：

1. **存储是主要成本与风险项**：即使按 2MB 均值，单任务 120GB 已远超常见套餐的初始存储额度（通常为 GB 级），必须提前购买存储包/按量额度并配置 70%/85% 告警。
2. 计算费用 = 各资源用量 × 当期单价（云函数调用/资源使用、数据库读写、存储容量与下行流量、CDN）。**本文不给出具体单价**，请在云开发控制台「计费/套餐」页用当期价目表核算，并把核算截图附到部署记录。
3. 降本手段（不改代码即可）：收紧单文件大小上限（需改常量，属代码改动）、按人限 5–10 个附件、压缩图片后上传、按学期归档并清理历史任务附件。
4. 若按 10MB 上限满量上传，成本将按 5 倍量级上升，**必须在业务侧明确“人均文件数 × 单文件大小”的实际预期后再定套餐**。

---

## 9. 文档一致性核对（只读，不修改文件）

> 已独立核对仓库实际代码/配置；与 `16-docs-index.md` §6 重叠处标注「同 16」并补充证据行号。**未修改任何文件**。

| # | 不一致 | 证据（文件:行） | 影响 | 修订建议 |
| --- | --- | --- | --- | --- |
| I1 | 索引表漏 4 条：`deployment.md` 表格仅覆盖 25 条，缺 `users.idx_status_created`、`tasks.idx_created`、`reminder_logs.idx_created`、`reminders.idx_task_user`；未提 `reminders` 集合索引 | `docs/deployment.md:53-64` vs `tools/db/indexes.json` | 照文档建索引会少 4 条，`check:rules` 只校验声明不校验控制台，容易漏建 | 索引表改为“以 `indexes.json` 为准”，补 4 行或直接附 29 条全表（本文 §2.3 可直接复用） |
| I2 | `deployment.md` §2 预期输出只写 1 行 | `docs/deployment.md:49` vs `tools/db/check-rules.mjs:84-86` | 实际输出 3 行，验收时易误判“多出来的 2 行是异常” | 改为三行完整预期输出 |
| I3 | 架构文档索引设计与实际 29 条不同：`users(role,status,createdAt)`、`submission_files(taskId,userId)`、`submission_files(fileId)`、`reminder_logs(batchId)`、`submissions(taskId,searchKey)` 均不存在；实际 `submissions.idx_search` 为单字段 | `02-architecture.md:428-447` vs `tools/db/indexes.json` | 开发/运维按架构文档建索引会建错 | 架构 §2.5 标注“设计期清单，落地以 `indexes.json` 为准”，或同步为 29 条 |
| I4 | 安装方式不一致：README 用 `npm install`，部署手册用 `npm ci --omit=dev` | `README.md:133-135` vs `docs/deployment.md:115-117`、`15-technical-docs.md:649-651` | 两种命令产物可能不同，排查依赖问题时基线不统一 | README §5 统一为 `npm ci --omit=dev`（9 个 lock 齐全） |
| I5 | `npm i -D @cloudbase/node-sdk` 会改写 `package.json`/`package-lock.json` | `docs/deployment.md:85-86` vs 仓库根 `package.json` 无该依赖 | 部署动作产生工作区脏文件，易被误提交 | 改为 `npm i --no-save @cloudbase/node-sdk`（本文 §4.2 已采用） |
| I6 | `config/app.limits` 实际不生效 | `common/lib/actor.js:68-74`（仅合并）vs 业务全部用 `C.LIMITS`（`taskAdmin/index.js:131/229/291/351/385/519`、`exportSvc/index.js:27`） | 运维按文档改 `limits` 不会改变任何上限，误以为已放开 | 文档标注“`limits` 为展示/预留，实际上限在 `constants.js`”；如需可配需改代码 |
| I7 | `config/app.env` 的真实作用未说明 | `fileSvc/index.js:251`、`exportSvc/index.js:183` 用作存储路径前缀，缺省 `test` | prod 若忘改会写成 `attachments/test/...`，与 test 数据混路径，清理/归档易出错 | 文档明确“`env` 影响存储路径，prod 必须填正式标识” |
| I8 | 架构要求仓库只放 `project.config.json.example`，实际提交了含占位 AppID 的 `project.config.json`；README 指导直接改该文件 | `02-architecture.md:138`、`README.md:13/231`、`project.config.json:2` | 替换真实 AppID 会产生未提交改动，或误把真实 AppID 提交（AppID 非密钥但会污染基线） | 二选一：①保留占位并在发布分支临时改；②改用 `.example` + 本地文件不入库。文档需明确操作边界 |
| I9 | 订阅消息模板数量：任务要求“提醒/退回/催办”3 个，代码只有 2 个 key，催办按行状态复用 | `common/lib/constants.js:210-213`、`taskAdmin/index.js:1024-1028`（`revision`/`deadline` 二选一）、`subscribe.js:18-36` | 若按 3 个模板申请，第三个无处配置；催办文案与模板内容可能不匹配 | 方案按 2 个模板申请（本文 §1.1-E10）；若要独立催办模板需改代码（本阶段不做） |
| I10 | README 称 `worker`“仅内部调用”，实际对管理员客户端开放 | `README.md:55/119` vs `worker/index.js:343-352`（非内部来源时校验 admin + 隐私） | 安全边界描述偏严；运维可能误以为客户端调用一定失败 | README 改为“内部调用为主；管理员可调用（含 `expireRevisions`）” |
| I11 | `deployment.md` FAQ 建议“手动执行 `dailyMaintenance`”，实际不可执行 | `docs/deployment.md:213` vs `scheduler/index.js:694-695`（`event.Type !== 'Timer'` 直接 `E_FORBIDDEN`） | 故障处理时按文档操作会得到 403，误判为触发器异常 | 改为“等触发器；或控制台调用 `worker {"job":"expireRevisions"}`；如需手工日维护需临时加内部入口（代码改动）” |
| I12 | 工具清单不一致：README 目录树漏 `bench-export.mjs`；`13-acceptance.md` 列了不存在的 `tools/gen-mock.mjs`、`tools/build-functions.mjs` | `README.md:56-59`、`13-acceptance.md` §1.1 vs `tools/` 实际 7 个文件（同 16 §6-4） | 新接手者找不到脚本 | 以仓库实际文件为准修正清单 |
| I13 | 单包/分包表述：`13` 写“单包 + 分包”，`app.json` 无 `subpackages` | `13-acceptance.md` §1.1 vs `miniprogram/app.json`（同 16 §6-3） | 提审时包体策略描述与实际不符 | 统一为“单包” |
| I14 | 管理员配置键与引导变量：`13` 写 `config/adminOpenids` 或 `ADMIN_OPENIDS`，代码只认 `config/app.adminWhitelist`，且无 `process.env` 读取 | `13-acceptance.md:353` vs `actor.js:77`、`auth/index.js:90`、全仓库无 `process.env`（同 16 §6-5） | 按文档配置会完全不生效 | 以代码为准：只写 `config/app.adminWhitelist` |
| I15 | 搜索索引命中存疑：`idx_search` 单字段，查询用无锚点 `db.RegExp({options:'i'})` | `tools/db/indexes.json:18` vs `taskAdmin/index.js:703` | 名单搜索可能全表扫描，2000 人时变慢；文档把它当“已覆盖” | 文档标注“待云环境验证”；如变慢改前缀匹配（代码改动） |
| I16 | 文件大小上限口径：`FILE_TYPES` 默认 10MB，全局 `maxFileSizeMB=20`；冒烟写“10MB 上传” | `constants.js:29/38/47/56`（`defaultMaxSizeMB:10`）、`constants.js:86`（`maxFileSizeMB:20`）、`docs/deployment.md:188` | 存储估算与“上限”表述不清；按 30×10MB 计算单任务 600GB | 文档明确“单文件默认 10MB、可配上限 20MB”，并在 §1.1-E7 增加容量测算 |
| I17 | 存储默认权限表述可能误导 | `docs/deployment.md:153`“默认权限：仅创建者可读写” vs 云开发存储默认值需现场确认 | 若默认实为“所有用户可读”，附件可被任意读取 | 改为“必须手动设置为仅创建者可读写并截图留证” |

其他已在 `16-docs-index.md` §6 记录且本次复核成立的项：索引 28 vs 29（以 29 为准）、依赖审计 high 数差异、bench 343 vs 351ms（波动）。本次未发现新的代码级冲突；`README` §8 的 178/178、91 JS/48 JSON、29 索引、4 关键查询在沙箱复跑一致。

---

## 附录 A · 步骤计数

| 章节 | 编号范围 | 步数 |
| --- | --- | --- |
| §1 环境准备 | E1–E12 | 12 |
| §2 云开发初始化 | D1–D11 | 11 |
| §3 云函数部署 | F1–F11 | 11 |
| §4 配置与种子 | S1–S8 | 8 |
| §5 小程序端 | M1–M7 | 7 |
| §6 验收与压测 | Q1–Q20（Q12 含 6 子步、Q14 含 5 子步） | 20 |
| §7 上线流程 | R1–R8 | 8 |
| §8 检查表 | C1–C25 | 25 |
| **合计** | — | **102**（其中可执行部署/验收步骤 77，检查项 25） |

## 附录 B · 需用户提供清单（阻断项）

| # | 需提供 | 用途 | 阻塞 |
| --- | --- | --- | --- |
| 1 | 已认证主体 + 真实 AppID | 全部环境动作 | 提审、真机、云端 |
| 2 | 服务类目与资质 | 内容安全接口、审核 | 提审 |
| 3 | 云开发 test/prod 环境 ID（或开子账号代建） | 部署 | 全部 |
| 4 | 订阅消息模板 ×2 的 ID 与字段 key | 提醒链路 | H-09、提醒验收 |
| 5 | 首个管理员 openid | 管理端 | 管理功能 |
| 6 | 体验成员/测试账号名单（含 1 普通用户、1 管理员） | 验收 | 11 条 AC |
| 7 | 隐私指引文本（联系方式、保留期 180 天确认） | 合规 | 提审 |
| 8 | 内容安全接口权限开通结果；是否接受 fail-open 风险 | 合规 | L-04/L-05、提审 |
| 9 | 存储套餐/额度选择（按 §8.3 测算） | 上传容量 | 大规模使用 |
| 10 | 名称查重结果与备用名 | 提审 | 提审 |
| 11 | 数据保留 180 天、导出 7 天的书面确认 | 合规口径 | 提审 |
| 12 | 压测窗口与 test 环境写测试数据的授权 | 2000 人压测 | K-05、M-03 |
| 13 | （可选）腾讯云 SecretId/SecretKey，或由用户代跑 seed 脚本 | 写入 `config/app` | 配置初始化 |

---

## 附录 C · 合规声明

- 本文**未修改任何代码、未提交、未推送**；工作区在 `1750d0ca8e590a04ffb2a35f044450347a621424` 且 `git status` 干净。
- 本文**未部署任何云资源、未上传体验版、未提审**，也未声称上述动作已完成。
- 沙箱内仅执行只读校验：`npm test`（178/178）、`npm run check`（91 JS / 48 JSON / 结构）、`npm run check:rules`（10 集合 / 29 索引 / 4 关键查询）。`npm run bench` 因根依赖未安装未复跑。
- 所有“待用户环境验证”项保持待验状态，不得据此对外宣称“已验收上线”。
