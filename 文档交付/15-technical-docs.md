# 「收集管家」微信小程序 · 技术文档

| 项目 | 内容 |
| --- | --- |
| 文档 | 15-technical-docs.md |
| 读者 | 开发、测试、运维、部署与二次开发人员 |
| 对应代码 | GitHub `Logo-code-App` / `work-collector-miniapp/` @ **`1750d0ca8e590a04ffb2a35f044450347a621424`** |
| 功能证据基线 | `4c03e26d4cbb521250e23c6d3cb71ff042fcd1ab`（`11-retest-report.md`）；`1750d0c` 相对基线仅 3 个非功能 P2 修复 |
| 上游依据 | `01-requirements.md`、`02-architecture.md`、`03-design.md`、`04`–`09` 评审、`10-test-report.md`、`11-retest-report.md`、`12-data-analysis.md`、`13-acceptance.md`、仓库 `README.md`、`docs/deployment.md` |
| 编写日期 | 2026-12-21 |
| 验证状态 | 目录、集合、索引、云函数 action、关键流程已按 `1750d0c` 源码核对；本地已复跑 `178/178` 单测、`check-syntax`、`check:rules`。云环境部署、真实数据库/存储/订阅消息/内容安全**未验证** |

> **阅读约定**
> - “本地已验证”指仓库单测、静态检查，或用真实云函数 `index.js` + 内存库/假 `wx-server-sdk` 的测试（`10` §1.3）。
> - “测试基线，非生产结论”指性能与容量数字，不代表线上 SLA。
> - “待云环境验证”指索引命中、事务并发、60s 超时、真实配额等，当前**不得视为通过**。
> - 文中未标注“已验证”的结论，均按 `13-acceptance.md` 保持待验状态。

---

## 1. 架构总览

### 1.1 技术形态

- 微信原生小程序（WXML/WXSS/JS），无第三方前端框架。
- 微信云开发：云函数、云数据库、云存储、定时触发器、订阅消息、内容安全。
- 单包结构，未拆分包；`app.json` 无 `subpackages`。
- 客户端不直连数据库、不直传云存储；所有读写经 `miniprogram/services/cloud.js` 调用云函数。
- 云函数共享库 `cloudfunctions/common`，部署前由 `tools/prepare-functions.mjs` 复制到各函数 `node_modules/@collector/common`。

### 1.2 逻辑架构

```text
微信客户端
  pages/*  components/*  custom-tab-bar/*
        │
        ▼
  services/cloud.js  ── wx.cloud.callFunction ──┐
  services/file.js   ── wx.cloud.uploadFile ──┐ │
                                              │ │
                                              ▼ ▼
                         ┌──────────────────────────────────┐
                         │ 云函数（9 个）                    │
                         │ auth taskUser taskAdmin           │
                         │ fileSvc submitSvc msgSvc exportSvc│
                         │ scheduler worker                  │
                         │        │                          │
                         │        ▼                          │
                         │ @collector/common                 │
                         │ actor/permissions/status/validate │
                         │ pagination/reminder/maintenance…  │
                         └───────┬───────────┬──────────────┘
                                 │           │
                    ┌────────────▼──┐   ┌────▼─────────────┐
                    │ 云数据库 10 集合│   │ 云存储            │
                    │ read/write=false│  │ attachments/…     │
                    └────────────────┘   │ exports/…         │
                                         └──────────────────┘
        定时触发器：closeTasks(5min) / scanReminders(10min) / dailyMaintenance(03:10)
```

### 1.3 组件职责

| 层 | 目录 | 职责 |
| --- | --- | --- |
| 页面 | `miniprogram/pages/` | 登录、资料、用户任务、任务详情、消息、我的、管理端工作台/编辑/进度/参与人、隐私页 |
| 组件 | `miniprogram/components/` | 状态标签、进度条、倒计时、空态、搜索、弹层、确认框、分页器 |
| 服务 | `miniprogram/services/` | 云函数封装、错误 Toast、serverTime 校准、两阶段上传、导出轮询 |
| 会话 | `miniprogram/store/session.js` | 本地会话、角色、隐私同意状态缓存 |
| 工具 | `miniprogram/utils/` | 常量、时间、状态映射、文件校验、表单校验、配置 |
| 云函数 | `cloudfunctions/*/index.js` | 入口鉴权、action 分发、业务编排 |
| 共享库 | `cloudfunctions/common/lib/` | 纯逻辑：状态机、校验、分页、提醒、内容安全、维护作业 |
| 工具链 | `tools/` | 语法/结构检查、集合与索引检查、配置初始化、云函数打包、导出压测 |

### 1.4 安全边界

1. 所有集合安全规则 `read:false / write:false`，客户端零直连。
2. 云函数入口 `getWXContext()` 取 openid；`resolveActor` 加载用户、校验停用、隐私同意，并按白名单实时判定角色。
3. `assertActionAllowed(fnName, action, role)` 做 action 白名单与角色路由。
4. 文件 `cloudPath` 由服务端签发，客户端不能拼 `cloud://`；确认时校验 fileID 路径与票据一致。
5. 附件真实大小/文件头由服务端通过临时链接 Range 请求校验。
6. 管理员下载他人附件写审计；待审图片仅上传者与复核通道可见。
7. 所有写操作带 `traceId`，关键动作写 `audit_logs`。

### 1.5 环境与部署

- 建议测试/生产两个云环境，环境 ID 分别写入 `miniprogram/utils/config.js` 与 `config/app.env`。
- 云函数依赖：`wx-server-sdk ^4.0.3`；`exportSvc` 另依赖 `exceljs ^4.4.0`。
- 定时触发器声明在 `cloudfunctions/scheduler/config.json`。
- 完整步骤见 `docs/deployment.md`；摘要见本文 §8。

---

## 2. 目录结构

