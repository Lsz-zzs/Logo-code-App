# 收集管家 · 微信小程序

面向学校/单位的材料收集工具：管理员发布任务、按附件分组收集材料、提醒与催办、退回修改、统计与导出；用户在微信内查看任务、上传附件、提交与修改、接收站内消息。

- 形态：微信原生小程序 + 微信云开发（云函数 / 云数据库 / 云存储 / 定时触发器 / 订阅消息）
- 角色：普通用户（user）与管理员（admin），管理员由 `config/app.adminWhitelist` 中的 openid 决定
- 目录：本仓库 `work-collector-miniapp/`，不改动 `info-entry-system/` 与 `汇报材料/`

## 1. 目录结构

```text
work-collector-miniapp/
├── project.config.json              # 小程序项目配置（AppID 为占位）
├── package.json                     # 根级 npm test / check 脚本
├── .gitignore
├── miniprogram/
│   ├── app.js / app.json / app.wxss / sitemap.json
│   ├── custom-tab-bar/              # 自定义 tabBar，按角色渲染首项
│   ├── components/
│   │   ├── status-tag/              # 6 个提交态：颜色 + 文字 + 图标
│   │   ├── progress-bar/
│   │   ├── countdown/
│   │   ├── empty-state/
│   │   ├── search-bar/
│   │   ├── sheet/
│   │   ├── confirm-dialog/
│   │   └── pager/
│   ├── pages/
│   │   ├── login/                   # 登录 + 隐私勾选
│   │   ├── profile/                 # 资料完善/编辑
│   │   ├── user/tasks/              # 用户任务列表（4 Tab）
│   │   ├── user/task-detail/        # 任务详情、上传、提交/重提
│   │   ├── messages/                # 消息中心
│   │   ├── mine/                    # 我的
│   │   ├── admin/tasks/             # 管理工作台
│   │   ├── admin/task-edit/         # 创建/编辑任务 + 发布后设置
│   │   ├── admin/task-stats/        # 进度、名单、催办、退回、导出、提醒
│   │   ├── admin/participants/      # 参与人选择/追加
│   │   └── common/privacy/          # 隐私保护指引
│   ├── services/                    # 云函数调用与错误处理
│   │   ├── cloud.js                 # callFunction 封装、serverTime 校准
│   │   ├── auth.js / userTask.js / adminTask.js
│   │   ├── file.js                  # 两阶段直传
│   │   ├── submit.js / msg.js / exporter.js
│   ├── store/session.js             # 会话与角色缓存
│   ├── styles/tokens.wxss           # 设计 token
│   └── utils/                       # constants/time/status/file/validators/config
├── cloudfunctions/
│   ├── common/                      # 共享库（纯逻辑 + db/鉴权/消息/订阅）
│   │   ├── lib/{constants,status,validate,reminder,fileSig,exportRows,pagination,permissions,...}.js
│   │   └── index.js
│   ├── auth/ taskUser/ taskAdmin/
│   ├── fileSvc/ submitSvc/ msgSvc/ exportSvc/
│   ├── scheduler/                   # 3 个 timer 触发器
│   └── worker/                      # 名单物化 / 批量消息（仅内部调用）
├── tools/
│   ├── check-syntax.mjs             # JS/JSON/页面/组件静态检查
│   ├── prepare-functions.mjs        # 把 common 复制进各函数 node_modules
│   └── db/{collections,indexes}.json、check-rules.mjs、seed-config.mjs
├── tests/                           # node:test 纯逻辑与静态约束测试
├── .eslintrc.json                   # ESLint 配置（云函数 Node + 小程序全局变量）
├── .eslintignore
├── package.json / package-lock.json # lint 开发依赖（eslint 8.57.1，锁文件保证可复现）
└── docs/deployment.md               # 建集合/索引/规则、部署、触发器、冒烟清单
```

## 2. 快速开始

环境要求：Node.js ≥ 18（本项目在 Node 22 验证）、微信开发者工具（基础库 ≥ 2.16.1）、已开通云开发的小程序 AppID。

```bash
cd work-collector-miniapp
npm install          # 仅安装 lint 开发依赖（eslint）
npm test             # node --test tests/*.test.js
npm run check        # JS 语法 / JSON / 页面四件套 / 组件 / 云函数目录检查
npm run check:rules  # 集合安全规则与索引静态检查
npm run lint         # ESLint（.eslintrc.json，云函数 + 小程序两套全局变量）
npm run verify       # 依次执行 test / check / check:rules / lint
```

