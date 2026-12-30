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
运行、可取消、断点续跑、挂起应答（2026-12-28 起现场页可直接应答，见下）、产出清单），缺的是**「没有人盯着的时候谁来起跑」**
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
画布工具栏「定时」：给流程加一条或多条调度（cron + 可选时区 + 运行输入 + 项目目录 +
交付策略），实时预览未来 5 次触发时刻；每条显示下次触发、上次结果（已起跑 / 补跑 /
已跳过 / 预算已超未起跑 / 起跑失败，带原因），可停用、编辑、删除。

**写错了看到的是人话（2026-12-29，挑刺客户第 3 轮）**：此前表达式 / 时区不合法时对话框直出
croner 的英文异常（还是三层 `Original error` 嵌套的）。现在网关先验时区、再验表达式，按 croner
的真实报错归到八种 `reason`，回包带 `code + reason + params`，控制台 `cronIssueText` 据此出中英文案：
「时区名不认识：「Mars/Olympus」——要填 IANA 名称（如 Asia/Shanghai），留空 = 网关本地时区」
「分钟字段超出范围（允许 0–59）」「第 6 段「foo」有认不了的字符」「表达式要正好 5 段……现在是 2 段」
「有一段是空的——多半是结尾多了逗号或空格」……；库的英文原文只进悬停。旧网关（回包没有 code）
原样显示 `error`。

**「上次没起来」不用进对话框找**：调度上次被花费上限拦下（`skipped_budget`）或起跑失败
（`failed`）时，首页卡片多一枚琥珀标签「上次没起来 · 花费已达上限 / 上次起跑失败」（悬停说明
处置），点它深链到画布并直接打开这个对话框（`/workflows/:id/canvas?dialog=schedule`）；全局运行页
水位区多一条「N 条定时上次没起来」（`/runs/stats` 的 `scheduleIssues`）。正常起跑 / 跳过的调度
不亮。

**cron 可以不手写（2026-12-26 产品走查）**：对话框的「重复方式」提供每天（时间）/ 每周
（星期多选 + 时间）/ 每隔 N（分钟 / 小时）/ 自定义四种。它是 cron 表达式的**派生视图**，
不是第二份状态（`apps/console/src/lib/schedule-presets.ts` 的纯函数互转）：点切换钮或改控件
→ 写回表达式；手改表达式 → 亮着的方式与下面的控件一起跟着变；认不出的形状一律「自定义」，
不改写。提交 / 预览 / 校验仍走原来那一条路。新建调度的项目目录缺省 = 画布记忆值，否则
清单第一个（与手动运行对话框同规则），不再缺省落到「无目录」。

**交付策略**（案例盈利轮 R4，两条开关，缺省 = 保守）：

| 开关 | 字段 | 缺省 | 打开后 |
|---|---|---|---|
| 错过的触发补跑一次 | `catchUp` | `skip`——停机期间错过的不补跑 | `run_once`：恢复后立即补跑**一次**（距原定时刻 7 天内） |
| 上一轮没跑完就跳过本次 | `overlap` | `skip`——上一轮运行仍在进行（含等待输入）则本次只推进游标 | `allow`：照常并行起跑（旧行为） |

为什么这两条是缺省之外的可选项：本机产品的运行环境里**电脑会休眠**。合盖过一夜，早上
那次触发迟到超过宽限窗就被记成「停机期间错过」——对按周期交付意味着那一期静默漏发，
下一次要等整整一个周期；而慢流程配高频 cron 会堆出并行的重复交付与双倍成本。

### 语义
- **游标驱动，不用进程内定时器排程**。每条调度有一个 `next_run_at`（绝对时刻，由
  `croner` 按 `cron` + `timezone` 推算）。调度器每 `DAGENTS_SCHEDULER_TICK_MS`（默认 30s）
  扫一次到期行：读到 → 推算下一次 → **原子认领**（`UPDATE … WHERE next_run_at = $expected`）
  → 起跑 → 记结果。
- **重启**：游标在库里，重启后的第一次 tick 接着读。迟到超过宽限（默认 65s = 2 个
  tick + 5s）的到期游标 = 停机期间错过，处置看调度的 `catch_up`：
  - `skip`（缺省）：只推进游标、记 `skipped`（旧行为）；
  - `run_once`：补跑一次，记 `catch_up`（`last_error` 带原定时刻与迟到分钟数）。补跑
    **至多一次**——游标在认领时已推到「从现在算的下一次」，中间错过的若干时刻合并成
    这一次，不会在恢复瞬间堆出一串过时运行；迟到超过 7 天（`CATCH_UP_MAX_LATE_MS`）
    的按错过处理（那么久远的「补跑」对按周期交付已无意义）。
- **重叠保护**（`overlap=skip`，缺省）：认领后先看 `last_run_id` 指向的 run 是否仍在
  进行（`pending` / `running` / `awaiting_input`）——在则本次只推进游标、记
  `skipped_overlap`，`last_run_id` 保持指向上一轮（「查看运行」仍可回看）。准点触发与
  补跑一视同仁。上一轮结束后（完成 / 失败 / 等待输入超时收敛）下一次到点自然放行。
