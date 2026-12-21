# 部署与上线手册

本手册按“从零到能跑”的顺序编写。所有命令在 `work-collector-miniapp/` 根目录执行。

## 0. 前置条件

- 已注册微信小程序，拿到 AppID（个人/企业均可，需支持云开发）
- 安装微信开发者工具（稳定版）与 Node.js ≥ 18
- 已开通云开发环境（建议测试环境 + 生产环境各一个）

## 1. 配置小程序与云环境

1. 用微信开发者工具导入 `work-collector-miniapp/`。
2. 将 `project.config.json` 的 `appid` 从 `wx0000000000000000` 改为真实 AppID。
3. 打开“云开发”控制台，创建环境（例如 `collector-prod`），复制环境 ID。
4. 修改 `miniprogram/utils/config.js`：

```js
module.exports = {
  CLOUD_ENV: 'collector-prod-xxxx', // 替换
  SUBSCRIBE_TEMPLATE_IDS: { deadline: '', revision: '' }, // 第 6 节再填
  ...
}
```

> 真实 AppID/AppSecret 不要提交到 Git。`project.private.config.json` 已加入 `.gitignore`。

## 2. 创建集合与安全规则

在“云开发控制台 → 数据库”创建以下 10 个集合（名称必须一致）：

`users`、`tasks`、`submissions`、`submission_files`、`reminders`、`reminder_logs`、`messages`、`exports`、`audit_logs`、`config`

每个集合的权限选择“自定义安全规则”，内容均为：

```json
{
  "read": false,
  "write": false
}
```

检查命令（本地）：

```bash
npm run check:rules
```

预期输出：`✓ 集合 10 个，全部 read=false / write=false`。

## 3. 创建索引

按 `tools/db/indexes.json` 在控制台“索引管理”逐个创建。核心索引：

| 集合 | 索引字段 | 用途 |
| --- | --- | --- |
| `users` | `role asc, status asc`；`createdAtMs asc` | 全员名单快照、搜索翻页 |
| `tasks` | `status asc, deadlineMs asc`；`status asc, createdAtMs desc`；`status asc, closedNotified asc, closedNotifyTouchedAtMs asc` | 截止扫描、任务列表、截止通知轮转 |
| `submissions` | `taskId asc, status asc`；`taskId asc, updatedAtMs desc`；`userId asc, updatedAtMs desc`；`taskId asc, status asc, revisionDeadlineMs asc`；`status asc, revisionDeadlineMs asc`；`searchKey asc` | 统计、名单、我的任务、超期修改、全局修改期过期扫描、搜索 |
| `submission_files` | `submissionId asc, status asc`；`taskId asc, status asc`；`status asc, ticketExpireAtMs asc`；`uploadedAtMs asc` | 附件列表、导出、票据清理 |
| `reminder_logs` | `taskId asc, userId asc, createdAtMs desc`；`taskId asc, type asc, createdAtMs desc` | 限频、日志汇总 |
| `messages` | `userId asc, createdAtMs desc`；`userId asc, readAtMs asc`；`userId asc, bizKey asc`；`taskId asc, type asc, bizKey asc` | 消息列表、未读、幂等、截止通知对账 |
| `exports` | `taskId asc, createdAtMs desc`；`status asc, expireAtMs asc` | 导出历史、过期清理 |
| `audit_logs` | `targetType asc, targetId asc`；`createdAtMs desc` | 审计查询 |

> 截止通知使用 `status='closed' AND closedNotified=false` 等值查询，并按 `closedNotifyTouchedAtMs` 升序做 DB 级轮转（`limit(10)`），因此 `idx_status_closed_notify` 可完整命中；不再使用 `neq(true) + orderBy(closedAtMs)` 组合。`idx_task_type_biz` 用于按 `closeEpoch` 的 bizKey 对账消息条数。
>
> 修改期过期扫描（`closeTasks` 每 5 分钟 / `worker.expireRevisions`）是**跨任务**查询 `status='need_revision' AND revisionDeadlineMs<=now`，不带 `taskId`，必须建 `idx_status_revision_deadline(status asc, revisionDeadlineMs asc)`，否则云端会全集合扫描。`tools/db/indexes.json` 的 `required` 列出这类关键查询，`npm run check:rules` 会校验其是否有索引前缀覆盖，缺索引直接失败。

### 3.1 历史数据迁移（仅已有数据的老环境）

新集合无需迁移；若从旧版本升级，先执行一次性修正：