`npm install` 不会安装云函数依赖；云函数依赖见第 5 节。

## 3. 数据模型（云数据库 10 个集合）

| 集合 | 作用 | 关键字段 |
| --- | --- | --- |
| `users` | 用户资料与角色缓存，`_id = openid` | `name/dept/studentNo/phone`、`role`、`status`、`profileComplete`、`searchKey` |
| `tasks` | 任务主表 | `title/description/deadlineMs`、`status(draft/published/closed/archived)`、`scopeType`、`participantIds`、`rules[]`、`reminderOffsets[]`、`reminderEnabled`、`reminderEpoch`、`rosterState`、`rosterCount`、`stats` |
| `submissions` | 名单行（应交记录），`_id = taskId__userId` | `status`、`version`、`satisfied`、`ruleCounts`、`fileCount`、`userSnapshot`、`reviewNote`、`revisionDeadlineMs`、`lastUrgedAtMs` |
| `submission_files` | 附件票据与结果 | `submissionId/taskId/userId/ruleKey`、`cloudPath/fileId`、`size/ext/magicOk`、`status(uploading/active/deleted/rejected)`、`ticketExpireAtMs` |
| `reminders` | 提醒配置快照（预留） | `taskId`、`userId`、`offsets` |
| `reminder_logs` | 提醒/催办/退回日志，`_id = 幂等键` | `type`、`channel`、`offsetMinutes`、`status`、`batchId` |
| `messages` | 站内消息（必达通道） | `userId`、`type`、`title/content`、`readAtMs`、`bizKey` |
| `exports` | 导出任务 | `taskId`、`format`、`status`、`progress`、`fileId/fileName/size`、`expireAtMs` |
| `audit_logs` | 审计日志（只写） | `operatorId`、`action`、`targetType/targetId`、`detail` |
| `config` | 全局配置与任务锁 | `config/app`、`job_lock_closeTasks`、`job_lock_scanReminders` |

规则：**全部集合 `read: false` / `write: false`**，客户端读写一律经云函数。索引清单见 `tools/db/indexes.json`。

附件云存储目录：

```text
attachments/{env}/{taskId}/{openid}/{ruleKey}/{timestamp}-{rand}.{ext}
exports/{env}/{taskId}/{exportId}.{xlsx|csv}
```

## 4. 云函数与 action 清单

| 云函数 | action |
| --- | --- |
| `auth` | `login`、`saveProfile`、`getMe` |
| `taskUser` | `myTasks`、`taskDetail`、`mySubmission` |
| `taskAdmin` | `createDraft`、`updateDraft`、`publish`、`extendDeadline`、`appendParticipants`、`archive`、`listTasks`、`getTask`、`getStats`、`listParticipants`、`getSubmission`、`returnSubmission`、`urge`、`listReminderLogs`、`updateReminders`、`searchUsers`、`listAudit`、`repairRoster` |
| `fileSvc` | `createUploadTicket`、`confirmUpload`、`deleteFile`、`listFiles`、`getFileUrl`、`listMediaPending`、`reviewMedia` |
| `submitSvc` | `submit`、`precheckSubmit` |
| `msgSvc` | `list`、`unreadCount`、`markRead`、`reportSubQuota` |
| `exportSvc` | `create`、`get`、`list`、`fileUrl` |
| `scheduler` | timer：`closeTasks`（5 分钟）、`scanReminders`（10 分钟）、`dailyMaintenance`（每日 03:10） |
| `worker` | `materializeRoster`、`bulkNotify`、`notifyClosedTask`、`expireRevisions`（仅内部调用） |

统一返回：成功 `{ ok: true, data, traceId, serverTime }`；失败 `{ ok: false, code, message, detail, traceId, serverTime }`。入口先做 openid 鉴权、角色判定与 action 白名单（`common/lib/permissions.js`）。

## 5. 部署

完整步骤与冒烟清单见 [docs/deployment.md](docs/deployment.md)。摘要：

1. 微信开发者工具导入本目录，填写真实 AppID，开通云开发并记录环境 ID。
2. 在云开发控制台创建 10 个集合，安全规则均为 `{"read": false, "write": false}`，按 `tools/db/indexes.json` 建索引。
3. 写入 `config/app`：管理员 openid、订阅模板 ID、限制（`tools/db/seed-config.mjs` 或控制台手填）。
4. 安装并部署云函数：

