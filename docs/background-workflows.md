# 后台工作流：触发源与运行中心

> 状态真相源：本文 + 代码（网关 `apps/gateway/src/lib/scheduler.ts`、`routes/schedules.ts`、
> `routes/webhooks.ts`、`repositories/flow-triggers.repo.ts`、`routes/runs.ts`；控制台
> `apps/console/src/components/runs-view.tsx`、`components/canvas/schedule-dialog.tsx`、
> `components/canvas/webhook-dialog.tsx`、`components/canvas/canvas-trigger-buttons.tsx`；
> 客户端逻辑 `lib/runs.ts` / `lib/flow-triggers.ts` / `lib/use-run-activity.ts`）。
> 迁移 `1720000112000-flow-schedules-and-webhooks.ts`。

## 解决什么问题

在这次改造之前，一个流程只有人盯着的时候才会跑：在画布点「运行」、在列表页的运行
对话框里点「开始」，或者失败后手动续跑。执行内核其实早就为无人值守准备好了（异步
运行、可取消、断点续跑、挂起应答、产出清单），缺的是**「没有人盯着的时候谁来起跑」**
和**「我怎么知道现在有什么在跑、昨晚跑的结果如何」**。

后台工作流补上这两块：

1. **两个触发源**——定时（cron）与入站 Webhook；
2. **一个运行中心**——跨流程的全局运行页 `/runs`，加上侧栏的运行中角标。

## 一句话模型

```
                   ┌────────────────────────────┐
 cron 到期 ───────▶│                            │──▶ POST /workflows/:id/run?async=1
                   │  lib/scheduler.ts (tick)   │        （与手动运行同一个入口）
 Webhook POST ────▶│  routes/webhooks.ts        │
                   └────────────────────────────┘                  │
                                                                     ▼
                             runs.source = 'schedule' | 'webhook'   引擎执行
                                                                     │
       WS 通配订阅 run-updated ◀──────────────────────────────────────┘
                 │
                 ▼
       /runs 运行页（实时刷新）· 侧栏角标 /runs/stats
```

关键取舍：**触发源不自己起跑，而是经进程内 `app.request()` 打到与手动运行完全相同的
入口**。于是权限预检、运行前拓扑预检、run 并发闸、审计、run 行落库全部复用——运行门
拒绝（422 / 429）时触发源只是如实记录结果，没有任何一条绕过门的捷径。

## 定时触发（`flow_schedules`）

### 用户视角
画布工具栏「定时」：给流程加一条或多条调度（cron + 可选时区 + 运行输入 + 项目目录），
实时预览未来 5 次触发时刻；每条显示下次触发、上次结果（started / skipped / failed 与
原因），可停用、编辑、删除。

### 语义
- **游标驱动，不用进程内定时器排程**。每条调度有一个 `next_run_at`（绝对时刻，由
  `croner` 按 `cron` + `timezone` 推算）。调度器每 `DAGENTS_SCHEDULER_TICK_MS`（默认 30s）
  扫一次到期行：读到 → 推算下一次 → **原子认领**（`UPDATE … WHERE next_run_at = $expected`）
  → 起跑 → 记结果。
- **重启**：游标在库里，重启后的第一次 tick 接着读。停机期间错过的触发**不补跑**——
  迟到超过宽限（默认 65s = 2 个 tick + 5s）的到期游标只推进、记 `skipped`。补跑会在
  启动瞬间堆出一串过时运行。
- **并发**：认领的 `WHERE` 条件让同一条到期只被一个 ticker 拿到（另一个网关实例，或
  用户刚改了 cron）。本机模式是单网关假设；多实例下不会重复起跑，但仍建议只让一个
  实例开调度器。
- **停用**：`enabled=false` 时游标置 null，tick 读不到。
- **改 cron / 输入 / 目录**：游标一律按新定义重算。
- **起跑被拒**：并发满（429）、结构非法（422）、流程已删（404）——记 `failed` +
  `last_error`，不重试不排队；下一个 cron 时刻自然再来。
- **迟到的边界**：tick 间隔内的正常抖动（≤30s）照常起跑；cron 频率高于 tick 间隔
  （如 `* * * * *` 每分钟）时最多晚一个 tick。