```text
work-collector-miniapp/
├── project.config.json                 # AppID 占位 wx0000000000000000；miniprogramRoot/cloudfunctionRoot
├── package.json                        # test/check/check:rules/lint/prepare:functions/bench/verify
├── .eslintrc.json / .eslintignore      # 云函数 Node + 小程序全局变量两套配置
├── miniprogram/
│   ├── app.js                          # 启动、会话恢复、隐私/角色守卫、未读轮询
│   ├── app.json                        # 11 个页面、自定义 tabBar、全局组件
│   ├── app.wxss / sitemap.json
│   ├── custom-tab-bar/index.*          # 按角色渲染“任务/管理 + 消息 + 我的”
│   ├── components/
│   │   ├── status-tag/                 # 六提交态 + 四任务态
│   │   ├── progress-bar/ countdown/ empty-state/ search-bar/
│   │   ├── sheet/ confirm-dialog/ pager/
│   ├── pages/
│   │   ├── login/                      # 隐私勾选 + 微信一键登录
│   │   ├── profile/                    # 资料完善/编辑
│   │   ├── user/tasks/                 # 我的任务四 Tab
│   │   ├── user/task-detail/           # 详情、上传、删除、提交/重提、订阅
│   │   ├── messages/                   # 消息中心与筛选
│   │   ├── mine/                       # 我的、角色、订阅、隐私入口
│   │   ├── admin/tasks/                # 管理工作台
│   │   ├── admin/task-edit/            # 新建/编辑/发布后设置
│   │   ├── admin/task-stats/           # 五桶、名单、催办、退回、导出、复核、日志
│   │   ├── admin/participants/         # 参与人选择/追加
│   │   └── common/privacy/             # 隐私保护指引
│   ├── services/
│   │   ├── cloud.js                    # callFunction 封装、错误处理、serverTime、uploadFile
│   │   ├── auth.js userTask.js adminTask.js submit.js file.js msg.js exporter.js
│   ├── store/session.js
│   ├── styles/tokens.wxss
│   └── utils/{config,constants,time,status,file,validators}.js
├── cloudfunctions/
│   ├── common/
│   │   ├── index.js                    # 汇总导出 lib/*
│   │   └── lib/
│   │       ├── constants.js errors.js time.js status.js validate.js
│   │       ├── reminder.js fileSig.js media.js exportRows.js maintenance.js
│   │       ├── pagination.js closeNotify.js permissions.js response.js
│   │       ├── db.js audit.js messages.js subscribe.js contentSec.js actor.js
│   ├── auth/index.js                   # login/saveProfile/getMe
│   ├── taskUser/index.js               # myTasks/taskDetail/mySubmission
│   ├── taskAdmin/index.js              # 18 个管理动作
│   ├── fileSvc/index.js                # 开票/确认/删除/列表/链接/复核
│   ├── submitSvc/index.js              # submit/precheckSubmit
│   ├── msgSvc/index.js                 # 消息列表/未读/已读/订阅配额
│   ├── exportSvc/index.js              # xlsx/csv 生成与下载
│   ├── scheduler/{index.js,config.json} # 3 个 timer
│   └── worker/index.js                 # 名单物化/批量通知/截止通知/过期补扫
├── tools/
│   ├── check-syntax.mjs                # JS/JSON/页面四件套/组件/tabBar/云函数目录检查
│   ├── prepare-functions.mjs           # 复制 common 到各函数 node_modules
│   ├── bench-export.mjs                # 2000×30 导出组装压测
│   └── db/{collections,indexes}.json、check-rules.mjs、seed-config.mjs
├── tests/                              # 20 个 node:test 文件，178 条
├── docs/deployment.md                  # 部署与冒烟清单
└── README.md
```

---

## 3. 数据模型

### 3.1 集合总览（10 个）

| 集合 | 主键/唯一性 | 作用 | 关键字段 |
| --- | --- | --- | --- |
| `users` | `_id = openid` | 用户资料与角色缓存 | `openid/unionid`、`name/dept/studentNo/phone`、`role`、`status`、`profileComplete`、`privacyAgreedAtMs`、`searchKey`、`subQuota`、`lastLoginAtMs` |
| `tasks` | 自增 `_id` | 任务主表 | `title/description`、`deadline/deadlineMs`、`status`、`scopeType`、`participantIds`、`rules[]`、`reminderOffsets[]`、`reminderEnabled`、`reminderEpoch`、`rosterState/rosterCount`、`stats`、`closeEpoch` |
| `submissions` | `_id = taskId__userId` | 名单行（应交记录） | `status`、`version`、`satisfied`、`ruleCounts`、`fileCount`、`userSnapshot`、`searchKey`、`revisionDeadlineMs`、`revisionExpiredAtMs`、`reviewNote`、`firstSubmittedAtMs/submittedAtMs`、`lastUrgedAtMs` |
| `submission_files` | 票据 `_id`（`f_…`） | 附件票据与结果 | `submissionId/taskId/userId/ruleKey`、`fileName/cloudPath/fileId`、`size/ext/mime/magicOk`、`status`、`mediaCheck`、`ticketExpireAtMs`、`uploadedAtMs` |
| `reminders` | 查询键 `taskId+userId` | 提醒配置快照（预留） | `taskId`、`userId`、`offsets` |
| `reminder_logs` | `_id = 幂等键` | 提醒/催办/退回日志 | `type`、`channel`、`offsetMinutes`、`status`、`batchId`、`operatorId`、`errorCode/errorMsg` |
| `messages` | `bizKey` 确定性去重 | 站内消息（必达） | `userId`、`type`、`taskId/taskTitle`、`title/content`、`bizKey`、`readAtMs` |
| `exports` | 自增 `_id` | 导出任务与文件 | `taskId`、`format`、`status`、`progress`、`rowCount`、`fileId/fileName/size`、`expireAtMs` |
| `audit_logs` | 自增 `_id` | 审计日志（只写） | `operatorId/operatorName`、`action`、`targetType/targetId`、`detail`、`traceId` |
| `config` | `_id = app` / `job_lock_*` | 全局配置与任务锁 | `env`、`adminWhitelist`、`contentCheckEnabled`、`subscribeTemplates`、`limits` |

### 3.2 关键字段说明

`tasks.rules[]`：

```js
{
  key: 'r1',              // 分组唯一标识，发布后不可改
  label: '身份证正面',     // ≤20 字
  fileType: 'image',      // image | pdf | word | excel
  acceptExt: ['jpg','jpeg','png','webp'],
  required: true,
  minCount: 1,
  maxCount: 3,
  maxSizeMB: 10,          // 1–20
  naming: {
    mode: 'template',     // none | template | regex
    template: '{学号}_{姓名}_身份证',
    regex: '',
    example: '',
    position: 'prefix'    // prefix | both
  }
}
```

约束：至少 1 组；最多 20 组；`sum(maxCount) ≤ 30`；`minCount ≤ maxCount`；`maxSizeMB` 1–20；模板/正则需要合法。

`tasks` 名单相关：`rosterState ∈ none/building/ready`；`rosterCount` 为名单人数；`rosterCursorIndex`（指定人员）或 `rosterCursorMs/rosterCursorId`（全员）用于中断续跑。

`tasks` 截止通知相关：`closedNotified`、`closedNotifyCursor`、`closedNotifyCount`、`closedNotifyTouchedAtMs`、`closedNotifyRunner`、`closedNotifyLeaseUntilMs`、`closeEpoch`。

`submissions.status` 六态：`pending / need_revision / submitted / submitted_locked / overdue / revision_expired`。统计时：

```text
已交 = submitted + submitted_locked
已截止未交 = overdue + revision_expired
```

### 3.3 索引

索引声明在 `tools/db/indexes.json`，需在云开发控制台手工创建。