```bash
cd cloudfunctions/auth && npm install
# 其余 8 个函数同样执行 npm install（exportSvc 会安装 exceljs）
cd ../.. && npm run prepare:functions
```

然后在开发者工具中逐个右键云函数 → **上传并部署：所有文件**（不要用“云端安装依赖”，因为 `@collector/common` 是 `file:../common`，云端无法解析）。

5. 上传 `scheduler` 时勾选“上传触发器”，确认 3 个 timer 已生效。
6. 替换 `miniprogram/utils/config.js` 的 `CLOUD_ENV` 与订阅模板 ID。
7. 真机预览：登录 → 完善资料 → 管理员建任务 → 发布 → 用户上传/提交 → 催办/退回 → 导出。

## 6. 关键机制

- **状态机**：`pending / need_revision / submitted / submitted_locked / overdue / revision_expired` 六态由服务端 `deriveSubmissionStatus` 统一推导；`submitted_locked` 用户端归“已截止”Tab，显示“已提交（已截止）”。
- **五桶统计**：`已交 = submitted + submitted_locked`，`已截止未交 = overdue + revision_expired`，另含 `needRevision`、`pending`，四者之和恒等于 `total`（有单测覆盖闭合性）。
- **两阶段直传**：`createUploadTicket` 校验类型/数量/命名/大小并写票据 → 客户端 `wx.cloud.uploadFile` → `confirmUpload` 用临时链接 Range 请求读取真实大小与文件头魔数，校验失败自动删除云文件并置 `rejected`；票据 2 小时失效。
- **提交**：`submitSvc` 事务 + `baseVersion` 乐观锁，连点只成功一次；必填未完成时返回缺失分组明细。
- **导出**：`exportSvc.create` 用 ExcelJS 生成 xlsx（失败可切 csv），落云存储并写 `exports`；前端轮询 `get` 后 `openDocument` / `shareFileMessage`；60 秒内重复请求复用同一导出，文件 7 天过期。
- **提醒**：10 分钟一次的 `scanReminders`，按“最近阈值窗口”发一次；站内消息必达，订阅消息在模板未配置/无授权时安全跳过并记录；幂等键 `t:{taskId}:{userId}:{offset}:{channel}:e{epoch}`，延期或改阈值时 `reminderEpoch + 1` 重新开窗；催办 10 分钟限频、单次 ≤200 人。
- **名单快照**：发布时对全员或指定人员生成 `submissions`；>200 人由 `worker` 分片物化（40 秒预算），中断由日维护续跑。全员范围只包含已登录的活跃普通用户。
- **进度页轮询**：仅管理端进度页 5 秒轮询，单请求锁，连续失败指数退避至 60 秒；`onHide/onUnload` 清理定时器。