- **并发**：认领的 `WHERE` 条件让同一条到期只被一个 ticker 拿到（另一个网关实例，或
  用户刚改了 cron）。本机模式是单网关假设；多实例下不会重复起跑，但仍建议只让一个
  实例开调度器。
- **停用**：`enabled=false` 时游标置 null，tick 读不到。
- **改 cron / 输入 / 目录**：游标一律按新定义重算。
- **起跑被拒**：并发满（429）、结构非法（422）、流程已删（404）——记 `failed` +
  `last_error`，不重试不排队；下一个 cron 时刻自然再来。`failed` / `skipped_budget` 的调度
  计入「上次没起来」（首页卡片标签 + 运行页水位，见上）。
- **迟到的边界**：tick 间隔内的正常抖动（≤30s）照常起跑；cron 频率高于 tick 间隔
  （如 `* * * * *` 每分钟）时最多晚一个 tick。

### API（`/api/v1`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/workflows/:id/schedules` | 该流程的调度清单（含停用） |
| POST | `/workflows/:id/schedules` | 新建 → 201；body `{ cron, name?, timezone?, input?, directoryId?, enabled?, catchUp?, overlap? }` |
| POST | `/schedules/preview` | `{ cron, timezone? }` → `{ valid, next: ISO[], error, code?, reason?, params?, detail? }`（不合法是 200 + `valid:false`，不是错误） |
| PATCH | `/schedules/:id` | 任一 `{ cron, name, timezone, input, directoryId, enabled, catchUp, overlap }` |
| DELETE | `/schedules/:id` | |

调度对象：`{ id, flowId, name, cron, timezone, input, directoryId, enabled, catchUp, overlap,
nextRunAt, lastRunAt, lastRunId, lastStatus, lastError, createdAt, updatedAt }`。
`catchUp` ∈ `skip | run_once`，`overlap` ∈ `skip | allow`（迁移 `1720000113000`，存量行
取缺省）。`lastStatus` 六值：`started`（准点起跑）/ `catch_up`（补跑）/ `skipped`
（停机期间错过、不补跑）/ `skipped_overlap`（上一轮仍在进行、跳过）/ `skipped_budget`
（花费上限已到、跳过）/ `failed`（起跑被拒或异常）；没起跑的触发保留上一次真正起跑的 `lastRunId`。

约束：cron 走 `croner` 推算校验（非法 400）；`timezone` 为 IANA 名称，空串 =
网关本地时区（非法 400，而不是静默回落本地）；运行输入任意 JSON，≤16000 字符；每流程
≤20 条。「该表达式不会触发」也是 400。`nextRunAt` 只由服务端计算，客户端不可写。

校验失败的信封（预览回包与新建 / 更新的 400 同形）：`code` ∈ `invalid_timezone` /
`invalid_cron` / `never_triggers`；`invalid_cron` 再分 `reason`（`parts_count` / `field_range` /
`illegal_chars` / `empty_entry` / `range_order` / `bad_step` / `unsupported_syntax` /
`unparseable`）+ `params`（如 `{ field: 'minute' }`、`{ index: 6, text: 'foo' }`、
`{ count: 2 }`）；`error` / 400 的 `detail` 是中文人话（日志与旧控制台用），`detail`（预览）是
croner 的英文原文。单源 `lib/cron-schedule.ts` 的 `validateCron`——croner 的 entry 序号按
「补了秒位的数组」数（五段表达式的第 1 段是 entry 1），星期的报错有三种拼法，归类都认。

## Webhook 触发（`flow_webhooks`）

### 用户视角
画布工具栏「Webhook」：开启后得到一个 URL（token 只在创建/轮换那一刻显示一次，请立即
复制），外部系统 `POST` 这个 URL 就能起跑。可选绑定项目目录（钩子触发的运行在该目录
执行）。可停用、轮换 token（旧的立即失效）、删除。**调用约定常驻**（2026-12-29）：已配置态
再打开对话框，幂等（`Idempotency-Key`）/ 限流（每分钟 30 次，429 + `Retry-After`）说明与
请求体映射、以及一份 `<token>` 占位的 curl 示例都在——此前这些只在「创建那一刻」的揭示面板里
出现，事后想查幂等怎么用只能翻文档；token 本身仍只显示一次。

### 语义
- **token 即凭证**：32 字节随机（base64url，43 字符）。库内只存 sha-256；入站查询走
  `token_hash` 唯一索引。`/api/v1/hooks/*` 因此是公开路径——配置了 `GATEWAY_API_KEY`
  时也不要求网关 key（见 `app.ts` 鉴权中间件）。
- **信息不泄露**：未知 token → 404；已停用 → 409（知道 token 才能看出它存在）。
- **输入映射**（可预测的契约）：请求体是 JSON 对象且带字符串 `input` → 用它作为运行
  输入；否则请求体原文（字符串）整体作为运行输入。`{{$start.input}}` 这类模板变量拿
  到的永远是字符串。