| 集合 | 索引名 | 字段 |
| --- | --- | --- |
| `users` | `idx_role_status` | role asc, status asc |
| `users` | `idx_created` | createdAtMs asc |
| `users` | `idx_status_created` | status asc, createdAtMs asc |
| `tasks` | `idx_status_deadline` | status asc, deadlineMs asc |
| `tasks` | `idx_status_created` | status asc, createdAtMs desc |
| `tasks` | `idx_created` | createdAtMs desc |
| `tasks` | `idx_status_closed_notify` | status asc, closedNotified asc, closedNotifyTouchedAtMs asc |
| `submissions` | `idx_task_status` | taskId asc, status asc |
| `submissions` | `idx_task_updated` | taskId asc, updatedAtMs desc |
| `submissions` | `idx_user_updated` | userId asc, updatedAtMs desc |
| `submissions` | `idx_task_revision_deadline` | taskId asc, status asc, revisionDeadlineMs asc |
| `submissions` | `idx_status_revision_deadline` | status asc, revisionDeadlineMs asc |
| `submissions` | `idx_search` | searchKey asc |
| `submission_files` | `idx_submission_status` | submissionId asc, status asc |
| `submission_files` | `idx_task_status` | taskId asc, status asc |
| `submission_files` | `idx_ticket_expire` | status asc, ticketExpireAtMs asc |
| `submission_files` | `idx_uploaded` | uploadedAtMs asc |
| `reminders` | `idx_task_user` | taskId asc, userId asc |
| `reminder_logs` | `idx_task_user_created` | taskId asc, userId asc, createdAtMs desc |
| `reminder_logs` | `idx_task_type_created` | taskId asc, type asc, createdAtMs desc |
| `reminder_logs` | `idx_created` | createdAtMs desc |
| `messages` | `idx_user_created` | userId asc, createdAtMs desc |
| `messages` | `idx_task_type_biz` | taskId asc, type asc, bizKey asc |
| `messages` | `idx_user_read` | userId asc, readAtMs asc |
| `messages` | `idx_user_biz` | userId asc, bizKey asc |
| `exports` | `idx_task_created` | taskId asc, createdAtMs desc |
| `exports` | `idx_status_expire` | status asc, expireAtMs asc |
| `audit_logs` | `idx_target` | targetType asc, targetId asc |
| `audit_logs` | `idx_created` | createdAtMs desc |

**共 29 条**。其中 `submissions(status, revisionDeadlineMs)` 是 `1750d0c` 为 5 分钟修改超期扫描新增（P2-14）。

> 口径说明：`10`/`11` 报告在 `4c03e26` 时记录“索引 28 个”；`1750d0c` 新增 1 条后仓库为 29 条。`13-acceptance.md` 写作“28+1”，并在本次本地复跑 `node tools/db/check-rules.mjs` 输出“索引 29 个”。引用时以 29 为准，并注明基线是 28。

`check-rules.mjs` 还校验 4 条 `required` 关键查询有索引前缀覆盖：

- `submissions(status, revisionDeadlineMs)`：修改期过期扫描；
- `tasks(status, deadlineMs)`：截止扫描；
- `tasks(status, closedNotified, closedNotifyTouchedAtMs)`：截止通知轮转；
- `submission_files(status, ticketExpireAtMs)`：超时票据清理。

### 3.4 安全规则

10/10 集合均为：

```json
{ "read": false, "write": false }
```

客户端读写一律经云函数。`npm run check:rules` 只验证**声明层**，云端实际规则需在控制台应用后复核（`13` §5.3、`10` §5）。

### 3.5 云存储路径

```text
attachments/{env}/{taskId}/{openid}/{ruleKey}/{timestamp}-{rand}.{ext}
exports/{env}/{taskId}/{exportId}.{xlsx|csv}
```

- 文件名不参与路径，防路径穿越。
- `confirmUpload` 校验 fileID 路径必须与票据 `cloudPath` 完全一致且包含 `/{openid}/`。
- 建议存储权限“仅创建者可读写”；管理员通过 `getFileUrl` 获取临时链接。

### 3.6 时间与分页约定

- 所有时间字段同时保存 `Date` 与 `*Ms` 毫秒值；业务判断用 `Date.now()`（服务端）。
- 展示与自然日按 CST（UTC+8）；切日显式加 8 小时偏移。
- 分页统一复合游标 `(时间字段, _id)`：`pagination.cursorWhere/compositeCursor`；消息、名单、导出、广播、名单物化均使用。
- `pagedScan` 对对象游标按 `JSON.stringify` 判重，避免复合游标退化为 `[object Object]`。

---

## 4. 云函数

### 4.1 统一协议

请求：

```js
wx.cloud.callFunction({
  name: 'taskAdmin',
  data: { action: 'getStats', payload: { taskId: '...' } }
})
```

成功：

```json
{ "ok": true, "data": {}, "traceId": "t_...", "serverTime": 1760000000000 }
```

失败：

```json
{ "ok": false, "code": "E_DEADLINE_PASSED", "message": "…", "detail": {}, "traceId": "…", "serverTime": 1760000000000 }
```

客户端 `services/cloud.js` 统一处理 `E_AUTH_REQUIRED`（回登录并保留回跳）、`E_PROFILE_REQUIRED`（去资料页）与普通 Toast。

### 4.2 函数与 action（41 个业务 action）

| 云函数 | 文件 | action | 允许角色 | 职责 |
| --- | --- | --- | --- | --- |
| `auth` | `cloudfunctions/auth/index.js` | `login` | guest/user/admin | 创建/更新用户、写隐私同意、返回未读数与待办数 |
| | | `saveProfile` | guest/user/admin | 服务端强制隐私校验后保存资料、回填名单快照 |
| | | `getMe` | guest/user/admin | 返回裁剪后的用户信息与角色 |
| `taskUser` | `cloudfunctions/taskUser/index.js` | `myTasks` | user/admin | 四 Tab 任务列表；管理员返回空集 + `roleHint` |
| | | `taskDetail` | user/admin | 任务、我的提交、文件、`canOperate/lockReason` |
| | | `mySubmission` | user/admin | 我的提交记录 |
| `taskAdmin` | `cloudfunctions/taskAdmin/index.js` | `createDraft` | admin | 建草稿（校验标题/说明/内容安全） |
| | | `updateDraft` | admin | 仅草稿可改；发布后拒绝改规则 |
| | | `publish` | admin | 校验、置 building、物化名单、发任务消息 |
| | | `extendDeadline` | admin | 延期、状态回退、修改期重算、提醒重开窗 |
| | | `appendParticipants` | admin | 追加参与人（≤2000） |
| | | `archive` | admin | 软删除 |
| | | `listTasks` | admin | 按状态分页 |
| | | `getTask` | admin | 任务详情 |
| | | `getStats` | admin | 五桶聚合 + 进度 |
| | | `listParticipants` | admin | 名单分页/搜索 |
| | | `getSubmission` | admin | 某人提交与文件 |
| | | `returnSubmission` | admin | 退回并设修改截止 |
| | | `urge` | admin | 批量/指定催办（≤200，10 分钟限频） |
| | | `listReminderLogs` | admin | 提醒日志与汇总 |
| | | `updateReminders` | admin | 修改阈值/开关 |
| | | `searchUsers` | admin | 搜索用户 |
| | | `listAudit` | admin | 操作日志（含 `detailText`） |
| | | `repairRoster` | admin | 名单续跑 |
| `fileSvc` | `cloudfunctions/fileSvc/index.js` | `createUploadTicket` | user | 校验规则、写 `uploading` 票据、签发 `cloudPath` |
| | | `confirmUpload` | user | 复检状态、路径、大小、扩展名、魔数、命名、图片安全，写 `active` |
| | | `deleteFile` | user | 软删除并重算提交 |
| | | `listFiles` | user/admin | 文件列表（管理员可见待审状态） |
| | | `getFileUrl` | user/admin | 临时链接（2h）；管理员下载写审计 |
| | | `listMediaPending` | admin | 待复核图片 |
| | | `reviewMedia` | admin | 通过/下架并重算 |
| `submitSvc` | `cloudfunctions/submitSvc/index.js` | `submit` | user | 事务 + `baseVersion` 乐观锁提交 |
| | | `precheckSubmit` | user | 返回缺失分组与计数 |
| `msgSvc` | `cloudfunctions/msgSvc/index.js` | `list` | user/admin | 消息分页与类型筛选 |
| | | `unreadCount` | user/admin | 未读数与按类型统计 |
| | | `markRead` | user/admin | 单条/全部已读 |
| | | `reportSubQuota` | user/admin | 记录订阅授权配额 |
| `exportSvc` | `cloudfunctions/exportSvc/index.js` | `create` | admin | 生成 xlsx/csv、落云存储、写 `exports` |
| | | `get` | admin | 轮询导出状态 |
| | | `list` | admin | 导出历史 |
| | | `fileUrl` | admin | 导出文件临时链接 |
| `scheduler` | `cloudfunctions/scheduler/index.js` | Timer `closeTasks` | 仅 Timer | 截止置位、`task_closed` 广播、修改期补扫 |
| | | Timer `scanReminders` | 仅 Timer | 阈值提醒 |
| | | Timer `dailyMaintenance` | 仅 Timer | 票据/导出清理、统计对账、名单续跑、图片降级 |
| `worker` | `cloudfunctions/worker/index.js` | `materializeRoster` | 内部/管理员 | 大名单分片物化 |
| | | `bulkNotify` | 内部/管理员 | 批量消息 |
| | | `notifyClosedTask` | 内部/管理员 | 截止通知补发 |
| | | `expireRevisions` | 内部/管理员 | 修改期过期补扫 |