- **修改窗口**：`common/lib/status.js` 的 `canOperateSubmission/assertOperableSubmission` 是唯一判定点。任务截止后，`need_revision` 且未超过 `revisionDeadlineMs` 仍允许开票、上传、删除、重提；仅 `overdue/submitted_locked/revision_expired/archived` 拒绝。票据 2 小时有效，因此 `confirmUpload` 在写 `active` 之前按票据重新读取提交记录并再跑一次该判定（截止后才确认、任务已作废、修改期已过都会被拒，并删除已上传对象、票据置 `rejected`），不再只依赖开票时刻的校验。
- **修改期落库**：`need_revision` 超过 `revisionDeadlineMs` 由 `common/lib/maintenance.js` 的 `expireRevisionRows` 不限定任务状态地扫描落库为 `revision_expired`（`closeTasks` 每轮 + `dailyMaintenance` 兜底，单轮最多 1000 行，更新条件重复校验 `revisionDeadlineMs<=now` 以避开与延期的并发；也可调 `worker {"job":"expireRevisions"}` 立即补扫），落库后按 raw 聚合重算五桶。`extendDeadline` 把 `overdue`→`pending`、`submitted_locked`→`submitted`、`revision_expired` 与未落库的超期 `need_revision`→`need_revision`，窗口统一重算为“新截止 + 24h”。
- **角色实时判定**：除 `auth` 外所有入口调用 `resolveActor`，按 `config/app.adminWhitelist` 实时计算角色；`users.role` 只作展示缓存，撤销管理员后无需重新登录立即失效。
- **分页游标**：名单、任务、消息、导出、名单物化、站内广播统一使用 `(时间字段, _id)` 复合游标（`pagination.cursorWhere/compositeCursor`），同毫秒批量置位不会丢行；导出扫描为升序复合游标。`pagedScan` 对对象游标按 `JSON.stringify` 判重，避免复合游标全部退化成 `[object Object]` 提前停止。
- **名单可重试**：发布时先置 `rosterState=building` 再物化，成功后才 `ready`；失败保持 building，可由 `taskAdmin.repairRoster`、每日维护或重新发布续跑。日维护发现“ready 但实际行数少于登记人数”会自动回退 building 重建。
- **导出自愈**：`processing` 超过 10 分钟视为僵死，`exportSvc.get/create` 与每日维护都会置 `failed`（“生成超时，请重试”），不会永久卡住。
- **图片内容安全**：≤1MB 图片在 `confirmUpload` 用同步 `imgSecCheck` 判定，命中 87014 直接拒绝本次上传（文件删除、票据 rejected）；超过 1MB 或同步接口不可用时退回 `mediaCheckAsync`（`pending`，无回调则 24h 降级 `unknown`）。`pending/unknown` 图片对**他人**隐藏，但管理员详情以“待审核 + 数量”占位展示、导出保留文件行并标注“（待审核）”，详情/导出/统计计数一致；复核页支持查看原图、通过/下架，下架等同删除并升版本。
- **状态回写**：附件删除/内容安全下架后，`nextStatusAfterRecompute` 把 raw status 回写为有效状态，覆盖 `submitted_locked`、`submitted`、`pending`、`overdue`、`revision_expired`，保证按 raw 聚合的五桶统计与详情/导出一致。
- **截止通知续跑**：`closeTasks` 先置 `closed` 与 `closedNotified=false`，再用 `drainBroadcast` 按 15 秒预算分批广播并持久化 `closedNotifyCursor/closedNotifyCount`；只有取到空页/末页才置 `closedNotified=true`，预算耗尽保持 `false` 并留游标。多任务按 `closedNotifyTouchedAtMs` 轮转，避免首个大任务饿死后续任务；任务级租约 + 消息确定性 `_id` 防止 scheduler/worker 并发重复；`closeEpoch` 保证“重开再关闭”能再发一次 `task_closed`。
- **导出安全**：附件扫描上限覆盖 2000×30，不再静默截断；CSV 对 `= + - @` 开头前置单引号防公式注入；下载链接统一 2 小时有效、文件保留 7 天可重新生成链接。
- **隐私同意（服务端强制）**：`common/lib/actor.js` 的 `assertPrivacy` 接入 `resolveActor`，taskUser/taskAdmin/fileSvc/submitSvc/msgSvc/exportSvc 未同意统一返回 `E_PRIVACY_REQUIRED`；`auth.saveProfile` 在读取姓名/部门/学号/手机号之前强制校验；worker 管理入口同样校验。`auth.login/getMe` 是同意前置接口，返回 `C.sanitizeUser` 的白名单字段——未同意时只有 `userId/role/status/profileComplete/privacyAgreed`，不含任何 PII；同意后才附带姓名/部门/学号/手机号。前端 `bootstrap/guardPrivacy/guardRole/login` 与 mine/messages/task-detail/profile 页面守卫对 `privacyAgreed=false` 的本地会话强制回登录页，profile 收到 `E_PRIVACY_REQUIRED` 也会跳回隐私页。存量用户由日维护分页补 `privacyAgreedAtMs=0` 后重新同意。
- **审计可读**：`listAudit` 返回 `detailText`（含导出行数/格式/大小等），管理端日志弹层直接展示。

## 7. 验收标准覆盖（按需求分组）