- `tasks`：`status='closed'` 但缺少 `closedNotified` 的文档由 `dailyMaintenance` 分页补 `closedNotified: true`（历史任务视为已通知，避免升级当天批量补发 `task_closed`；每轮最多 2000 条）。如需对某历史任务补发，把该任务 `closedNotified` 置 `false` 即可。
- `tasks`：需要重新发送截止通知的任务，将 `closeEpoch` 置 0 后由 `closeTasks` 递增即可。
- `users`：按隐私合规策略补 `privacyAgreedAtMs`。`dailyMaintenance` 会自动把缺失字段置 0，用户下次登录必须重新同意；也可在控制台批量补。
- `submissions`：历史上 `status='need_revision'` 且 `revisionDeadlineMs` 已过期的行，由 `closeTasks`（每 5 分钟）与 `dailyMaintenance`（每日）的 `expireRevisionRows` 分页落库为 `revision_expired`（每轮最多 1000 行，更新条件重复校验 `revisionDeadlineMs<=now`，不会与延期并发冲突）。需要立即补扫时调用 `worker` 云函数 `{ "job": "expireRevisions" }`。
- 建议为 `messages` 的 `userId + bizKey` 组合确认无历史重复（新版本使用确定性 `_id` 防重）。

## 4. 初始化 config/app

方式 A（脚本，推荐）：

```bash
npm i -D @cloudbase/node-sdk
CLOUDBASE_ENV=<环境ID> CLOUDBASE_SECRET_ID=<密钥> CLOUDBASE_SECRET_KEY=<密钥> \
node tools/db/seed-config.mjs \
  --admin=<管理员openid> \
  --template-deadline=<截止提醒模板ID> \
  --template-revision=<退回提醒模板ID>
```

方式 B（控制台手填）：在 `config` 集合新建文档，`_id = app`，内容：

```json
{
  "env": "collector-prod-xxxx",
  "adminWhitelist": ["oXXXXXXXXXXXXXXXX"],
  "contentCheckEnabled": true,
  "subscribeTemplates": {
    "deadline": { "templateId": "", "page": "pages/user/task-detail/index" },
    "revision": { "templateId": "", "page": "pages/user/task-detail/index" }
  },
  "limits": { "maxParticipants": 2000, "maxExportRows": 2000, "maxFilesPerTask": 30 }
}
```

如何获取管理员 openid：让管理员首次登录小程序后，在云开发控制台 `users` 集合查看 `_id`，填入 `adminWhitelist`，其下次请求即按管理员处理。

## 5. 部署云函数

每个函数都依赖 `@collector/common`（`file:../common`）与 `wx-server-sdk ^4.0.3`（`exportSvc` 另加 `exceljs ^4.4.0`）：

```bash
for dir in auth taskUser taskAdmin fileSvc submitSvc msgSvc exportSvc scheduler worker; do
  (cd cloudfunctions/$dir && npm ci --omit=dev)
done
npm run prepare:functions
```

`prepare:functions` 会把 `cloudfunctions/common` 复制到每个函数的 `node_modules/@collector/common`（微信开发者工具无法打包函数目录之外的 `file:` 依赖）。

然后在开发者工具中，对 9 个函数逐个右键 → **上传并部署：所有文件**。

> 不要使用“上传并部署：云端安装依赖”，否则 `@collector/common` 会缺失导致 `Cannot find module '@collector/common'`。
> `exportSvc` 依赖 `exceljs`，首次部署包体较大，属正常现象。

### 定时触发器

`cloudfunctions/scheduler/config.json` 已声明：

| 名称 | cron | 说明 |
| --- | --- | --- |
| `closeTasks` | `0 */5 * * * * *` | 每 5 分钟：截止置位、状态迁移、`task_closed` 站内消息；并补扫修改期过期 |
| `scanReminders` | `0 */10 * * * * *` | 每 10 分钟：阈值提醒（订阅 + 站内，幂等） |
| `dailyMaintenance` | `0 10 3 * * * *` | 每日 03:10：票据/导出清理、修改期过期兜底扫描、统计对账、名单续跑 |

上传 `scheduler` 时勾选“上传触发器”，并在控制台确认触发器列表存在。触发器时间为 UTC+8。

## 6. 订阅消息模板

1. 在微信公众平台 → 订阅消息 → 选用“任务提醒/审核结果”类模板，字段建议：
   - 任务名称：`thing1`
   - 截止时间：`time2`
   - 温馨提示：`thing3`
2. 将模板 ID 填入 `config/app.subscribeTemplates.deadline/revision` 与 `miniprogram/utils/config.js`。
3. 如果真实模板字段名不同，修改 `cloudfunctions/common/lib/subscribe.js` 的 `buildData`。
4. 客户端在任务详情/我的页调用 `wx.requestSubscribeMessage` 获取授权，并通过 `msgSvc.reportSubQuota` 记录配额。
5. 模板 ID 为空时：提醒仍写站内消息，`reminder_logs` 记录 `skipped_no_template`，不会报错。