> `scheduler` 只接受 `event.Type === 'Timer'`；`worker` 在无 OPENID 或来源为 `wx_server/cloudfunction` 时视为内部调用，否则要求管理员且已同意隐私。

### 4.3 鉴权与隐私

`cloudfunctions/common/lib/actor.js`：

- `loadUser(db, openid)` 读 `users`。
- `resolveActor(db, openid, appConfig, options)`：无 openid → `E_AUTH_REQUIRED`；停用 → `E_ACCOUNT_DISABLED`；默认 `assertPrivacy`；`resolveRole(openid, appConfig)` 按 `adminWhitelist` 实时判定；返回 `{openid,user,config,role,profileComplete,privacyAgreed,displayName,isAdmin}`。
- `sanitizeUser(user)`：未同意时只返回 `userId/role/status/profileComplete/privacyAgreed` 五个非 PII 字段；同意后才带姓名/部门/学号/手机号/订阅配额。
- `auth.login/getMe` 是“同意前置接口”，不抛 `E_PRIVACY_REQUIRED`，否则无法完成同意闭环。
- 其余业务入口（`taskUser/taskAdmin/fileSvc/submitSvc/msgSvc/exportSvc/worker`）未同意统一 `E_PRIVACY_REQUIRED`。
- `auth.saveProfile` 在读取姓名/部门/学号/手机号之前强制 `assertPrivacy`。

`cloudfunctions/common/lib/permissions.js` 的 `ACTION_ROLES` 是唯一 action 路由表；`assertActionAllowed` 同时处理未知 action（`E_UNKNOWN_ACTION`）与越权（`E_FORBIDDEN`）。

### 4.4 错误码

`cloudfunctions/common/lib/errors.js`：

| 错误码 | 默认文案 |
| --- | --- |
| `E_AUTH_REQUIRED` | 请先登录 |
| `E_PROFILE_REQUIRED` | 请先完善个人资料 |
| `E_PRIVACY_REQUIRED` | 请先阅读并同意《隐私保护指引》 |
| `E_FORBIDDEN` | 无权限访问 |
| `E_NOT_FOUND` | 内容不存在或已删除 |
| `E_TASK_STATE` | 任务状态已变化，请刷新后重试 |
| `E_DEADLINE_PASSED` | 任务已截止 |
| `E_RULE_VIOLATION` | 不符合任务要求 |
| `E_FILE_TYPE` | 文件类型不符合要求 |
| `E_FILE_SIZE` | 文件大小超出限制 |
| `E_FILE_NAME` | 文件命名不符合要求 |
| `E_SUBMIT_INCOMPLETE` | 必填项未完成 |
| `E_CONFLICT` | 已是最新版本 |
| `E_RATE_LIMITED` | 操作过于频繁，请稍后再试 |
| `E_CONTENT_RISK` | 内容包含敏感信息，请修改后重试 |
| `E_QUOTA` | 数据量较大，请分批处理 |
| `E_UNKNOWN_ACTION` | 不支持的操作 |
| `E_ACCOUNT_DISABLED` | 账号已停用，请联系管理员 |
| `E_INTERNAL` | 服务异常，请稍后重试 |

---

## 5. 关键流程

### 5.1 登录、隐私与角色

1. `pages/login/index.js` 读取本地会话；已同意过则回显勾选并 `app.bootstrap()`。
2. 用户勾选后点击登录 → `services/auth.login(true)` → `cloudfunctions/auth` 的 `handleLogin`。
3. `handleLogin`：
   - `resolveRole` 按白名单算角色；
   - 新用户写 `users`（`_id=openid`、`privacyAgreedAtMs`、`profileComplete=false`）；
   - 老用户更新 `lastLoginAtMs`，按需更新 `role` 与 `privacyAgreedAtMs`；
   - 返回 `sanitizeUser`、`unreadCount`、`pendingCount`、`maintenanceHint`。
4. `app.js` 保存会话；未同意 → 回登录；未完善 → 资料页；否则按角色 `switchTab` 到任务/管理。
5. 页面 `guardPrivacy/guardRole` 在 `onLoad/onShow` 做二次守卫；`services/cloud.js` 遇到 `E_AUTH_REQUIRED` 清会话并回登录。

### 5.2 建任务与发布（名单物化）

1. 页面 `pages/admin/task-edit/index.js` 收集表单，`validators.validateTaskForm` 做本地即时校验。
2. `adminTask.createDraft` → `taskAdmin.createDraft`：写 `tasks`（`status=draft`、`rosterState=none`、`reminderEpoch=1`），写审计 `task_create`。
3. 草稿可 `updateDraft`；发布后 `updateDraft` 返回 `E_TASK_STATE`。
4. `publish`：
   - `validateTaskForPublish` 校验标题/说明/截止（≥now+10min）/规则/总量/参与范围/提醒阈值；
   - 指定人员：`loadUsersByIds` 过滤 `role=user & status=active`；
   - 全员：`listAllActiveUsers(2000)`；
   - 先把任务置 `status=published, rosterState=building`，再物化；
   - ≤200 人：`writeRoster` + `writePublishMessages` + `rosterState=ready`；
   - >200 人：循环调用 `worker.materializeRoster`，由 worker 用 40s 预算分片，游标持久化；
   - `recountStats` 回写五桶；写审计 `task_publish`。
5. `worker.materializeRoster`：名单行 `_id=taskId__userId`，初始 `pending`（任务已截止则为 `overdue`）；写“新任务”站内消息；完成后 `ready`。
6. 失败保持 `building`，可由 `taskAdmin.repairRoster`、`dailyMaintenance` 或重新发布续跑。

### 5.3 附件两阶段直传

**阶段一：开票** `fileSvc.createUploadTicket`