### API（`/api/v1`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/workflows/:id/schedules` | 该流程的调度清单（含停用） |
| POST | `/workflows/:id/schedules` | 新建 → 201；body `{ cron, name?, timezone?, input?, directoryId?, enabled? }` |
| POST | `/schedules/preview` | `{ cron, timezone? }` → `{ valid, next: ISO[], error }` |
| PATCH | `/schedules/:id` | 任一 `{ cron, name, timezone, input, directoryId, enabled }` |
| DELETE | `/schedules/:id` | |

调度对象：`{ id, flowId, name, cron, timezone, input, directoryId, enabled, nextRunAt,
lastRunAt, lastRunId, lastStatus, lastError, createdAt, updatedAt }`。

约束：cron 走 `croner` 推算校验（非法 400，带原因）；`timezone` 为 IANA 名称，空串 =
网关本地时区（非法 400，而不是静默回落本地）；运行输入任意 JSON，≤16000 字符；每流程
≤20 条。「该表达式不会触发」也是 400。`nextRunAt` 只由服务端计算，客户端不可写。

## Webhook 触发（`flow_webhooks`）

### 用户视角
画布工具栏「Webhook」：开启后得到一个 URL（token 只在创建/轮换那一刻显示一次，请立即
复制），外部系统 `POST` 这个 URL 就能起跑。可选绑定项目目录（钩子触发的运行在该目录
执行）。可停用、轮换 token（旧的立即失效）、删除。

### 语义
- **token 即凭证**：32 字节随机（base64url，43 字符）。库内只存 sha-256；入站查询走
  `token_hash` 唯一索引。`/api/v1/hooks/*` 因此是公开路径——配置了 `GATEWAY_API_KEY`
  时也不要求网关 key（见 `app.ts` 鉴权中间件）。
- **信息不泄露**：未知 token → 404；已停用 → 409（知道 token 才能看出它存在）。
- **输入映射**（可预测的契约）：请求体是 JSON 对象且带字符串 `input` → 用它作为运行
  输入；否则请求体原文（字符串）整体作为运行输入。`{{$start.input}}` 这类模板变量拿
  到的永远是字符串。
- **调用方不能指定运行目录**——只取钩子里配置的目录。
- **请求体上限 64KB**（413）。
- **起跑**：`202 { runId }`；运行门的裁决原样透传（404 / 422 / 429）。没有重试、没有
  排队——并发满时调用方拿到 429，由调用方决定是否重试。

### API（`/api/v1`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/workflows/:id/webhook` | `{ webhook }`，未配置为 null |
| PUT | `/workflows/:id/webhook` | `{ enabled, directoryId?, rotate? }` → `{ webhook }`；`token`/`path` 仅在新建或 rotate 时返回 |
| DELETE | `/workflows/:id/webhook` | |
| POST | `/hooks/:token` | 外部入口 → 202 `{ runId }` |

钩子对象：`{ flowId, enabled, directoryId, lastTriggeredAt, createdAt, updatedAt,
token?, path? }`。`path` 是相对网关的路径，控制台不知道网关对外的地址（本机默认
`http://127.0.0.1:8080`）。

```bash
curl -X POST http://127.0.0.1:8080/api/v1/hooks/<token> \
  -H 'content-type: application/json' \
  -d '{"input":"把这份周报整理成三条要点：…"}'
# → {"success":true,"data":{"runId":"…"}}
```

## 运行中心（`/runs`）

### 数据面
`GET /api/v1/runs?limit&offset&status&source&flowId` → `{ success, data: RunItem[],
offset, hasMore }`（`data` 是数组——流程卡片的历史面板 `FlowRunsPanel` 零改动继续用；
分页信标是信封的兄弟字段）。

- `status`：逗号分隔的九态词表（pending / running / awaiting_input / completed /
  partial_success / budget_exceeded / failed / stopped / cancelled），词表外的值静默丢弃。
  此前路由把白名单写死成四值，其余四个状态被静默过滤成「不过滤」（2026-11 修）。
- `source`：`canvas`（手动）/ `chat`（历史）/ `trial` / `resume` / `answer` / `schedule` /
  `webhook`；缺省排除试运行，`source=all` 不过滤。
- **运行页的「全部来源」= 不带 `source` 参数**，即网关的缺省口径（排除试运行——试运行产物本就与
  正式历史隔离）。要看试运行得点「试运行」筛选项（`source=trial`）；`source=all` 的管理视图口径
  运行页不暴露。
- 行里带 `stopReason`（user / interrupted / superseded / model / provider），运行页据此
  区分「用户取消」与「网关重启中断」。