## 7. 云存储

- 默认权限：仅创建者可读写；管理员下载通过云函数换取临时链接。
- 目录规范：
  - `attachments/{env}/{taskId}/{openid}/{ruleKey}/{timestamp}-{rand}.{ext}`
  - `exports/{env}/{taskId}/{exportId}.{xlsx|csv}`
- 建议开启存储容量告警；导出文件 7 天后由 `dailyMaintenance` 清理。

### 图片内容安全（P1-6）

- 同步检测：`confirmUpload` 对 ≤1MB 图片调用 `cloud.openapi.security.imgSecCheck`。需要小程序已认证并开通“内容安全”接口权限；命中 87014 时拒绝本次上传并删除云文件。**该权限与真实调用待真实环境验证。**
- 异步检测：>1MB 或同步接口不可用时调用 `mediaCheckAsync`，文件状态为 `media_check=pending`。
  - 若要自动回写结果，需要在微信公众平台配置“消息推送/服务器配置”，把事件推送到一个 HTTP 接入服务，再由该服务调用云函数写入 `submission_files.mediaCheck`。**本仓库未实现该回调云函数，配置与回调链路待真实环境验证。**
  - 未回写的文件 24 小时后由 `dailyMaintenance` 降级为 `unknown`。
- 可见性：`pending/unknown` 图片不会出现在管理员提交详情、`fileSvc.listFiles`（他人视角）与导出中，只允许上传者本人和 `getFileUrl(purpose='media_review')` 复核通道查看。
- 人工复核：管理端进度页 → 更多 → 图片复核，可“查看/通过/下架”；下架等同删除，会重算提交状态并升版本、写审计。

## 8. 上线冒烟清单（必须在真实环境执行）

按顺序执行并记录结果：