1. 校验 `taskId/ruleKey/fileName` 与文件名长度。
2. `assertOperableSubmission` 判定当前是否可操作。
3. 统计该分组 `active/uploading` 数量与任务总量。
4. `validateFileAgainstRule`：扩展名 → 大小 → 分组数量 → 任务总量 → 命名。
5. 生成 `cloudPath = attachments/{env}/{taskId}/{openid}/{ruleKey}/{now}-{rand}.{ext}`。
6. 写 `submission_files` 票据：`status=uploading`、`ticketExpireAtMs=now+2h`、`mediaCheck=pending`。

**阶段二：上传** 客户端 `services/file.upload`

1. `wx.cloud.uploadFile({cloudPath, filePath})`，带进度回调。
2. `fileSvc.confirmUpload(ticketId, fileId, size)`。

**阶段三：确认** `fileSvc.confirmUpload`

1. 票据存在、归属本人、`status=uploading`、未过期。
2. `cloudPathOf(fileId)` 必须等于票据 `cloudPath` 且包含 `/{openid}/`。
3. 重新读取提交记录并 `assertOperableSubmission`（P1-02：截止后/作废/修改超期一律拒绝）。
4. 取临时链接，用 `Range: bytes=0-63` 读取真实大小与文件头；失败时降级为声明大小且 `magicOk=false`。
5. 校验真实大小、扩展名、文件头魔数、命名。
6. 图片：≤1MB 走 `imgSecCheck`，命中 87014 拒绝；否则 `mediaCheckAsync` 置 `pending`；接口异常降级 `unknown`。
7. 写 `active` 与真实大小/扩展名/`mediaCheck`，`recomputeSubmission` 重算 `fileCount/ruleCounts/satisfied` 与状态。
8. 任一校验失败：`markRejected` 删除云对象、票据置 `rejected` 并写 `rejectCode`。

### 5.4 提交、退回、延期与修改期

**提交** `submitSvc.submit`

1. `loadContext` 读任务与 `submissions/{taskId}__{openid}`；任务作废 → `E_NOT_FOUND`；不在名单 → `E_FORBIDDEN`。
2. `assertOperableSubmission`。
3. `countActiveFiles` 统计 `active` 文件与分组计数；总量 >30 → `E_RULE_VIOLATION`。
4. `findMissingRequired` 缺必填 → `E_SUBMIT_INCOMPLETE`，`detail.missing` 返回分组明细。
5. `baseVersion` 必须为整数。
6. `db.runTransaction`：再次读取当前行；`version !== baseVersion` → `E_CONFLICT`；否则写 `status=submitted`、`version+1`、`submittedAt`、`firstSubmittedAt`（首次）、`ruleCounts/fileCount`、清空 `revisionDeadline`。
7. 写审计 `submit`。

**退回** `taskAdmin.returnSubmission`

1. 任务作废 → `E_TASK_STATE`；行不存在 → `E_NOT_FOUND`；`pending/overdue` → “尚未提交，无需退回”。
2. `validateRevisionInput`：原因必填 ≤200 字；修改截止不得早于任务截止；缺省为 now+24h。
3. 写 `status=need_revision`、`reviewNote`、`reviewerId/Name`、`revisionDeadlineMs`、`revisionSeq+1`。
4. 写站内 `revision` 消息（`bizKey=revision:{taskId}:{seq}`）、提醒日志、订阅消息尝试、审计 `revision`。

**延期** `taskAdmin.extendDeadline`

1. 仅 `published/closed`；新截止 ≥now+10min。
2. 更新任务 `status=published`、`deadlineMs`、清空 `closedAt`、`reminderEpoch+1`。
3. `reopenRevisionRows`：先把原 `need_revision` 顺延，再把 `revision_expired` 恢复为 `need_revision`，窗口 = 新截止 + 24h（P2-13 计数不重叠）。
4. `reopenRows`：`overdue→pending`、`submitted_locked→submitted`。
5. 广播“截止时间已调整”，`syncReminderConfig`，`recountStats`，写审计 `deadline_extend`。

**修改期过期落库** `common/lib/maintenance.js`

- `expireRevisionRows`：查询 `status=need_revision && revisionDeadlineMs<=now`，**不限任务状态**；`_id` 升序、100/页、1000 行上限、并发 20；更新条件重复带 `status+deadline`，避免与延期并发互踩。
- 每轮结束若扫描达到上限，只在实际还有剩余时置 `truncated=true`（P2-15）。
- `closeTasks` 每轮末尾调用；`dailyMaintenance` 兜底；`worker {"job":"expireRevisions"}` 可立即补扫。
- `recountTaskStats` 按 raw 聚合重算五桶并回写 `tasks.stats`。

### 5.5 提醒

`scheduler.scanReminders`（每 10 分钟）：

1. 扫描 `published` 且未截止、`reminderEnabled`、剩余时间进入阈值的任务。
2. `computeReminderOffset(remainingMinutes, offsets)` 只取“最近命中”的阈值。
3. 只提醒 `pending/need_revision` 且 `satisfied=false` 的用户；已满足必填记 `skipped_satisfied`。
4. 幂等键：`t:{taskId}:{userId}:{offset}:{channel}:e{epoch}`，直接作为 `reminder_logs._id`。
5. 站内消息必达；订阅消息按 `config/app.subscribeTemplates` 与用户 `subQuota` 发送，模板缺失记 `skipped_no_template`，无授权记 `skipped_no_quota`，错误记 `failed`。
6. 延期或修改阈值使 `reminderEpoch+1`，同一阈值可重新开窗；按人去重时取最新 epoch。

阈值约束：最多 3 个、最小 10 分钟、最大 10080 分钟；默认 `[1440, 60]`。

### 5.6 截止与广播

`scheduler.closeTasks`（每 5 分钟）：

1. 查询 `status=published && deadlineMs<=now`，先置 `status=closed`、`closedAt`、`closedNotified=false`、`closeEpoch+1`。
2. 逐任务 `drainBroadcast`：按 `updatedAtMs desc + _id desc` 复合游标分页，写 `task_closed` 站内消息（`bizKey=task_closed:{taskId}:e{closeEpoch}`）。
3. 预算 15 秒；每页持久化 `closedNotifyCursor/closedNotifyCount/closedNotifyTouchedAtMs`；只有取到空页/末页才置 `closedNotified=true`。
4. 任务级租约：`closedNotifyRunner + closedNotifyLeaseUntilMs`，事务抢占；写回要求 `runner` 匹配，避免并发重复。
5. 多任务按 `closedNotifyTouchedAtMs` 升序轮转，每轮最多 10 个，避免大任务饿死后续任务。
6. 完成时按当前 `closeEpoch` 的 `bizKey` 对账消息条数作为 `closedNotifyCount`。

### 5.7 导出

`exportSvc.create`：

1. 要求 `rosterState=ready`；`rosterCount>2000` → `E_QUOTA`。
2. 60 秒内同任务同格式复用最近一次导出；`processing` 超过 10 分钟视为僵死并置 `failed`。
3. 写 `exports`（`processing/progress=0`）。
4. `scanSubmissions`：`taskId` + `updatedAtMs asc + _id asc` 复合游标，100/页，上限 2000。
5. `scanFiles`：`taskId + status=active`，`uploadedAtMs asc + _id asc`，上限 60000。
6. `buildExportHeader` + `buildExportRows`：固定 9 列 + 每个分组一列 + 文件清单/退回原因/修改截止时间；按姓名排序；未交者也占一行；待审图片保留并加“（待审核）”。
7. xlsx 用 ExcelJS（加粗表头、冻结首行、列宽、自动换行）；csv 用 UTF-8 BOM + CRLF，`= + - @` 开头前置单引号防公式注入。
8. 上传云存储，写 `fileName/fileId/size/rowCount/status=done/progress=100/expireAtMs=now+7d`，写审计。
9. 前端 `services/exporter.poll` 轮询 `get`；完成后 `download`（临时链接）→ `wx.openDocument`，或 `shareFileMessage`。
10. `exports` 超过 7 天由日维护清理；临时链接 2 小时有效。