`GET /api/v1/runs/stats` → `{ active, awaiting }`（运行中+排队、待输入；口径同正式历史，
排除试运行）。侧栏角标用它。

### 实时
控制台的 `lib/use-run-activity.ts` 是页面级单例 store：第一个订阅者启动一个 10s 的 `/runs/stats`
轮询（标签页隐藏时跳过）和一个通配 WS 订阅，最后一个订阅者停止——侧栏角标与运行页共用同一份
轮询与订阅。任何 `run-updated` 帧 300ms 去抖后 bump tick 并重拉水位；运行页在 tick 时重拉已加载
范围，WS 断开期间才退化为 10s 轮询列表。

WS 新增**通配订阅**：`{ type: 'subscribe', runId: '*' }`（或连接时 `?run=*`）收到任意
run 的 `run-updated` 帧。帧不再只在终态发：起跑（`running`）与挂起（`awaiting_input`）
也发（`notifyRunUpdated` / `notifyRunStarted`，不进完成 claim）。终态仍只走
`notifyRunFinished`（同 run 至多一次完成信号）——画布旁观的「至多一次通知」语义不变。
网关优雅停机前先发一帧 `gateway-shutdown`，客户端据此立即重连。

### 行内动作
打开（画布旁观 `?run=`）/ 去应答（挂起时）/ 续跑（checkpoint 可续时）/ 重跑（暖缓存
`warmFromRunId`）/ 取消。全部复用既有端点，运行页不引入新的运行控制面。

## 内部信任：触发源怎么把 source 标到 run 上

`runs.source` 是运行页按来源筛选的依据，但它不该是外部调用方能随意写的标签。做法
（`lib/run-triggers.ts`）：网关进程启动时随机生成一个口令，只存在于本进程内存；调度器
与 Webhook 路由自己拼请求时带上 `x-dagents-internal-trigger: <口令>` +
`x-dagents-run-source: schedule|webhook`，运行入口只在对上口令时采信来源。外部请求带
同样的头也一律按手动运行（canvas）处理。配置了 `GATEWAY_API_KEY` 时进程内请求同样过
鉴权中间件——调用方自带 bearer。

> 实现注记：run 行的终态落库是 upsert，`source = COALESCE(EXCLUDED.source, runs.source)`
> ——**新值优先**。所以触发入口在初始行与终态行两处都带上来源，否则终态会把
> `schedule` 覆盖回 `canvas`（`flow-triggers.test.ts` 钉住）。

## 指标

- `dagents_scheduler_fires_total{outcome=started|skipped|failed}`
- `dagents_webhook_requests_total{status}`

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `DAGENTS_SCHEDULER_DISABLED` | 未设 | 置 `1` 关闭调度器（只想手动跑、或改由外部调度器经 Webhook 触发） |
| `DAGENTS_SCHEDULER_TICK_MS` | `30000` | 调度器扫描间隔（下限 1000） |

## 已知取舍

- **调度器是单网关进程内的 ticker**。多实例下靠原子认领不会重复起跑，但没有 leader
  选举——每个实例都会扫表。本机模式不考虑多实例。
- **错过不补跑、失败不重试**。对「每天早上生成一份报告」这类任务这是更安全的行为；
  需要重试的调用方应该用 Webhook 自己控制。
- **cron 只到分钟精度**；秒级与年份字段不支持（`croner` 的五字段模式）。
- **Webhook 不做签名校验**（HMAC、时间戳防重放）。token 是高熵随机值且只走 sha-256，
  对本机模式够用；对外暴露且载荷敏感时应在反向代理层加签。
- **调度/webhook 行随流程删除级联**（外键 `ON DELETE CASCADE`）；历史 run 行不受影响
  （`runs.source` 保留，`flowName` 在流程删除后为 null）。

## 测试

- 单测（`apps/gateway/src/__tests__/`）：`scheduler.test.ts`（依赖全注入的 tick 语义 9 例）、
  `cron-schedule.test.ts`（推算/校验 7 例）、`flow-triggers.test.ts`（真库：调度 CRUD、
  原子认领、Webhook 入口到真实起跑、伪造来源头被拒、调度器对真库的三种结果，22 例）、
  `runs-page.test.ts`（运行页数据面 8 例）、`run-notify-ws.test.ts`（通配订阅与停机帧）。
- e2e（`apps/console/tests/e2e/`）：`18-runs-page` / `29-schedule` / `30-webhook`。