- **调用方不能指定运行目录**——只取钩子里配置的目录。
- **请求体上限 64KB**（413，`code: payload_too_large`）。
- **起跑**：`202 { runId }`；运行门的裁决原样透传（404 / 422 / 429 / 402，信封带运行门
  自己的 `code`，如 `budget_exceeded` / `run_in_flight`）。没有重试、没有排队——并发满时
  调用方拿到 429，由调用方决定是否重试。
- **重复投递只起跑一次**（案例盈利轮 R6，`lib/webhook-guard.ts`）：外部系统的投递是
  at-least-once，每次重复都是一轮完整的 CLI 运行。请求带投递标识——通用的
  `Idempotency-Key`，或 GitHub / GitLab 重试时带的 `X-GitHub-Delivery` /
  `X-Gitlab-Event-UUID`——时，窗口内（1 小时）重复到达返回第一次的 runId 并带
  `replayed: true`，不再起跑；并发到达的同一个投递汇到同一次起跑。起跑被运行门拒绝
  不留幂等痕迹，发送方的下一次重试是一次真正的重试。没有标识的请求各起各的。
- **每个钩子每分钟至多 N 次起跑**（`DAGENTS_WEBHOOK_RATE_PER_MINUTE`，默认 30，0 =
  关闭）：超出 → 429 + `Retry-After` + `code: rate_limited`（与 402 对称，集成方按 code 分支）。失控的发送方（或泄漏的地址）烧不掉整晚 CLI
  预算；被幂等挡下的回放不占额度。

### API（`/api/v1`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/workflows/:id/webhook` | `{ webhook }`，未配置为 null |
| PUT | `/workflows/:id/webhook` | `{ enabled, directoryId?, rotate? }` → `{ webhook }`；`token`/`path` 仅在新建或 rotate 时返回 |
| DELETE | `/workflows/:id/webhook` | |
| POST | `/hooks/:token` | 外部入口 → 202 `{ runId, replayed? }`（`replayed: true` = 窗口内的重复投递，复用了第一次的 runId） |

钩子对象：`{ flowId, enabled, directoryId, lastTriggeredAt, createdAt, updatedAt,
token?, path? }`。`path` 是相对网关的路径，控制台不知道网关对外的地址（本机默认
`http://127.0.0.1:8080`）。