### 5.8 待审图片与人工复核

1. `confirmUpload` 内 `checkImageMedia`：
   - ≤1MB：下载完整文件 → `cloud.openapi.security.imgSecCheck`；`87014` → 拒绝并删除；
   - >1MB 或同步不可用：`mediaCheckAsync` → `pending`；调用失败 → `unknown`。
2. `media.js` 统一可见性：`pending/unknown` 对他人隐藏；上传者本人、管理员详情占位、`getFileUrl(purpose='media_review')` 可见。
3. `listMediaPending` 列出 `active + mediaCheck in (pending, unknown)`。
4. `reviewMedia`：`passed` 仅改状态；`rejected` 置 `status=rejected`、`rejectCode=media_risk`，重算提交（`bumpVersion`），写审计 `media_review`。
5. `dailyMaintenance` 把超过 24 小时仍 `pending` 的图片降级为 `unknown`。

---

## 6. 配置项

| 配置 | 位置 | 当前值/说明 |
| --- | --- | --- |
| 小程序 AppID | `project.config.json → appid` | 占位 `wx0000000000000000`，上线替换；不要提交 AppSecret |
| 云环境 ID | `miniprogram/utils/config.js → CLOUD_ENV` | 占位 `YOUR_CLOUD_ENV_ID`；同步写 `config/app.env` |
| 订阅模板 ID | `miniprogram/utils/config.js → SUBSCRIBE_TEMPLATE_IDS` | 占位空串；也写 `config/app.subscribeTemplates` |
| 模板字段 | `miniprogram/utils/config.js → SUBSCRIBE_FIELD_KEYS`、`common/lib/subscribe.js → buildData` | 默认 `thing1/time2/thing3`，需按真实模板调整 |
| 管理员白名单 | `config/app.adminWhitelist` | 至少 1 个 openid；为空时管理端不可用 |
| 内容安全开关 | `config/app.contentCheckEnabled` | 默认 true |
| 容量限制 | `config/app.limits` | `maxParticipants=2000`、`maxExportRows=2000`、`maxFilesPerTask=30` |
| 上传票据 TTL | `common/lib/constants.js → LIMITS.uploadTicketTtlMs` | 2 小时 |
| 临时链接 TTL | `LIMITS.tempUrlTtlMs` | 2 小时 |
| 导出保留 | `LIMITS.exportExpireMs` | 7 天 |
| 导出僵死 | `LIMITS.exportStaleMs` | 10 分钟 |
| 修改期默认 | `LIMITS.defaultRevisionHours` | 24 小时 |
| 催办限频/上限 | `LIMITS.urgeIntervalMs/urgeMaxUsers` | 10 分钟 / 200 人 |
| 提醒批量 | `LIMITS.maxReminderSendsPerRun/maxReminderTasksPerRun` | 300 人/轮、30 任务/轮 |
| 触发器 | `cloudfunctions/scheduler/config.json` | `closeTasks` 5 分钟、`scanReminders` 10 分钟、`dailyMaintenance` 每日 03:10 |
| 隐私文案 | `pages/common/privacy/index.wxml`、`utils/config.js → PRIVACY_UPDATED_AT` | 按单位实际情况补充联系方式与保留期 |

云函数运行配置：仓库没有为每个函数声明超时/内存；`13-acceptance.md` §6-6 要求部署时对 `exportSvc`、`scheduler`、`worker` 配置 60 秒超时，其余按实际调整。这是部署动作，不是代码内置值。

---

## 7. 本地开发与测试

### 7.1 环境

- Node.js ≥18（项目在 Node 22 验证）。
- 微信开发者工具（基础库 ≥2.16.1）。
- 已开通云开发的小程序 AppID（真机/云端验证必需）。

### 7.2 命令

```bash
cd work-collector-miniapp
npm install          # 根依赖：eslint 8.57.1、exceljs 4.4.0（bench 用）
npm test             # node --test tests/*.test.js
npm run check        # JS 语法 / JSON / 页面四件套 / 组件 / 云函数结构
npm run check:rules  # 10 集合规则 + 索引 + 4 条关键查询覆盖
npm run lint         # ESLint（需先 npm install）
npm run prepare:functions  # 复制 common 到 9 个函数
npm run bench        # 2000×30 导出组装压测
npm run verify       # test + check + check:rules + lint
```

### 7.3 测试文件

`tests/` 共 20 个文件、178 条（`1750d0c`）：

| 文件 | 覆盖 |
| --- | --- |
| `constants.test.js` | 双端常量一致性 |
| `time.test.js` | 时间格式化、CST、时间偏差 |
| `status.test.js` | 六态推导、五桶、必填进度 |
| `validate.test.js` | 规则/命名/资料/退回校验 |
| `file.test.js`、`media.test.js` | 扩展名、大小、魔数、图片可见性 |
| `submit` 相关（`round4/review-fixes`） | 提交、冲突、删除回退 |
| `expiry.test.js` | 修改期过期落库、截断边界 |
| `reminder.test.js` | 阈值窗口、幂等、限频 |
| `broadcast.test.js` | 广播分页、轮转、租约、`closeEpoch` |
| `pagination.test.js` | 复合游标去重 |
| `permissions.test.js` | 41 动作越权矩阵 |
| `privacy.test.js` | 未同意最小字段、入口拦截、迁移 |
| `export.test.js` | 行数/列/CSV 注入/60000 上限 |
| `rules.test.js` | 集合规则/索引声明 |
| `consistency.test.js` | 文档与常量一致性 |
| `miniprogram.test.js` | 页面/组件静态约束 |
| `review-fixes.test.js` | 历次评审修复回归 |

### 7.4 本次本地复跑结果

```text
node --test tests/*.test.js   → # tests 178 / # pass 178 / # fail 0
node tools/check-syntax.mjs   → ✓ JS 91 个、JSON 48 个、页面四件套/组件/tabBar/云函数结构通过
node tools/db/check-rules.mjs → ✓ 集合 10 个全部 read=false/write=false；✓ 索引 29 个；✓ 关键查询 4 条均有索引覆盖
```

> `npm run lint` 需要 `npm install` 安装 ESLint；报告记录 `1750d0c` 为 0 error / 0 warning。本次未安装依赖，未复跑 lint。
> `npm run bench` 报告值：`totalMs 343`（buildRows 40 / addRows 25 / write 277）、`bufferMB 0.3`；README 另记录一次 351ms，属运行波动。

---

## 8. 部署

完整步骤、控制台操作与 30 条冒烟清单见仓库内 `work-collector-miniapp/docs/deployment.md`。摘要：