| 需求分组 | 实现位置 |
| --- | --- |
| A 登录/角色/权限 | `auth`、`common/lib/actor.js`、`permissions.js`、`app.js`、自定义 tabBar、各页 `guardRole` |
| B 任务创建/发布 | `admin/task-edit`、`taskAdmin.createDraft/updateDraft/publish`、`common/lib/validate.js` |
| C 附件规则/上传 | `fileSvc`、`components`、`utils/file.js`、`common/lib/fileSig.js` |
| D 命名规则 | `validate.js`（模板/正则/示例）、`task-edit` 实时示例、`task-detail` 命名提示 |
| E 提交/修改/删除 | `submitSvc`、`fileSvc.deleteFile`、`task-detail` |
| F 状态机 | `common/lib/status.js`、`submission_status` 派生、`components/status-tag` |
| G 截止/锁定 | `scheduler.closeTasks`、读时懒计算、附件/提交/删除二次校验 |
| H 提醒 | `scheduler.scanReminders`、`common/lib/reminder.js`、`subscribe.js` |
| I 催办 | `taskAdmin.urge`、`task-stats` 催办面板与结果 |
| J 统计/进度 | `taskAdmin.getStats`、进度页五卡与 5 秒轮询 |
| K 导出 | `exportSvc`、`task-stats` 导出面板与轮询 |
| L 安全/健壮性 | 集合全关、鉴权白名单、魔数校验、审计、幂等键、事务与版本锁 |

## 8. 已执行的验证（沙箱内，可复现）

```bash
npm test             # 178 条测试全部通过（本轮新增：确认时复检、修改期过期落库、延期计数不重复、截断边界、必需索引覆盖）
npm run check        # 91 个 JS 文件 node --check 通过、48 个 JSON 解析通过、页面四件套与组件检查通过
npm run check:rules  # 10 个集合 read/write=false、29 个索引引用与重名检查、4 条关键查询索引覆盖检查通过
npm run bench        # 2000 人 × 30 文件导出压测（根依赖已含 exceljs，干净仓库 npm install 即可复现）
npm run lint         # ESLint 8.57.1（本地 devDependency），0 error 0 warning
```

> 说明：上一轮提交时 ESLint 是通过 `npx --yes eslint@8` 临时执行的，仓库内没有配置与依赖，因此评审无法复现。本版已补齐 `.eslintrc.json`、`.eslintignore`、`package.json` 的 `eslint` devDependency 与 `package-lock.json`，`npm install && npm run lint` 可直接复现。

导出压测（Node 22，沙箱本机，非云环境）：

```json
{
  "users": 2000,
  "files": 60000,
  "exportedRows": 2000,
  "buildRowsMs": 42,
  "exceljsAddRowsMs": 26,
  "exceljsWriteMs": 282,
  "totalMs": 351,
  "bufferMB": 0.3
}
```

结论：ExcelJS 生成本身约 0.34–0.4 秒（多次运行波动），远低于 60 秒，不需要为它改异步 worker；真正的风险在云数据库 600 次串行分页查询（本地无法测），需在真实云环境按 deployment.md 压测，超时再迁 worker。

依赖安全（`npm audit`，官方 registry）：

```bash
# 升级前：wx-server-sdk ~2.6.3 + exceljs 4.4.0 → 2 critical / 10 high / 12 moderate（24）
# 升级后：wx-server-sdk ^4.0.3 + exceljs 4.4.0 → 0 critical / 7 high / 8 moderate（15）
mkdir -p /tmp/depaudit && cd /tmp/depaudit
printf '{"name":"audit","version":"1.0.0","private":true,"dependencies":{"wx-server-sdk":"^4.0.3","exceljs":"^4.4.0"}}' > package.json
npm install --omit=dev --no-fund --no-audit
npm audit --registry=https://registry.npmjs.org
```

未执行、也不声称通过：微信开发者工具编译、真机预览、体验版上传、云函数真实部署、订阅消息实际下发、云数据库真实读写。原因：沙箱内无 AppID、云环境、真实模板与微信客户端。这些均列入第 10 节。

## 9. 上线前替换清单

| 项 | 位置 | 说明 |
| --- | --- | --- |
| 小程序 AppID | `project.config.json` → `appid` | 当前为占位 `wx0000000000000000`，替换为真实 AppID（不要提交真实 AppSecret） |
| 云开发环境 ID | `miniprogram/utils/config.js` → `CLOUD_ENV` | 当前为 `YOUR_CLOUD_ENV_ID`；同时写入 `config/app.env` |
| 管理员 openid | `config/app.adminWhitelist` | 至少 1 个；为空时管理端不可用 |
| 订阅消息模板 | `config/app.subscribeTemplates`、`miniprogram/utils/config.js`、`common/lib/subscribe.js` | 当前为空占位；申请模板后填 ID，并核对 `thing1/time2/thing3` 字段与真实模板一致 |
| 隐私保护指引 | `pages/common/privacy/index.wxml`、`miniprogram/utils/config.js` | 按单位实际情况补充联系方式与保留期限，并在公众平台配置隐私保护指引 |
| 云存储权限 | 云开发控制台 | 建议“仅创建者可读写”，客户端只拿临时链接 |
| 集合规则/索引 | 云开发控制台 | 按 `tools/db/collections.json` 与 `indexes.json` 创建，禁止放开客户端读写 |
| 定时触发器 | `cloudfunctions/scheduler/config.json` | 上传时勾选触发器；按实际收集量调整扫描频率 |
| 名称/文案 | 全局 | 若单位要求不同品牌名，同步修改 `app.json` 标题、登录页、隐私页 |