```bash
curl -X POST http://127.0.0.1:8080/api/v1/hooks/<token> \
  -H 'content-type: application/json' \
  -H 'Idempotency-Key: <事件唯一 ID>' \
  -d '{"input":"把这份周报整理成三条要点：…"}'
# → {"success":true,"data":{"runId":"…"}}
# 同一个 Idempotency-Key 再发一次 → {"success":true,"data":{"runId":"同一个","replayed":true}}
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

`GET /api/v1/runs/stats` → `{ active, awaiting, scheduleIssues }`（运行中+排队、待输入；
口径同正式历史，排除试运行；`scheduleIssues` = 上次没起来的定时数，读失败按 0）。侧栏角标用它。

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
打开（**运行现场页 `/runs/:runId`**，2026-12-29 起不再是画布旁观——流程名链接、续跑 /
重跑后的跳转、通知点击、定时对话框的「查看运行」同样落现场页；「在画布中打开」留作显式入口）/
去应答（挂起时，同页原地续跑）/ 续跑（checkpoint 可续时）/ 重跑（暖缓存 `warmFromRunId`）/
取消。全部复用既有端点，运行页不引入新的运行控制面。

**取消对挂起等输入的运行也成立**（2026-12-29）：挂起时引擎已返回、执行句柄已注销，此前取消回
「没有可取消的执行」、删除回「仍在进行」、清除孤儿也不收——只能等 24 小时应答窗超时。现在
`POST /runs/:runId/cancel` 发现「库里 `awaiting_input` 且本进程没有句柄」就直接收敛：run →
`stopped`（`stop_reason=user`）、checkpoint → `resumable`（还能续跑）、挂起的 span → stopped，
并发完成通知；回包 `{ status: 'cancelled', settled: true, kind: 'detached-awaiting' }`。再取消
一次 409 `no_active_execution`。
「续跑」入口的判据是行上的 `hasResumableCheckpoint`（网关 `EXISTS(run_checkpoints … resumable)`，
2026-12-28）：有就是有、没有就不探——此前每个失败 / 中止行都要打一次 `GET /checkpoint`，
没有断点的全是 404。旧网关不带这个字段时才退回逐行探测。

### 行内看产出与删除（2026-12-26 产品走查）

此前想看一次运行交了什么只能进画布；运行记录不能删，试错的、流程早删了的记录一直堆着。

- **展开看产出**：已收尾的行行首有展开钮，行下摊开「这次运行交了什么」——终稿置顶
  （可全屏查看 / 复制）、产出清单按节点折叠、每行带一句预览、「在画布中打开」看全文与过程。
  数据 `GET /api/v1/runs/:runId/result`（终稿 = `runs.output` 的正文，提取口径与画布产出清单
  同一处；单段超 6 万字截断并标注，清单超 200 项截断并标注）；展开时按需取、取过即缓存
  （已收尾的运行产出不会变）。在途 / 待输入的行没有展开钮。
- **删除运行记录**：已收尾的行有「删除」；页首「清除已删除流程的记录（n）」清掉流程已不在的
  孤儿行（含 `awaiting_input` 的孤儿——流程都没了，没人能应答）。网关 `DELETE /api/v1/runs/:runId`
  （在途 / 待输入 409 `run_in_flight`）与 `DELETE /api/v1/runs/orphans`；
  删流程时可勾选「同时删除它的运行记录」（`DELETE /workflows/:id?deleteRuns=1`，缺省勾上，
  在途的留下并如实报数）。**只删执行轨迹**（runs / spans / journal / checkpoints / dispatch），
  `usage_events` 与 `audit_log` 永不删——成本历史不因删记录而改写；删序单源
  `retention.ts` 的 `deleteRunsByIds`，与保留清理共用。

### 首页卡片以结果为中心（`/`，2026-12-26）

首页的流程卡片此前只说「跑过几次、成没成」。现在标题行下面多一行
（`components/flow-card-result.tsx`），打开首页第一眼看到两件事：

- **上次交了什么**：「上次产出 · 3 小时前」+ 两行预览，点进那次运行的现场页看全文。
  取的是最近一次**留下产出**的运行（已收尾、非试运行）；最新一次失败时徽章说「失败」、
  这里仍是上一次的产出——两件事不互相冒充。
- **下次什么时候自己跑**：「定时 · 下次 今天 09:00」（按调度自己的时区算日历；多个调度
  带总数；游标已到说「已到点，等调度器起跑」）与「Webhook」两个标签，悬停带调度名 /
  cron / 时区。停用的调度不算。调度上次**没起来**（`failed` / `skipped_budget`）时多一枚琥珀
  标签「上次没起来 · 花费已达上限 / 上次起跑失败」，点它深链打开那个流程的定时对话框
  （`scheduleLastStatus / Error / RunAt`，2026-12-29）。

数据在 `POST /api/v1/runs/summary` 每行（`latestOutputRunId` / `latestOutputAt` /
`latestOutputPreview` + `scheduleCount` / `scheduleName` / `scheduleCron` /
`scheduleTimezone` / `nextRunAt` / `webhookEnabled`）。产出在 SQL 侧截短（摘要接口是
轮询热路径），正文提取与运行页同一口径。卡片随全局 run 活动刷新：任何运行起跑 /
收尾都重拉摘要——定时 / Webhook 在后台起跑时，开着首页的人看得到。没跑过也没配触发源
的流程不加这一行。e2e：`31-say-and-get-result.spec.ts`（SR-07 / SR-08）。

### 运行现场页（`/runs/:runId`，2026-12-26：说需求 → 直接出结果）

画布旁观（`canvas?run=`）是给搭流程的人看的。从「一句话生成」进来的人要的是结果——所以
一句话生成 = 生成 → 落库 → **用这句话当输入直接起跑** → 落到运行现场页（组件
`components/run-detail.tsx`）。

- **三条数据线**：`GET /api/v1/runs/:runId`（元信息，与列表行同一份映射 `toRunItemDto`；
  打开与收尾各读一次）、node-spans 轮询 900ms（终态判据 + 直播不可用时终端的回放源；
  连续 8 次读不到即停并报错）、`useRunLive` SSE（直播终端，收尾后内容保留）；终态一次性读
  `GET /api/v1/runs/:runId/result`。内层组件按 runId 作 key——「再跑一次」落到同一路由的
  另一个 id，不重挂会串状态。
- **形态**：运行中 = 直播区（在跑的节点、已完成数、已用时）+ 停止；挂起 = 提示去画布应答
  （续跑轮询不断）；结束 = 失败原因（run 级错误 > 首个失败节点 > 元信息摘要）→ 终稿（按
  Markdown 渲染，全文查看与复制仍是原文）→ 产出清单 → 折叠的过程；「再跑一次」= 同输入 +
  暖缓存，断点可续时多一个「从这里继续」；「查看是怎么做的」回画布旁观。
- **起跑被拒不算失败**：预算 402 / 并发 429 / 权限与拓扑 422……流程已经建好，对话框带回画布
  `?created=1` 并用 toast 说明原因；「只生成，先看画布」保留旧路径。
- **路由顺序**：`GET /:runId` 必须注册在 `/stats`、`/orphans/count` 等静态 GET 之后（Hono 按
  注册顺序匹配）。`runs-page.test.ts` 之外，`run-result-and-delete.test.ts` 钉住了这条顺序。
- **对结果提意见**（结果下方的意见框，`components/run-feedback.tsx`）：`POST /api/v1/workflows/:id/revise`
  `{ feedback, basedOnRunId }` 按意见修改**这个流程**（旧结构先存版本快照，画布的版本历史可回滚；
  与生成同一条管线），控制台再用同一个输入 + `warmFromRunId` 重跑——没改的节点复用上次的
  结果。三个如实分支：模型判断不用改（`unchanged`，不起跑）/ 修改失败（流程不动，422 或 502）/
  改好了但起跑被拒（说清「已改好、只是没起来」）。新运行的现场页页头留一条交代
  （sessionStorage，读一次即清）。没跑成的运行也能提意见（「第二步总失败，换一种做法」）。
- **页头的项目目录 + 一键打开**（2026-12-26）：元信息行显示这次运行的项目目录名（悬停全路径；
  目录登记已被注销时如实写「项目目录已删除」，不出按钮），旁边「打开目录」菜单——各 IDE
  （「用 VS Code 打开」，只列网关所在机器上真装了的）+ 文件管理器（访达 / 资源管理器 /
  文件管理器，按网关所在机器的平台叫名字）。数据面 `GET /api/v1/directories/openers` +
  `POST /api/v1/directories/:id/open`，设置 → 项目目录每行是同一个按钮（`components/directory-open-button.tsx`）。
  目录只按 id 解析、启动不走 shell、`reveal` 必须落在目录内——见 `docs/ARCHITECTURE.md`。
  e2e 里打开器清单与打开动作都走路由桩（31 号 SR-09、03 号 UC-DIR-06）：CI 上没有桌面。
- **运行期间改动的文件**（产出之下、意见框之上，`components/run-files.tsx`）：Agent 写进项目目录的
  文档在这里直接读——按路径列出这次运行期间改动的文件，点开行内预览（md 按 Markdown 渲染、文本
  原样、全屏查看），每行「复制路径」与「在文件管理器中显示」。清单是**推断**：网关
  `GET /api/v1/runs/:runId/files` 取修改时间落在 `[开始 − 2s, 结束 + 2s]` 的文件（`lib/run-files.ts`，
  有界扫描），界面写明代价；正文 `GET /:runId/files/content?path=` 只读得到窗口内的 markdown / 文本。
  前提不满足时接口回 200 + `available:false` + 原因，页面照着说：目录不在磁盘上 → 写出路径；
  没登记目录 / 登记已注销 / 清单读不到 → 整节不出现。试运行不落盘，不出这一节。
  e2e：31 号 SR-10（真临时目录 + 真网关）。
- **挂起等输入可以直接在本页应答**（2026-12-28 挑刺客户评审第 1 轮）：`components/run-awaiting-answer.tsx`
  读 checkpoint 的 awaiting 载荷（问题 / 输入类型 / 选项）→ 填 → `POST /api/v1/workflows/runs/:id/answer`
  → 同 runId 原地续跑，页面自己的轮询与直播接着走；「去画布」退为一行备用入口（那边还能插话）。
  读不到载荷（旧网关 / 端点出错）才退回车票；流程已删如实说「没法在这里应答」——此时 answer 一定被
  网关拒（`flow not found`），不给按不动的按钮。
- 不在本页：运行中插话——回画布（那边有完整面板）。e2e：`31-say-and-get-result.spec.ts`。

## 出事的时候有人知道：通知的两半（2026-12-14，案例盈利轮 R3）

「没人盯着时谁来起跑」有了定时与 Webhook 之后，缺的是另一半——**出事了谁会知道**。此前 run 的
完成 / 失败 / 待输入只有进程内 WebSocket 帧一个出口，而且只有「画布正开着并旁观这个 run」的
浏览器才会把它变成桌面通知：定时 / Webhook 触发的运行没人看就是静默的。

### 应用内（控制台开着的时候）

通知链挂在应用壳上（`components/app-shell.tsx` → `lib/use-run-event-notifications.ts`），持有一条
通配 WS 订阅——**任何** run 的帧都走 `notifyOnRunUpdated`：终态 → 桌面通知 / 提示音 / toast；
`awaiting_input` 同样通知（claim 键与终态分开：同一个 run 先「等待输入」后到终态会通知两次）。
只要应用开着，停在列表页、窗口在后台，运行出事都会说话。通知设置（桌面 / 声音 / 仅失焦时）与
跨标签页 claim（同一 run 同一类通知至多一次）不变。正文写**流程名**（2026-12-28：「周报生成 已完成」，
不是「运行 a1b2c3d4 已完成」）：`run-updated` 帧只带 flowId，控制台按它读一次
`GET /api/workflows/:id`，小缓存、起跑帧预热、2 秒上限；查不到（流程已删 / 网关重启窗口）退回 runId
短码——声音同步响，文字最多晚一个请求。

### 应用外（控制台没开的时候）：站外事件出口

网关的 `lib/run-events-webhook.ts`：设了 `DAGENTS_RUN_WEBHOOK_URL`，每次事件 POST 一条 JSON
（Slack / 飞书 / 企业微信机器人、n8n、自建收集器均可）；未配置 = 显式 no-op。

| 事件 | 何时 | 载荷要点 |
|---|---|---|
| `run.finished` | 任何非试运行 run 到达终态（含应答窗超时收敛） | `run`：状态、`stopReason`、来源、耗时、`cost` / `priced` / `tokens`、首个失败节点的 `error`、`outputPreview`（≤4000 字） |
| `run.awaiting_input` | run 挂起等待人工输入 | 同上；有人应答才会继续 |
| `schedule.failed_to_start` | 定时触发被运行门拒绝 / 预检失败（429 / 422 / 404）；花费超上限（402）只在首次撞上时发一次 | `schedule`：调度 id、流程 id、cron、错误 |
| `ping` | 设置页「发送测试事件」 | 无 run |

- 载荷在**落库之后**组装（状态 / 成本 / 错误都是终值）；试运行（`source=trial`）与被取代的旧 run
  （`stopReason=superseded`）不发。
- 投递是 fire-and-forget，绝不阻塞执行与落库；网络错误 / 5xx / 429 重试一次，4xx 不重试。
- 签名：设了 `DAGENTS_RUN_WEBHOOK_SECRET` 时带 `X-Dagents-Signature: sha256=<hex>`
  （HMAC-SHA256 over 原始请求体）。
- **去重键 = `run.runId + run.status`**：终态每个 run 至多一次，但重试可能造成重复投递。
- 指标 `dagents_run_events_total{event, result}`。
- 设置 → 通知 →「站外通知」：可直接填地址与签名密钥并保存（`PUT /api/v1/run-events/config`，
  空地址 = 清除）、「发送测试事件」；状态行只回目标 host 与来源（`db` / `env`），完整 URL 与
  密钥永不回浏览器。**配置来源（2026-12-26）：数据库优先、环境变量兜底**——地址与密钥整体
  加密存 `app_settings`；`DAGENTS_RUN_WEBHOOK_URL` / `_SECRET` 仍可用（没在界面配置时生效）。

接收端验签（Node）：

```js
import { createHmac } from 'node:crypto'
export function verify(req, rawBody) {
  const got = req.headers['x-dagents-signature'] ?? ''
  const want = `sha256=${createHmac('sha256', process.env.DAGENTS_RUN_WEBHOOK_SECRET).update(rawBody).digest('hex')}`
  return got.length === want.length && createHmac('sha256', want).update(got).digest('hex')
    === createHmac('sha256', got).update(want).digest('hex') // 定长比较
}
```

### 应答窗超时的运行期收敛

人工输入节点的应答窗（`HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS`，缺省 24h）过期后，此前只有「有人来
应答」（answer 端点自愈）与「网关重启」（boot sweep）两个收敛点——长活的网关上，没人应答的挂起
会**永远**停在「待输入」：既不算失败，也没人知道。`lib/awaiting-reaper.ts` 补上运行期的第三个：
每分钟扫一次到期挂起，逐个收敛为 failed（挂起节点的 span 标注「应答窗口超时…」，运行页的「错误」
列因此有解释）→ 完成通知 → 站外事件。

界面把窗口说出来（2026-12-29）：挂起时 checkpoint 载荷带 `deadlineAt`，现场页的挂起面板右侧显示
「应答窗将于 12/30 18:49 关闭，过期自动结束」；收敛后的失败在人话层里是单独一类「应答窗口超时，
运行按失败收尾——没人应答，不是模型或网络的问题」（`awaiting-timeout`，排在超时规则之前——此前被
归成「等模型响应超时」，教用户去换模型）。

## 花费刹车：日 / 月美元上限（2026-12-26 产品走查）

定时与 Webhook 会在没人看着的时候一遍遍起跑，流程本身没有总额上限——一次写错的 cron 就能
把账户刷爆。花费刹车给**整个网关**设一道总额上限：

- **上限**：设置页「用量与成本」→「花费上限」，每日与每月各一个美元数（空 = 不限，0 = 全拦），
  存 `app_settings` 键 `budget`；`GET/PUT /api/v1/budget`。没有「改了要重启」这回事。
- **已花**：`usage_events.cost` 自**网关本地日历**的今日零点 / 本月 1 日零点起的合计——与账单页
  同一把尺子。未计价的用量不计入，有这种行时已花是下限（界面会说明）。
- **拦在哪**：运行门三处入口（手动运行 / 续跑 / 应答）超限回 `402` + `code: budget_exceeded` +
  窗口读数（哪个窗口、上限、已花、何时恢复）；**只拦新的起跑**——在途的跑完照常计费；试运行
  （零成本）豁免；续跑 / 应答拦在认领之前。读上限或读账单出错一律放行：刹车是护栏，不该把
  一次数据库抖动放大成「所有运行都起不来」。
- **定时触发**：被 402 拒绝的调度记 `last_status = skipped_budget`（计入 skipped 而非 failed），
  清单行显示「预算已超，未起跑」；站外通知只在这条调度**首次**撞上上限时发一次（此后每个
  tick 都会被拒，逐次发等于刷屏），到点恢复后的下一次成功起跑重新计数。
- **到点自动恢复**：窗口按日历滚动，过了零点 / 月初自然放行，不需要人工重置。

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
- `dagents_run_events_total{event, result}`（站外事件投递：ok / rejected / failed）

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `DAGENTS_SCHEDULER_DISABLED` | 未设 | 置 `1` 关闭调度器（只想手动跑、或改由外部调度器经 Webhook 触发） |
| `DAGENTS_SCHEDULER_TICK_MS` | `30000` | 调度器扫描间隔（下限 1000） |
| `DAGENTS_RUN_WEBHOOK_URL` | 未设 | 站外 run 事件出口的**兜底**来源：设置页「通知」里配置的（`app_settings`，加密存储）优先；两处都没有 = 关闭。见上文「通知的两半」 |
| `DAGENTS_RUN_WEBHOOK_SECRET` | 未设 | 兜底签名密钥（设置页可配）；设了即对站外事件体做 HMAC-SHA256 签名 |
| `DAGENTS_AWAITING_REAP_INTERVAL_MS` | `60000` | 应答窗超时收敛的扫描间隔（下限 5000） |
| `DAGENTS_WEBHOOK_RATE_PER_MINUTE` | `30` | 每个入站 Webhook 每分钟的起跑上限（超出 429 + `Retry-After`）；0 = 关闭 |

## 已知取舍

- **调度器是单网关进程内的 ticker**。多实例下靠原子认领不会重复起跑，但没有 leader
  选举——每个实例都会扫表。本机模式不考虑多实例。
- **错过缺省不补跑、失败不重试**。对「每天早上生成一份报告」这类按周期交付，缺省
  「不补跑」更安全（不会在恢复瞬间堆运行），代价是漏发一期——按调度打开
  `catch_up=run_once` 即可在恢复后补一次。失败（运行门拒绝）始终不重试：下一个 cron
  时刻自然再来，需要重试的调用方应该用 Webhook 自己控制。
- **补跑不保留「原定周期」语义**：补跑的 run 行与准点 run 行无法区分（`runs.source`
  都是 `schedule`），只有调度行的 `last_status` / `last_error` 记了原定时刻；流程本身
  也拿不到「这次本该何时跑」（没有 `{{$schedule.scheduledFor}}` 这类变量）。需要
  按原定周期补算的流程应自行在输入里带周期。
- **cron 只到分钟精度**；秒级与年份字段不支持（`croner` 的五字段模式）。
- **入站 Webhook 不做签名校验**（HMAC、时间戳防重放）。token 是高熵随机值且只走 sha-256，
  对本机模式够用；对外暴露且载荷敏感时应在反向代理层加签。（出站事件可选签名，见上文。）
  案例盈利轮 R6 原计划包含「按钩子可选的 HMAC 签名」，本轮只落了幂等与限流——签名
  需要：`flow_webhooks` 加密存密钥（AES-GCM，同 LLM Provider key）、入站校验
  `X-Dagents-Signature` + 时间戳、对话框的设置 / 轮换界面；尚未动工。
- **停用的钩子对持旧 token 的调用方回 409「该 Webhook 已停用」，与未知 token 的 404 不同**
  （挑刺客户第 4 轮指出这是一个存在性对照；评审后**有意保留**）：能走到 409 的人已经拿
  着正确的 token——token 即凭证，他们本来就有权知道「钩子停用了、去重新启用」，而不是被
  当成陌生人打回「不存在」去排查自己的配置。真正的秘密是 token 本身：未知 token、畸形
  token、停用钩子用错 token 三种情况都是同一个 404 信封；库里只存 sha-256。真要吊销就用
  轮换（旧 token 立刻 404），停用只是暂停。
- **幂等表是进程内的**（有界，默认 1 万条 / 1 小时）：重启即忘。重试风暴发生在秒到
  分钟级，单网关进程够用；跨重启的重复挡不住。多实例部署下各实例各记各的。
- **站外事件是至多一次语义**：进程在投递途中退出会丢事件，重试又可能重复——接收端按
  `runId + status` 去重；需要更强保证的调用方以 `runs` 表为准。
- **调度/webhook 行随流程删除级联**（外键 `ON DELETE CASCADE`）；历史 run 行缺省不受影响
  （`runs.source` 保留，`flowName` 在流程删除后为 null）——删流程时可勾选一并删它已收尾的
  运行（`?deleteRuns=1`，缺省勾上），在途的留下；账单永不删。
- **首页工作流列表不分页、无上限**（挑刺客户第 5 轮：规模护栏缺失，实测没问题）：`GET /api/v1/workflows`
  一次全量（SQL 无 LIMIT）、控制台全量渲染卡片、搜索是客户端过滤；运行页有「加载更多」，首页没有。
  129 个流程的实测：列表 22KB / 首页 settle 1.23s（19 个请求）、`POST /runs/summary`（129 个 flowId）
  18–25ms / 90KB——都健康，但随流程数线性膨胀。评估过的取舍：几百个流程以内不做分页（本机单用户
  的真实量级）；超过后加 `limit` + 首页「加载更多」、搜索改服务端——两处都要改 UI 契约，不是加个
  LIMIT 就完事。摘要接口的产出在 SQL 侧截短（`OUTPUT_PREVIEW_SQL`）是这里唯一已有的护栏。
- **花费刹车只拦新的起跑，不杀在途**：已经跑起来的会跑完并照常计费，所以超限瞬间的实际
  花费可以略高于上限（在途运行收尾的部分）。窗口按网关本地日历；未计价的用量不计入。
- **打开目录认得出哪些 IDE 是有限的**：清单是六个常见 IDE 的单源表；macOS 看 /Applications、
  ~/Applications 与 PATH，Windows 只认各家安装器的缺省位置上的真实 `.exe`（自选了安装目录、
  或只有 npm 垫片 `.cmd` 的认不出来），Linux 看 PATH。Docker 形态下没有桌面可开，按钮不出现。
  不提供「自定义命令」。目录是否还在磁盘上只在点开那一刻检查，清单不缓存这件事。
- **「运行期间改动的文件」是按修改时间推断的**：引擎不记文件改动（两种 CLI 的工具事件都被环形
  缓冲截断，不可靠）。同一段时间里你自己（或别的进程）改的文件也会列进来；运行结束后被删掉、
  或又被改过的文件不会出现；时钟不准的机器上窗口会对不上。只列 200 条、只扫 6 万项（跳过
  node_modules / .git / dist / test-results / `.next*` 等依赖、构建与测试产物目录——实测一个正在
  跑 e2e 的仓库，Playwright 的 trace 分块几分钟就写上千个文件）；超限按「markdown → 文本 →
  其余」挑满 200 条，被挤掉的是图片与二进制，如实标 `truncated`。正文只给窗口内的
  markdown / 文本，像密钥的文件（`.env`、`*.pem`、`id_rsa`…）只列路径。

## 测试

- 单测（`apps/gateway/src/__tests__/`）：`scheduler.test.ts`（依赖全注入的 tick 语义：
  准点 / 错过 / 补跑至多一次与 7 天上限 / 重叠保护 / 失败通知，22 例）、
  `cron-schedule.test.ts`（推算/校验 7 例）、`flow-triggers.test.ts`（真库：调度 CRUD
  含交付策略往返、原子认领、Webhook 入口到真实起跑、伪造来源头被拒、调度器对真库的
  补跑与重叠保护，28 例）、
  `runs-page.test.ts`（运行页数据面 8 例）、`run-notify-ws.test.ts`（通配订阅与停机帧）、
  `run-events-webhook.test.ts`（投递语义 / 签名 / 载荷终值 16 例）、`awaiting-reaper.test.ts`
  （应答窗超时收敛 4 例）、`run-events-routes.test.ts`、`webhook-guard.test.ts`（投递标识 /
  幂等 / 限流的纯函数与进程内结构，11 例）、`webhook-guard-routes.test.ts`（真库 + 直连：
  重复投递只起跑一次、回放不占额度、429 + Retry-After、起跑失败不留幂等痕迹，5 例）。
- 单测（2026-12-26 增）：`run-budget.test.ts`（窗口按本地日历、判定边界、真库账单读数，
  18 例）/ `budget-gate.test.ts`（402 信封、不起 run、试运行豁免、续跑 / 应答拦在认领前，6 例）；
  `scheduler.test.ts` 增 `skipped_budget` 与只通知一次；`run-result-and-delete.test.ts`（行内看产出
  与删除，12 例）；`run-events-webhook` 增「数据库优先于环境变量」。
- 单测（2026-12-29，挑刺客户第 3 轮）：`cancel-detached-awaiting.test.ts`（挂起运行取消收敛、再取消
  409、孤儿计数与清除收挂起孤儿，4 例）；`cron-schedule.test.ts` 增 `validateCron` 的 code / reason /
  params 与中文人话；`flow-triggers.test.ts` 增信封机器字段与「上次没起来」可见；`webhook-guard-routes`
  增 `rate_limited`。
- e2e（`apps/console/tests/e2e/`）：`18-runs-page`（RN-01~07：行渲染 / 筛选 / 侧栏 / 实时刷新 /
  行内看产出 / 删除 / 清除孤儿）/ `29-schedule`（含 SC-03 交付策略真库往返、清单行标签与白话
  选择器；SC-04 校验人话与信封机器字段；SC-05「上次没起来」在首页卡片（深链）与运行页水位；
  SC-06 手机视口下两个触发对话框可用）/ `30-webhook`（含 WB-03 重复投递只起跑一次、WB-02 已配置态
  常驻调用约定）/ `07-settings`（UC-SET-BUDGET 花费上限）。