1. 开发者工具导入 `work-collector-miniapp/`，替换 `project.config.json` 的 AppID。
2. 创建云环境，替换 `miniprogram/utils/config.js` 的 `CLOUD_ENV`，并写入 `config/app.env`。
3. 创建 10 个集合，安全规则全部 `{"read": false, "write": false}`。
4. 按 `tools/db/indexes.json` 创建 29 条索引（至少包含 4 条 `required` 关键索引）。
5. 初始化 `config/app`：`npm i -D @cloudbase/node-sdk` 后用 `tools/db/seed-config.mjs`，或在控制台手填 `_id=app`。
6. 安装并打包云函数：

```bash
for dir in auth taskUser taskAdmin fileSvc submitSvc msgSvc exportSvc scheduler worker; do
  (cd cloudfunctions/$dir && npm ci --omit=dev)
done
npm run prepare:functions
```

7. 开发者工具逐个云函数右键 → **上传并部署：所有文件**；不要用“云端安装依赖”，否则 `@collector/common` 缺失。
8. 上传 `scheduler` 时勾选“上传触发器”，确认 3 个 timer 生效。
9. 申请订阅消息模板，填入 `config/app.subscribeTemplates` 与 `miniprogram/utils/config.js`，核对 `buildData` 字段。
10. 云存储权限设为“仅创建者可读写”；按需开启容量告警。
11. 按 `docs/deployment.md` §8 执行冒烟：登录/资料、角色、建任务、发布、上传非法文件、提交、连点、退回、催办、统计、导出、截止、延期、提醒、越权、截止后退回、分页、修复名单、审计/图片复核、角色撤销、广播、内容安全、通知续跑、状态回写、隐私强制、导出压测、确认时复检、修改期落库。

---

## 9. 质量与证据

### 9.1 门禁

| 项 | 结果 | 来源 |
| --- | --- | --- |
| 仓库单测 | **178/178**（`1750d0c`） | `13` §0、本次复跑 |
| 阶段六用例 | **120/120**（`4c03e26`） | `11` §4 |
| 定向复测 | **12/12**（P1-01/P1-02） | `11` §3 |
| `npm run check` | 91 JS / 48 JSON / 结构通过 | `11` §1、本次复跑 |
| `npm run check:rules` | 10 集合、29 索引、4 关键查询 | 本次复跑（报告基线为 28） |
| `npm run lint` | 0 error / 0 warning | `11` §1、`13` §0 |
| `npm run prepare:functions` | 9 个函数 | `11` §1 |
| 依赖审计 | 11 项：0 critical / 7 high / 8 moderate | `13` §5.4（`10`/`12` 为 0/2/9，advisory 更新导致口径差异） |

### 9.2 108 条 AC

| 分组 | 总数 | 本地通过 | 本地失败 | 需真机/云 | 无法验证 |
| --- | --- | --- | --- | --- | --- |
| P0 | 76 | 66 | 0 | 8 | 2 |
| P1 | 32 | 28 | 0 | 3 | 1 |
| 合计 | 108 | **94** | **0** | **11** | **3** |

需真机/云（11）：A-01、H-09、J-06、K-02、K-03、K-05、K-09、L-06、M-01、M-02、M-03。
无法验证（3）：C-06（需求与“总量 ≤30”互斥）、M-05、M-06。

### 9.3 性能基线（测试基线，非生产结论）

| 场景 | 结果 | 边界 |
| --- | --- | --- |
| bench 2000×30 组装 + ExcelJS | 343ms | 不含任何 DB 查询 |
| 导出端到端（内存库） | 24.2s（xlsx）/22.5s（csv），624 读/4 写，600 页 | 云端推算 18–48s，未实测 |
| 20000 文件扫描 + CSV | 2.4s | 文件清单路径 |
| 50 任务轮转通知 | 128ms（6 轮） | 不含微信 API 时延 |
| 200 人名单分页 | 10 页取尽 | 分页正确性 |
| 连点提交 5 次 | 1 成功 + 4 `E_CONFLICT` | 内存库串行事务，真实并发未验证 |

---

## 10. 已知限制与风险

### 10.1 产品/工程限制

1. 图标为 WXSS 绘制，未提供设计稿要求的 PNG 位图。
2. 单包结构，未拆分包；管理端与用户端在同一包内。
3. 全员范围只包含发布时已登录且未停用的普通用户。
4. 单任务名单/导出 ≤2000 行；附件扫描上限 60000（2000×30）。
5. 提醒每 10 分钟扫描，精度 ±10 分钟；订阅消息受授权次数限制。
6. 全员发布逐用户写站内消息，2000 人耗时较长；worker 有 40 秒预算与日维护续跑。
7. 内容安全：文本异常降级放行；图片异步检测需要消息推送回调，本仓库未实现回调云函数，未回落图片 24 小时降级 `unknown`，由人工复核。
8. 订阅消息字段使用 `thing1/time2/thing3` 占位，必须按真实模板调整。
9. 依赖仍有 7 high / 8 moderate，来自 SDK 与 ExcelJS 传递依赖，官方暂无兼容修复版本。
10. 云函数依赖需精确锁定并在部署前 `npm ci`；`@collector/common` 必须本地打包。
11. `taskUser.myTasks` 单次扫描 500 条，超出静默截断（P2-10）。

### 10.2 需求偏差（9 项，均有记录）

| 编号 | 偏差 | 影响 | 状态 |
| --- | --- | --- | --- |
| D-1 | 导出临时链接 2 小时（需求写 24 小时） | 2 小时后需重新导出/取链接 | P2-02，待产品确认 |
| D-2 | AC-C-06 前置与“单任务 ≤30”互斥 | 该 AC 不可执行 | P2-01，需产品裁决 |
| D-3 | 无独立部门下拉，关键词同时匹配姓名/部门/学号 | 部门筛选可用但非独立控件 | P2-11 |
| D-4 | `myTasks` 单次 ≤500 条 | 个人任务 >500 可能少算 | P2-10 |
| D-5 | 内容安全 API 异常 fail-open | 极端情况违规内容可能入库 | P2-09，需合规确认 |
| D-6 | 历史 `closed` 任务默认“已通知”，不补发 | 老数据无截止通知 | P2-08 |
| D-7 | 提醒 ≤300 人/轮、30 任务/轮；截止通知 ≤10 任务/轮 | 50 任务约 25 分钟完成 | P2-07 |
| D-8 | 2000×30 导出 624 查询，云端可能逼近 60s | 大规模导出有超时风险 | P2-05，必须云环境实测 |
| D-9 | 复合游标 `_id` 未入索引；租约/事务真实并发未验证 | 云端可能内存排序/冲突重试异常 | P2-03/P2-04 |

### 10.3 剩余 P2（12 项）

P2-01、P2-02、P2-03、P2-04、P2-05、P2-06、P2-07、P2-08、P2-09、P2-10、P2-11、P2-12。均不构成代码级上线阻断；**唯一“实质阻断”是 P2-05 的云端 60 秒实测**。

---

## 11. 故障排查