## 10. 待用户提供环境后验证（当前未验证）

- [ ] 微信开发者工具编译通过（本项目只做了 `node --check` 与静态结构检查）
- [ ] 真机/模拟器页面渲染与交互（含 iOS 日期解析、`chooseMessageFile`、`openDocument`）
- [ ] 云函数真实部署与 `@collector/common` 打包（`npm run prepare:functions` 后“所有文件”上传）
- [ ] 云数据库集合/索引/规则实际生效
- [ ] 附件两阶段直传真实链路（含 Range 请求读取文件头、同步 `imgSecCheck` 权限、异步检测消息推送回调）
- [ ] 订阅消息模板申请、用户授权与真实下发（无模板时应记录 `skipped_no_template`）
- [ ] 定时触发器实际执行（截止锁定、阈值提醒、日维护）
- [ ] ExcelJS 在云端生成 xlsx 并 `openDocument` / `shareFileMessage`
- [ ] `wx-server-sdk` 4.0.3 在真实云函数运行时兼容性（本地仅验证导出 API：`init/database/getWXContext/callFunction/uploadFile/deleteFile/getTempFileURL/openapi` 均存在）
- [ ] 图片异步检测结果消息推送回调（当前未接，依赖管理端人工复核与 24h 降级）
- [ ] 体验版上传与审核

## 11. 已知限制

1. **图标资源**：状态图标与 tabBar 图标使用 WXSS 绘制（不依赖外部图片），未提供设计稿要求的 PNG 位图；如需位图需设计提供 @2x/@3x。
2. **单包结构**：为兼容自定义 tabBar 与角色切换，管理端未拆分包；后续任务量增大可按架构建议拆分包。
3. **全员范围**：仅快照“已登录且未停用”的普通用户，未登录用户不会出现在名单中。
4. **数据规模**：单任务名单/导出行数 ≤2000；导出附件扫描上限 60000（2000×30），超出需要分批/归档。
5. **提醒频率**：定时器 10 分钟扫描一次，阈值提醒精度为 ±10 分钟；订阅消息受用户授权次数限制，站内消息始终兜底。
6. **全员发布消息**：逐用户写站内消息，2000 人任务耗时较长；worker 有 40 秒预算与日维护续跑。
7. **内容安全**：文本 `msgSecCheck` 异常时降级放行并记录。图片优先同步 `imgSecCheck`（≤1MB），命中风险直接拒绝上传；>1MB 或同步接口无权限时走 `mediaCheckAsync`，结果需配置消息推送回调才能自动回写（当前仓库未实现回调云函数），未回写的图片保持 `pending`、24h 后降级 `unknown`，期间对他人隐藏，但管理员详情/导出保留占位与“（待审核）”标注，由“更多 → 图片复核”人工预览/通过/下架。`imgSecCheck`/`mediaCheckAsync` 的真实权限与调用**待真实环境验证**。
8. **订阅消息字段**：`buildData` 使用 `thing1/time2/thing3` 通用字段，必须在申请模板后按真实字段调整。
9. **依赖漏洞**：`wx-server-sdk` 已从 `~2.6.3` 升至 `4.0.3`，消除 2 个 critical；仍余 7 high / 8 moderate，全部来自 SDK 内置 `@cloudbase/node-sdk`（axios、lodash.set）与 ExcelJS 的 `archiver/unzipper` 传递依赖，官方暂无兼容修复版本。缓解：导出只生成 xlsx、不解析外部压缩包；不把用户输入拼进 multipart/URL；云函数不暴露公网 HTTP；升级前在测试环境回归云数据库/云存储/订阅消息。
10. **云函数依赖版本**：各函数 `package.json` 已精确锁定 `wx-server-sdk 4.0.3`、`exceljs 4.4.0`，并提交 9 个函数级 `package-lock.json`；部署前在函数目录执行 `npm ci` 后再 `npm run prepare:functions`。