1. **登录/资料**：新用户首次进入 → 勾选隐私 → 登录 → 完善姓名/部门/学号 → 保存后进入任务页。
2. **角色**：`config/app.adminWhitelist` 中的账号登录后 tabBar 首项为“管理”，普通账号为“任务”。
3. **建任务**：创建草稿（2 个附件分组：图片必填、PDF 选填，命名模板含学号）→ 保存 → 重新进入草稿继续编辑。
4. **发布**：发布后检查 `submissions` 生成名单、`messages` 出现“新任务”、任务状态为“进行中”。
5. **上传**：用户端上传合规图片 → 列表出现文件；上传超限/伪造扩展名/命名不符应被拒绝；第 N+1 个应提示分组上限。
6. **提交**：缺必填提交应提示“某某还需 N 个文件”；补齐后提交成功，状态“已提交”，版本 +1。
7. **重复提交**：连续点击提交，只应成功一次（第二次 `E_CONFLICT` 或版本递增一次）。
8. **退回**：管理员退回并填写原因/修改截止 → 用户收到消息，状态“待修改”，可按原因重交。
9. **催办**：未交/待修改各催办一次 → 消息中心收到；10 分钟内再次催办应显示“已跳过”。
10. **统计**：五张卡数值满足“应交 = 已交 + 待修改 + 未交 + 已截止未交”；进度页停留观察 5 秒刷新；切后台再回来定时器不重复。
11. **导出**：导出 xlsx → 轮询完成 → 打开/转发；检查未交者也占一行、文件清单与分组数量正确。
12. **截止**：把截止时间改到 10 分钟后，等待 `closeTasks` → 用户端变“已截止（未交）/已提交（已截止）”，并收到“任务已截止”站内消息。
13. **延期**：管理员延期 → 已截止未交回到待提交，提醒重新开窗（`reminderEpoch + 1`）。
14. **提醒**：把截止时间设到 1 小时内，等待 `scanReminders` → 站内消息与日志出现；已满足必填用户不发送。
15. **安全**：普通用户直接调用 `taskAdmin` / `exportSvc` 应返回 `E_FORBIDDEN`；管理员调用上传接口应被拒绝。
16. **截止后退回**：任务截止后管理员退回并设置 24h 修改截止 → 用户端仍可上传/删除/重提；超过修改截止后全部拒绝。
17. **复合游标**：截止后打开“未交”名单，连续滚动应看到全部人员（同毫秒批量置位不会第二页为空）；导出人数与统计一致。
18. **名单修复**：发布大名单时中断（或手动把 `rosterState` 改为 `building`）→ 管理端“更多 → 修复名单”，完成后 `rosterState=ready` 且人数正确。
19. **审计/图片复核**：管理端“更多 → 操作日志”可见发布/导出/退回记录；“图片复核”可通过/下架待复核图片，下架后提交状态重算。
20. **角色撤销**：把某管理员移出 `adminWhitelist`，无需重新登录，其管理接口应立即返回 `E_FORBIDDEN`，页面跳回任务首页。
21. **广播分页**：构造 250 人任务并截止，确认 250 人都收到 `task_closed` 站内消息（同毫秒批量置位不丢人）。
22. **图片内容安全**：上传 >1MB 图片 → 状态 pending 且详情显示“待审核”占位、导出文件行标注“（待审核）”且文件数与统计一致；复核页可预览并通过/下架；≤1MB 违规图片应在上传时被拒绝（需真实接口权限）。
23. **截止通知续跑**：构造 2000 人任务并截止，观察 `tasks.closedNotified` 在 1–3 个 5 分钟周期内变为 true，`closedNotifyCount` 等于名单人数，抽查无重复 `task_closed` 消息；人为把预算调小可复现多轮续跑。
24. **状态回写**：已截止任务下架/删除一个必填附件，确认 `submissions.status` 变为 `overdue`，统计“已提交”减 1、“已截止未交”加 1，详情与导出状态一致。
25. **截止通知边界**：把 `CLOSE_NOTIFY_BUDGET_MS` 临时调到 1000ms，确认预算耗尽的任务 `closedNotified=false` 且下一轮继续，最终 `closedNotifyCount` 等于名单人数。
26. **重新关闭**：任务截止 → 延期重开 → 再次截止，确认用户收到新的 `task_closed`（`closeEpoch` 递增），且 `closedNotifyCount` 按当前 epoch 的消息对账。
27. **隐私强制**：未同意状态下直接调用 `auth.saveProfile`、`taskUser.myTasks`、`fileSvc.listFiles` 都应返回 `E_PRIVACY_REQUIRED`；本地已有 `privacyAgreed=false` 会话时冷启动必须停在登录/隐私页。
28. **导出压测**：2000 人 × 30 文件任务调用导出，记录云函数耗时与内存；本地 ExcelJS 基准约 0.35s（`node tools/bench-export.mjs`），云端主要耗时在 600 次分页查询，若接近 60s 需改异步 worker。
29. **确认时复检**：任务截止前 1 分钟开上传票据，等截止后再确认上传 → 应返回 `E_DEADLINE_PASSED`，云存储对象被删除、票据置 `rejected`、`submission_files` 不出现 `active`；把任务作废后同流程同样被拒。
30. **修改期过期落库**：任务截止后把某人退回并给出较短修改截止，等窗口过去 → 下一轮 `closeTasks`（或调用 `worker {"job":"expireRevisions"}`）后该行 `status=revision_expired`，统计里从“待修改”移到“已截止未交”；此时延期任务 → 该行回到 `need_revision` 且 `revisionDeadlineMs` 变为“新截止 + 24h”，五张卡仍闭合。

## 9. 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `Cannot find module '@collector/common'` | 用了“云端安装依赖” | 本地 `npm ci` 后 `npm run prepare:functions`，再“所有文件”上传 |
| 页面空白、请求全部失败 | `CLOUD_ENV` 未替换/环境不存在 | 检查 `miniprogram/utils/config.js` 与控制台环境 ID |
| 管理端看不到“管理”tab | openid 不在白名单 | 更新 `config/app.adminWhitelist` 后重新登录 |
| 上传提示“文件不合法” | 文件头与扩展名不符 | 用真实文件测试；检查 `checkMagic` 支持的类型 |
| 提醒没有订阅消息 | 模板 ID 为空或用户未授权 | 填模板 ID；日志查看 `skipped_no_template` / `43101` |
| 导出一直“生成中” | 云函数超时导致进程被杀 | 10 分钟后自动置失败，可直接重试；大批量改 csv 或分批导出 |
| 统计数字对不上 | 名单生成中或定时器未跑 | 检查 `rosterState`；用“更多 → 修复名单”或手动执行 `dailyMaintenance` |
| 截止后退回无法上传 | 修改截止已过 | 重新退回并延长修改截止；查看 `revisionDeadlineMs` |

## 10. 回滚与数据保留

- 云函数支持版本回滚：控制台上传记录中回退到上一版本。
- 任务作废是软删除（`status=archived`），数据仍可用于审计；不要直接删集合文档。
- 删除用户数据需同时清理 `users`、`submissions`、`submission_files` 与云存储文件，建议先导出审计记录。