### 11.1 部署类

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `Cannot find module '@collector/common'` | 用了“云端安装依赖” | 本地 `npm ci` → `npm run prepare:functions` → “所有文件”上传 |
| 页面空白、请求全失败 | `CLOUD_ENV` 未替换/环境不存在 | 检查 `utils/config.js` 与控制台环境 ID |
| 管理端无“管理” | openid 不在白名单 | 更新 `config/app.adminWhitelist`；角色实时生效 |
| 上传提示“文件不合法” | 文件头与扩展名不符 | 用真实文件；检查 `fileSvc` 日志与 `checkMagic` 支持类型 |
| 提醒无订阅消息 | 模板为空或未授权 | 填模板；查看日志 `skipped_no_template` / `skipped_no_quota` |
| 导出一直生成中 | 云函数超时被杀 | 10 分钟自动失败；重试或改 CSV/分批 |
| 统计对不上 | 名单未就绪/定时器未跑 | 查 `rosterState`；修复名单；等日维护 |
| 截止后退回不能上传 | 修改截止已过 | 重新退回并延长修改截止；查 `revisionDeadlineMs` |

### 11.2 代码类

| 现象 | 排查点 |
| --- | --- |
| 提交报 `E_CONFLICT` | `submitSvc.submit` 事务中的 `baseVersion`；页面是否在提交前重新加载 |
| 上传确认报 `E_DEADLINE_PASSED` | `assertOperableSubmission`；`rejectCode` 区分 `overdue/archived/revision_expired` |
| 统计“待修改”虚高 | 是否有 `need_revision` 超过 `revisionDeadlineMs` 未落库；运行 `worker {"job":"expireRevisions"}` |
| 已交数在删除附件后下降 | `recomputeSubmission` + `nextStatusAfterRecompute`；检查是否满足必填 |
| 名单少人 | `rosterState/rosterCount`；复合游标；全员范围只含活跃普通用户 |
| 截止通知漏发 | `closedNotified/closedNotifyCursor/closedNotifyCount`；租约与 15 秒预算；多轮续跑 |
| 导出文件数不一致 | `scanFiles` 上限 60000；`status=active`；待审图片占位规则 |
| 图片一直 pending | `mediaCheckAsync` 无回调；24 小时降级；人工复核 |

### 11.3 日志与追踪

- 所有响应带 `traceId`；云函数日志按 `traceId` 检索。
- `audit_logs` 记录：`task_create/task_publish/task_changed/deadline_extend/role_grant/submit/revision/urge/export/file_download/media_review` 等。
- `reminder_logs` 记录每次提醒/催办/退回的通道、状态、错误码。
- 排查顺序：页面提示错误码 → 云函数日志 → 对应集合文档 → `audit_logs/reminder_logs`。

---

## 12. 二次开发指南

### 12.1 新增一个云函数 action

1. 在 `cloudfunctions/common/lib/permissions.js` 的 `ACTION_ROLES` 增加 `{ 函数名: { action: ['角色'] } }`。
2. 在对应 `cloudfunctions/<fn>/index.js` 增加 `if (action === 'xxx') return await xxx(...)`。
3. 业务逻辑优先放 `common/lib/` 的纯函数，便于单测；数据库/云 SDK 由调用方注入。
4. 在 `miniprogram/services/` 增加封装，页面只调 service。
5. 在 `tests/` 增加越权、参数、状态断言；`npm run verify`。
6. 重新 `npm run prepare:functions` 并部署。

### 12.2 新增集合或索引

1. 在 `tools/db/collections.json` 增加集合与 `read:false/write:false` 规则。
2. 在 `tools/db/indexes.json` 增加索引；若为关键查询，加入 `required`。
3. `npm run check:rules` 必须通过。
4. 在控制台创建集合与索引，应用安全规则。
5. 如需迁移，写入 `scheduler.dailyMaintenance` 的分页作业，每轮设上限与游标。

### 12.3 修改限额或默认值

- 双端同源：`cloudfunctions/common/lib/constants.js` 与 `miniprogram/utils/constants.js` 必须同步修改；`tests/constants.test.js` 会校验。
- 修改后检查 `validate.js`、页面提示文案、`docs/deployment.md` 与 `12-data-analysis.md` 的口径。

### 12.4 调整状态机

- 唯一实现点：`common/lib/status.js` 的 `deriveSubmissionStatus/canOperateSubmission/nextStatusAfterRecompute/summarize`。
- 修改必须同步：`USER_TABS`、`SUBMISSION_STATUS_LABELS`、`components/status-tag`、导出 `SUBMISSION_STATUS_LABELS`、统计五桶、`tests/status.test.js`。
- 严禁在页面自行推导状态；客户端只渲染接口返回的 `effectiveStatus`。

### 12.5 接入订阅消息模板

1. 公众平台申请模板，记录模板 ID 与字段 key。
2. 写 `config/app.subscribeTemplates.deadline/revision` 与 `miniprogram/utils/config.js`。
3. 如字段不同，改 `common/lib/subscribe.js → buildData` 与 `SUBSCRIBE_FIELD_KEYS`。
4. 真机验证授权、下发、点击进入详情；模板缺失时应看到 `skipped_no_template` 而不是报错。

### 12.6 接入图片异步审核回调

当前仓库未实现消息推送回调云函数。二次开发建议：

1. 新建 HTTP 接入服务或云函数接收微信消息推送。
2. 校验签名，解析 `mediaCheckAsync` 事件。
3. 按 `trace_id/fileId` 写 `submission_files.mediaCheck = pass/rejected`，命中风险时置 `rejected` 并 `recomputeSubmission`。
4. 写审计；保留 24 小时降级兜底。

### 12.7 代码约定

- 云函数 Node CommonJS，`'use strict'`。
- 错误统一 `AppError` + `ERR`；不要直接抛字符串。
- 时间用 `Date.now()` 与 `*Ms` 字段；禁止客户端时间参与截止判断。
- 分页必须复合游标；不要只按时间字段翻页。
- 批量写用 `chunk` + 并发上限（20），避免云数据库限流。
- 关键写操作写审计；消息写 `bizKey` 保证幂等。
- 新增页面时同步 `app.json`、页面四件套；`npm run check` 会校验。

---

## 13. 附录：文件索引

| 关注点 | 文件 |
| --- | --- |
| 登录/隐私/角色 | `cloudfunctions/auth/index.js`、`common/lib/actor.js`、`common/lib/permissions.js`、`miniprogram/app.js`、`pages/login/index.js` |
| 建任务/发布/名单 | `cloudfunctions/taskAdmin/index.js`（`createDraft/publish/repairRoster`）、`common/lib/validate.js`、`cloudfunctions/worker/index.js` |
| 上传/校验/图片 | `cloudfunctions/fileSvc/index.js`、`common/lib/validate.js`、`common/lib/fileSig.js`、`common/lib/media.js`、`miniprogram/services/file.js` |
| 状态/统计 | `common/lib/status.js`、`common/lib/exportRows.js`、`pages/admin/task-stats/index.js` |
| 提交/退回/延期 | `cloudfunctions/submitSvc/index.js`、`cloudfunctions/taskAdmin/index.js`、`common/lib/maintenance.js` |
| 提醒/截止广播 | `cloudfunctions/scheduler/index.js`、`common/lib/reminder.js`、`common/lib/closeNotify.js`、`common/lib/subscribe.js` |
| 导出 | `cloudfunctions/exportSvc/index.js`、`common/lib/exportRows.js`、`miniprogram/services/exporter.js` |
| 集合/索引/规则 | `tools/db/collections.json`、`tools/db/indexes.json`、`tools/db/check-rules.mjs` |
| 部署/冒烟 | `docs/deployment.md`、`README.md` |
| 测试 | `tests/*.test.js`、`tools/check-syntax.mjs`、`tools/bench-export.mjs` |
