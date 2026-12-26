# Dagents — Agent Guide

> 全景架构：`docs/ARCHITECTURE.md`（现状真相源）· 历史功能流水账：`CHANGELOG.md` · 常见任务 cookbook：`docs/agent-dev-guide.md` · 文档地图：`docs/README.md` · 案例盈利进化函数：`docs/case-profit.md`

## 一键重启

**当 gateway 或 console 无响应时，先跑这个：**

```bash
bash restart-gateway.sh
```

此脚本会同时重启 gateway (8080) 和 console (3000)：
- 杀干净所有相关进程（多层进程链 + esbuild）
- 等端口释放
- 后台 `nohup` 启动
- 健康检查（`/health` + HTTP 200）
- 日志输出到 `/tmp/dagents-gateway.log` 和 `/tmp/dagents-console.log`

## 常用命令

```bash
# 单独重启 gateway
pnpm --filter @dagents/gateway dev

# 单独重启 console
pnpm --filter @dagents/console dev

# 桌面客户端（Electron 壳：编排 gateway+console 子进程，双健康后窗口接管 console）
pnpm --filter @dagents/desktop run dev

# 基础设施 (Postgres + Langfuse)
cd infra && docker compose up -d

# 测试 / 构建 / 检查
pnpm test          # vitest run
pnpm typecheck     # tsc --noEmit
pnpm lint          # eslint
pnpm build         # tsup → dist/
pnpm format        # prettier --write .（配置 .prettierrc，勿全仓一次性格式化）
pnpm clean         # 清理 gitignored 本地垃圾（*.log / test-results / .DS_Store）
```

## 端口

| 服务 | 端口 |
|---|---|
| Gateway (Hono) | 8080 |
| Console (Next.js) | 3000 |
| Postgres | 15432 → 5432 |
| Langfuse | 3001 |

> 桌面客户端形态注（2026-10-07 起）：上表是**仓库工具链**（pnpm dev / e2e / restart-gateway.sh）的固定端口约定。桌面 packaged 形态下三端口可**自动让位**（被非 dagents 程序占用时 gateway 8080+i / console 3000+i / 内嵌 PG 55432+i 递增探测，状态页明示实际端口）；被真 dagents 实例占用则附加（不 spawn 不代杀）；dev 形态与上表一致固定不漂移。端口决策只发生在桌面编排器的 spawn/探测层，本表约定不变。

## 架构总览

```
console (Next) → gateway (Hono) → @dagents/workflow engine → 本地 CLI（claude / openclaw）
                                      ↑ 定时调度 · Webhook（与手动运行同一道运行门）
```

- **产品定位（2026-11-29 简化重构）**：**后台工作流 + 可视化编排**。为此移除了聊天面、Daemon 机动队、浏览器终端与 15 个从未真机验证的 CLI 适配器（历史见 `CHANGELOG.md`，归档设计文档在 `docs/archive/removed-2026-11/`）。新增能力以「没人盯着时谁来起跑、怎么知道现在有什么在跑」为轴：定时触发、Webhook 触发、全局运行页。主线外的功能再加回来之前，先问它是否服务这条主轴。
- **CLI 第一性**：本地 CLI agent 是基线执行引擎，HTTP LLM Provider 只是可选加速——一句话生成默认走 CLI spawn（失败才降级 HTTP）；工作流 llmClient 无 provider 时用 `createDefaultLlmClient` CLI 兜底，LLM/Agent 节点零配置可跑；配置了 provider 自动用 HTTP。
- **Workflow-First IA**：`/` = Flows 工作台（空态四入口：AI 组队 → 工厂 / 从模板开始 / 一句话生成 / 空白画布）；主导航 `app-nav-sidebar`：**工作流 / 运行 / 智能体 / 工厂 / 技能**（设置在页脚）。导航项单源 `components/nav.ts`（`NAV_ITEMS`），侧栏与 ⌘K 面板同源——加页面只改这一处。项目目录的增删改在 设置 → 项目目录。没有聊天面。
- **执行入口统一 + 运行门**：所有起跑都经 `POST /workflows/:id/run`——手动（画布 / 列表运行对话框）、续跑与应答（`execution-resume`）、试运行（`workflow-trial`）、无人值守触发（调度 / Webhook）。运行门依次是权限预检 → 拓扑预检 → run 并发闸 → 审计；触发源经进程内 `app.request()` 打到同一入口并带内部口令标记来源（`lib/run-triggers.ts`），没有任何绕过门的路径。
- **后台工作流（2026-11-29，真相源 `docs/background-workflows.md`）**：①**全局运行页 `/runs`**——跨流程运行列表（状态分组 / 来源 / 流程筛选、加载更多、行内 打开·应答·续跑·重跑·取消·删除；2026-12-26 起行首有展开钮——行下摊开终稿与按节点折叠的产出清单，数据 `GET /api/v1/runs/:runId/result`，展开时按需取、取过即缓存），WS 通配订阅（`runId: '*'`）实时刷新 + 轮询兜底，侧栏「运行」带运行中角标（`/runs/stats`）；②**定时触发**——流程级 cron（`flow_schedules`，游标 `next_run_at` 由 `croner` 推算），调度器 `lib/scheduler.ts` 每 30s tick：读到 → 原子认领（`UPDATE … WHERE next_run_at = $expected`）→ 起跑 → 记结果；重启不丢游标，停机期间错过的**缺省不补跑**（调度可声明 `catch_up=run_once`：恢复后补跑一次，7 天内、至多一次），**重叠保护**缺省开（`overlap=skip`：上一轮仍在进行、含等待输入，就只推进游标并记 `skipped_overlap`；`last_status` 五值 started / catch_up / skipped / skipped_overlap / failed），被运行门拒绝的如实记 `failed`（花费超上限的 402 例外：记 `skipped_budget`，见下「花费刹车」）；③**Webhook 触发**——每流程一个入站钩子（`flow_webhooks`，只存 token 的 sha-256，明文仅创建/轮换时返回一次），`POST /api/v1/hooks/<token>` 是公开路径（token 即凭证），请求体即运行输入（JSON 带字符串 `input` 则取之），运行门裁决原样透传；**起跑前护栏**（R6，`lib/webhook-guard.ts`）：带投递标识（`Idempotency-Key` / `X-GitHub-Delivery` / `X-Gitlab-Event-UUID`）的重复请求在窗口内只起跑一次、重复的拿回同一个 runId（`replayed: true`），每个钩子每分钟至多 `DAGENTS_WEBHOOK_RATE_PER_MINUTE`(30) 次起跑（超出 429 + `Retry-After`）；进程内、重启即忘。**入站签名校验未做**。画布工具栏「定时」「Webhook」两个对话框管理；定时对话框的「重复方式」是 cron 的白话派生视图（每天 / 每周 / 每隔 N ↔ 五字段，`apps/console/src/lib/schedule-presets.ts` 纯函数互转，不是第二份状态：点切换钮写回表达式，手改表达式控件跟着变）；两个触发源新建时的项目目录缺省 = 画布记忆值，否则清单第一个（与手动运行对话框同规则），目录下拉一律显示「名称 — 路径」。调度器随网关启停，`DAGENTS_SCHEDULER_DISABLED=1` 关闭。
- **拓扑校验与运行预检**：`validateFlowTopology` 是拓扑单一校验器，错误带节点/边定位与机器可读 `code`；保存面允许草稿（画布标红不阻断），运行门只拦**执行必然失败**的四类（`isExecutionFatalError`：环 / 悬空边 / 节点类型缺失或未知）；空流程与缺 start 的流程照常起跑（既有契约，e2e ED-01b / WF-01 钉住——不要把约定类诊断加进运行门）。
- **画布 = 自研 Canvas Kit**：`/workflows/[id]/canvas`，`apps/console/src/components/flow-canvas/`（`@xyflow/react` v12 单依赖）。布局自动保存走独立静默管线（拖拽停 debounce 800ms `PUT /layout`，不翻脏标记）；`?run=<runId>` 可旁观任意运行。**运行结果面板是独立组件** `canvas/canvas-results-panel.tsx`（摘要/终端/轨迹三视图切换、行内 ioOpen、折叠记忆、挂起应答输入态全部内聚组件；run/watch/toast 等执行编排经 props 回调注入页面；轨迹视图激活时面板加宽 `.wide`）。架构见 `docs/canvas-replacement-architecture.md`。
- **样式就近 + 孤儿 CSS 护栏**：console 的 css 必须被某个 ts/tsx **显式 import** 才会生效——组件专属样式随组件文件走（如 `canvas-results-panel.tsx` import 同目录 `canvas-results.css`），勿在 `src/styles/` 里另开同名/相近文件（双真相源曾致 styles/canvas.css 孤儿四天，「重跑」按钮裸渲染成原生样式才被发现）。护栏：`apps/console/scripts/check-orphan-css.mjs` 挂在 console `lint` script，未 import 的 css 直接 fail。另有行内样式棘轮（`inline-style-ratchet` 测试）——不加 `style=`，基线只能下调。
- **节点体系 10 类**：start / platformAgent（展示名 Agent (CLI)）/ llm / directReply / condition / iteration / humanInput / http / customFunction / **executeFlow（子流程——引擎 DB-free，宿主注入 flowExecutor，深度上限 3 + 祖先链防环，子引擎 spans 并入父 run）**；生成器别名 `agent→llm`、`loop→iteration`、`conditionagent→condition`。**引擎是 DAG 执行器：边不得回指成环**（拓扑排序即拒，零 span 失败）；「循环直到 X」用 iteration 的 `whileCondition`（每项完成后求值，真值停剩余项，user-code-exec 硬化求值）原生表达，或 items 有界轮次逼近；iteration 另有 `concurrency`（1-8 有界并行，项序归并保确定性）；零 span 整体失败的 run 级错误经 node-spans `runError` 暴露（数据源 run_checkpoints.snapshot.failedAt）。**执行语义**：节点级 `isolateFailure`（失败只塌本分支 → run 终态 partial_success）、`finalOutput`（压过拓扑最深默认；模板与工厂生成的协作流程末阶段都标它，`run.output` 是真实产出）、LLM 节点 `outputSchema`（结构化输出契约 + 一轮修复重试 + `{{id.json}}`）、LLM / Agent 节点 `thinkingLevel`（思考档位 default / low / medium / high / xhigh / max → `llmClient` → CLI 适配器 `--effort`；运行时默认档**比 medium 慢一个数量级**——同一件约 600 字的写作任务 268 秒对 22 秒；写错的值在节点处失败）。**Dagents 自己产出的节点缺省 medium**（单源 `DEFAULT_THINKING_LEVEL` / `withDefaultThinkingLevel`，`packages/workflow/src/utils/thinking-level.ts`）：内置模板、智能体工厂编译、一句话生成、画布调色板新建的节点都显式写档位（嵌套 `inputs` 或平铺均可，引擎 `mergedNodeInputs` 合并）；「一句话生成」与工厂的引擎调用本身也走 medium（实测 214 → 22 秒）。用户已有的流程不动（没有这个键 = 运行时默认），检查器里一眼可见、随时可改；新增内置模板漏写档位由 `builtin-templates` 测试拦；边界：长时间自主工具循环的编码型 Agent 没有单独量过，要更深在节点上改 high）、run 级 `tokenBudget`（越线停机 → budget_exceeded）、多入边合并 64KB 截断（`DAGENTS_MERGE_CONTENT_CAP`）。**声明式权限闭环（R4）**：http 节点 `allowedDomains` / customFunction 节点 `allowedCommands`（授权受控 `$exec(cmd, args)` 命令通道——gateway no-shell spawn + CLI spawn 闸；缺席 = 通道不存在）；fail-closed 阶梯（`[]`=全拒、malformed=deny-all，拓扑校验 error + 保存门 422 + 运行时守卫三层）；单源 `packages/workflow/src/utils/flow-permissions.ts`；拒绝档 = `NodeRejectedError` + 首词「节点被拒绝：」→ span `rejected` + isolateFailure → run `partial_success`（详见 workflow-engine.md 对照表）。
- **异步运行 + 实时进度**：`POST /workflows/:id/run?async=1` 立即返回 runId（同步等待会撞代理层 300s 超时）；`GET /runs/:runId/node-spans` 增量进度，数据源是引擎钩子 `onNodeStart/onNodeEnd/onNodeDelta` → `run_node_spans` 表；运行输入支持 `{{$start.input}}` 与 `{{<节点id>.output}}` 引用（匹配式单源 `@dagents/workflow` 的 `hasTemplateVar` / `matchTemplateVars`，勿再手写 `{{…}}` 正则——`[^}]+` 写法是平方级的，64 KB 花括号能让网关卡 3 秒）；CLI 可注入项目目录（run body `directoryId`）。`runs.source` 记触发来源（canvas / schedule / webhook / trial / resume / answer；chat 为历史值）。
- **成本记账（案例盈利轮，2026-12-14）**：进化函数与逐轮记录见 `docs/case-profit.md`。计价单源是 `pricing.ts` 的 `priceModelUsage`——`DAGENTS_PRICE_OVERRIDES` 覆写 → **CLI 上报的厂商金额**（结果帧 `modelUsage[model].costUSD`）→ 内置价格表 → 都没有才 `priced=false`。用量对象 `ITokenUsage` 带缓存两档 / `cost` / `models`（按真实模型明细 + `basis`），加总只走 `@dagents/workflow` 的 `addTokenUsage`（**不要手写相加**：双命名计数器逐键相加曾把 CLI run 的账记成 2 倍；任一有 token 的一侧未计价 → 整体未计价）。引擎把宿主上报的 `usage.cost` 落 `IExecutedNode.cost` → `run_node_spans.cost`；每个执行段（含续跑 / 应答 / 再挂起）各写一条 `usage_events`，`runs.cost` 按段累加；`GET /api/v1/runs` 行带 `cost` / `priced` / `tokens`。复现：`scripts/case-baseline.sh`（真实 CLI，约 $0.15 牌价）；整期案例用 `scripts/case-issue.sh`（instantiate → run → wait → report，一期牌价 $2–10）。案例模板真机：R5 两期 $5.25 / $9.12（核查占 65%–79%）→ R7 把调研证据清单接给核查员后两期 $2.64 / $5.13（每份均价 −46%，核查份额 36%–37%；整期耗时未改善）。**利润的主杠杆是开源提效，不是节流**（2026-12-14 用户校正）：进化函数五个量里**吞吐**（成品数 / 小时）与**单份产出**（一期交几件）排在前，成本 / 成品率 / 值守是护栏——护栏变好而吞吐变差的改动不算进步。R8 首次量了这两个：三路并行 **8.8 份 / 小时**（串行 3.3–4.2，单期耗时没有因并发变慢），一期交三件（终稿 / 证据清单 / 核查报告）。R9：节点 `thinkingLevel` + 模板三阶段 medium 把单期均值从 18.6 压到 7.0 分钟，**3 路 17.4 份 / 小时**；**8 路 27–29 份 / 小时**——并行的真实上限是**模型账户的限速**（8 路同秒起跑会撞 HTTP 429 / [1302]，不是本机闸门），CLI 限流重跑把成品率从 7/8 拉回 8/8。**流程级账本（R5）**口径单源 `repositories/flow-economics.repo.ts`：成品 = `completed` 的运行；成品率 = 成品 ÷ **已结束**运行（在途不计分母）；总花销 = 已结束运行的账单之和（失败照算）；单位成品成本 = 总花销 ÷ 成品数；有未计价的运行时 `priced=false`——成本是下限，读侧必须说出。两个读面同一把尺子：`POST /api/v1/runs/summary` 每行 `economics`（流程卡片面「成品率 · 每份成本」）与 `GET /api/v1/workflows/:id/analytics` 的 `economics`（展开区「案例账本」）。参考案例 = 内置模板 `case-weekly-deliverable`「实证稿件 · 周更」：一期交三件——终稿（`run.output`）、证据清单、核查报告，后两件由确定性节点从各阶段产出里切出（零模型成本，见产出清单）。
- **执行可取消 + 超时**：HTTP LLM `LLM_HTTP_TIMEOUT_MS`（默认 120s）；**CLI 不设墙钟上限**，用静默看门狗 `WORKFLOW_CLI_INACTIVITY_TIMEOUT_MS`（默认 300s，逐行输出重置）；取消端点 `/workflows/runs/:runId/cancel` → `execution-registry`（按 runId 索引）→ AbortSignal 贯穿；gateway boot 清扫悬空 running。
- **运行终端视图（可操作）**：结果面板「摘要/终端/轨迹」切换；运行中终端视图是 **live attach 直播**（`GET /runs/:runId/live` SSE 帧流：引擎钩子在 `assembleWorkflowEngine` 收口旁路进进程内 `run-live-registry`，hello.replay 全量前缀 + 逐帧实时，runEnd 关流；契约 `@dagents/contracts/run-live.ts`；404/断流诚实回退 node-spans 轮询渲染；**帧带服务端 `at` 时间戳**——registry `emit()` 单点打点，truncated 回放标记除外）；`events` 是全量过程日志（保真数据源，条目带 `at`），`activity` 是策展缓存；运行中可插话 `POST /api/v1/workflows/runs/:runId/message`（CLI 会话 stdin 写帧，排队补话语义，回执以 user_input 帧回流直播）；历史行可「重跑」（运行输入按 flowId 记忆 `dagents.canvas.runInput.<flowId>`）。
- **运行轨迹视图**：结果面板第三视图「轨迹」（`canvas/canvas-trace-view.tsx`）= 节点泳道甘特（拖拽框选过滤台账/滚轮缩放/右键平移复位/hover 起止·时长·状态/运行段随秒级 tick 延伸不造时长）+ 事件台账（节点分区，running/failed 状态驱动自动展开、手动开关优先）+ Inspector 覆盖层（节点概览/输入/输出/用量 + 事件全文，可拖宽）。纯函数投影层 `lib/run-trace-model.ts` 单源：**直播帧与 DB spans 两路产出同一 `RunTraceModel`**（`createLiveTraceBuilder` 吃 run-live 帧、`buildTraceFromSpans` 吃快照；迭代重跑=同 lane 多 segment；sequence/duration/actual 三投影，无时间戳旧数据自动降级 sequence 并提示）；`use-run-live` 同一流解析喂双 builder（终端段 + 轨迹模型——两个视图是同一事件流的两个投影）。
- **可恢复执行栈（zcode-borrow R1/R2/R3/R7/R8）**：`run_node_journal` 表是执行决策与事件流的单一真相源（decision 行按 `(run_id,node_id,ordinal)` 幂等 upsert 带 input_hash/tokens/lineage；event 行 `(run_id,seq)` 全序——结构帧 write-through「先落库后发帧」、delta 帧 write-behind 微批，写侧单点 `journal-writer.ts`、单 run 上限超限拒收留痕）；resume 种子 journal 化（hash 漂移抛 `SeedHashMismatchError` 响亮失败、迭代体 per-ordinal 断点续项、checkpoint 快照兜底老 run 不劣化）；boot sweep（在途 runs→`stopped(interrupted)`、悬空 running span→stopped、悬空 checkpoint→`resumable`——**中断≠失败**，resume 可用性判据=checkpoint 存在且 resumable，无 checkpoint 的 stopped run 诚实不渲染恢复入口；红线 ADR `docs/superpowers/specs/2026-10-07-pending-state-in-memory-red-line.md`）；run 状态九态 + `stop_reason` 五值（user/interrupted/superseded/model/provider），cancelled→stopped **写新读旧**；failed/partial_success/budget_exceeded/stopped 全部保留可 resume，budget resume 缺省沿用前驱预算且从零起算；**暖缓存重跑**：run body `warmFromRunId` 沿谱系链 `resumed_from_run_id` 按 `(nodeId,inputHash)` 最近命中导入前驱输出为种子，cached span `tokens` 记前驱继承值、node-spans 信封带 `lineageTokens`，`usage_events` 只记真实调用零重复记账；live 404/断流 → journal 前缀回放；会话身份 `deriveSessionId(runId,nodeId,ordinal)` 确定性铸造 + claude 档 `--resume` 会话延续（进程内延续表 + `runs.frozen_agents.sessions` 跨进程），persona run 创建期冻结，显式声明模型的调用 **pin 禁熔断降级**；插话 `POST /runs/:runId/message` 支持可选 `ordinal`（多实例 409+活跃清单）。
- **提交裁决 / 产出清单 / 画布试运行（zcode-borrow R5/R6/R10）**：platformAgent `outputSchema` 三值裁决（accept 收 `json` 字段 / violations 同会话回喂修复 / NUDGE 追问；预算 `VERDICT_MAX_INTERACTIONS=3` 耗尽诚实失败走节点拒绝档）；**终态产出清单 `deliverables`**：任意终态在终态响应与 node-spans 信封交付已完成节点产物（提取单源 `@dagents/contracts/run-deliverables.ts`），结果面板「产出清单」聚合卡；**画布试运行**：`POST /workflows/:id/trial`（fake llmClient `trial-mock-llm.ts`）+ `GET /runs/:runId/trial-calls`；`runs.source='trial'` 产物隔离——历史/账单/`usage_events` 三面不见，无 checkpoint。
- **花费刹车（2026-12-26 产品走查）**：无人值守的起跑没有总额上限，一次写错的 cron 就能把账户刷爆。上限存 `app_settings` 键 `budget`（`{ dailyUsd, monthlyUsd }`，空 = 不限，0 = 全拦），`GET/PUT /api/v1/budget`；判定单源 `lib/run-budget.ts`——已花 = `usage_events.cost` 自**网关本地日历**的今日零点 / 本月 1 日零点起的合计（未计价的行不计入）。运行门三处入口（手动运行 / 续跑 / 应答）超限回 402 + `code: budget_exceeded` + 窗口读数；**只拦新的起跑**，在途的跑完照常计费，试运行豁免；续跑 / 应答拦在认领之前。读上限或读账单出错一律放行（护栏不该放大成「全都起不来」）。调度器被 402 拒绝记 `last_status = 'skipped_budget'`（第六个值，计入 skipped），站外通知只在首次撞上限时发一次。设置页「用量与成本」里的「花费上限」卡；上限走设置页而不是环境变量。
- **运行记录删除（2026-12-26 产品走查）**：`retention.ts` 的 `deleteRunsByIds` 是唯一删序（spans → journal → checkpoints → dispatch → runs），保留清理与用户删除共用；**`usage_events` 与 `audit_log` 永不删**——成本历史不因删记录而改写。`DELETE /api/v1/runs/:runId`（在途 / 待输入 409：库状态非终态，或本进程还挂着执行句柄）、`DELETE /api/v1/runs/orphans`（清除已删流程留下的记录）、`DELETE /api/v1/workflows/:id?deleteRuns=1`（删流程时级联删它已收尾的运行，在途的留下并报 `runsDeleted` / `runsKept`——计数在网关信封的 `data` 里）。三处都写审计，审计目标类型新增 `run`（迁移 `1720000130000`）。保留清理每次 sweep 都顺带回收「run 行已不在」的轨迹碎片。
- **run 状态通知（zcode-borrow R9b）**：`lib/run-notify.ts` 发射单点 → ws-hub `run-updated` 帧。终态走 `notifyRunFinished`（进程内 Set 幂等 claim + superseded 零发射，同 run 至多一次完成信号）；起跑与挂起走无 claim 的 `notifyRunStarted` / `notifyRunUpdated`。订阅两个维度：按 runId（画布旁观，`?run=` 或 `subscribe` 帧）与通配 `runId: '*'`（全局运行页）。网关优雅停机前发 `gateway-shutdown` 关门帧。console `notifyOnRunUpdated` 终态词表判定 + 跨标签页 BroadcastChannel claim——同一 run **至多一次**用户可见通知。**通知的两半（2026-12-14）**：应用内——通知链挂应用壳（`use-run-event-notifications`，通配订阅收任何 run 的帧，`awaiting_input` 也通知）；此前挂在画布页只订阅正在旁观的 run，定时 / Webhook 触发的运行没人打开画布就永不通知。应用外——`lib/run-events-webhook.ts`：设了 `DAGENTS_RUN_WEBHOOK_URL` 时终态 / 待输入 / 定时触发没起来各 POST 一条 JSON（可选 HMAC 签名，落库之后组装载荷，fire-and-forget，重试一次）；`lib/awaiting-reaper.ts` 每分钟把应答窗超时的挂起收敛为 failed 并通知（此前只有「有人来应答」与「网关重启」两个收敛点）。**配置来源（2026-12-26）**：设置页「通知」可填地址与签名密钥，整体加密存 `app_settings`（`PUT /api/v1/run-events/config`，响应永不回完整地址和密钥），读取**数据库优先、环境变量 `DAGENTS_RUN_WEBHOOK_URL` 兜底**（`readConfig()` 注入点供测试替换）。真相源 `docs/background-workflows.md`。
- **稳定性机制（lib/ 单源）**：①进程兜底——`index.ts` 挂 `unhandledRejection`（日志+error-sink，进程续活）与 `uncaughtException`（走优雅停机链）；②启动重试——`initDb` 预算内退避（`DB_INIT_RETRY_MS`）；③LLM HTTP 重试——`lib/fetch-retry.ts`（429/5xx/网络抖动指数退避+jitter，尊重 Retry-After；stream 仅首字节前可重试）；④熔断降级——`lib/llm-breaker.ts` 按 provider 连续瞬时失败达阈值熔断，期间降级本地 CLI（过程流留痕），配置错误诚实抛；⑤run 并发闸——`lib/run-gate.ts`（`DAGENTS_MAX_CONCURRENT_RUNS` 默认 8）三条执行路径（直跑/resume·answer/trial）统一准入，满载诚实 429（触发源同样受限）；⑥CLI spawn 闸——`lib/cli-spawn-gate.ts`（`DAGENTS_MAX_CLI_PROCESSES` 默认 16）FIFO 护栏；⑦可观测——`GET /metrics`（手写 Prometheus 文本注册表 `lib/metrics.ts` 零依赖）+ `GET /livez`（liveness）与 `/health`（readiness 探 DB）分离；⑧DB 池显式调优（`DB_POOL_*`）；⑨console 错误边界——`app/global-error.tsx` + `app/error.tsx` + `components/error-boundary.tsx`（画布已挂局部边界）；⑩e2e 残留自动清扫——`createSeedContext` 前置清 `e2e-mock-%`；⑪CLI 限流重跑——`lib/cli-rate-limit-retry.ts`（只认模型侧限流：429 / 速率限制 / overloaded，超时与鉴权错误不重试；`chat` 整段重跑、**失败那次的用量累进账单**，`chatStream` 仅首增量前重跑，等待期间取消立即中断；计数 `/metrics` 的 `dagents_cli_rate_limit_retries_total`）。
- **上下文管理**：①LLM 节点总预算分配制（`workflow/utils/context-budget.ts`：常驻不裁 → 头尾保真截断上游输入；对账 `contextBudget` 进 span，`contextCap` 输入/`DAGENTS_LLM_NODE_CONTEXT_CAP` 可调）；②flow 级上下文 `flows.context_md`（画布「上下文」面板编辑、`DAGENTS_FLOW_CONTEXT_CAP` 8KB 预裁注入 LLM/Agent system 前部、随版本快照/回滚）；③http/内置工具保尾截断（60/40）；④persona 本体 `DAGENTS_PERSONA_CONTEXT_CAP` 32KB；⑤`/metrics` 的 `dagents_llm_assembled_*` 三指标。（会话历史注入层已随聊天面移除。）
- **桌面客户端 `apps/desktop`（Electron 44）**：本机模式双击即用——主进程编排器（纯逻辑 `src/main/orchestrator/`，purity 测试禁 import electron）托管 `pnpm --filter @dagents/gateway|console dev` 子进程：健康轮询、意外退出有界重启、停止即进程树终止；端口被占按**监听者身份判别**（`orchestrator/identity.ts`）——真 dagents 实例→**附加模式**，陌生监听者→packaged **让位**（`orchestrator/port-plan.ts`）/dev 诚实失败；双健康→窗口 `loadURL` 接管 console。配置 `userData/config.json`；子进程日志落盘 `userData/logs/<svc>.log`。打包 electron-builder 三 target 全不签名（`.github/workflows/desktop.yml`；安装包文件名在 `electron-builder.yml` 显式钉死为 `dagents-<版本>-setup.exe` / `-arm64.dmg` / `-x64.dmg` / `-x86_64.AppImage`，与 README 下载表同源；`release.yml` 打标签时经 `workflow_call` 调用它出包，挂到 GitHub Release——打包步骤只此一份）；供应链：`.npmrc` ignore-scripts，**没有任何依赖需要构建脚本**（node-pty 随浏览器终端移除），二进制由 `scripts/ensure-electron.mjs` 显式按需下载。架构真相源 `docs/desktop-architecture.md`。
- **Docker 部署（2026-12-26 说实话）**：镜像**不带任何 agent CLI**，缺省是 Provider 模式（控制台里加一个 HTTP 模型服务即可全功能跑）；CLI 模式是可选项——`docker-entrypoint.sh` 在设了 `DAGENTS_CLI_INSTALL=claude|openclaw` 时启动前从 npm 装缺的二进制，失败 / 超时（`DAGENTS_CLI_INSTALL_TIMEOUT`，缺省 300s——慢网络下 npm 自己的重试能拖十几分钟）只记日志照常启动。`/api/cli-runtimes` 带 `deployment`（显式 `DAGENTS_DEPLOYMENT` 优先，否则看 `/.dockerenv`），控制台首启提示 / 「CLI 运行时」页 / 「项目目录」页据此换说法；容器里没有系统文件夹选择框，「添加目录」直接走手动输入路径（填容器内的路径）。compose 里 CLI 模式的开关、登录目录卷与 `IS_SANDBOX=1`（容器以 root 运行，Claude Code 拒绝 root + 跳过权限确认）都写在服务定义的注释里；macOS 钥匙串里的登录态带不进容器。
- **智能体模型**：agent = `agents` 表一行、按 kind 在本机经 CLI 执行（`repositories/agents.repo.ts`）。kind 只认 `claude | openclaw`（`@dagents/contracts` `AgentType`，白名单 `lib/agent-kinds.ts`）；存量旧行不迁移，读侧 `availability` 由 kind 推导（受支持 = online）、控制台显示「不支持的类型」。没有 daemon 绑定、没有可执行路径字段（CLI 二进制按 kind 从 PATH 解析）。
- **智能体协作：三条入口，一套共用件**：①**模板中心**（流程页「从模板开始」）——11 个通用内置（含案例模板 `case-weekly-deliverable`「实证稿件 · 周更」）+ 9 个团队剧本（`category: 'team'`，`apps/gateway/src/flow-templates/builtin/team-*.json`）+ 用户另存模板；实例化按人格名重绑（复用已启用 → 库内自动启用 → 缺失降级 LLM 节点）；②**智能体工厂 `/factory`**——圈人 + 任务 → LLM 协作方案（stages 引用 roster 短键）→ `compilePlanToFlow` 确定性编译 → 带反馈反复优化 → `POST /workflows` 落库直达画布；③**画布**——手画或工具栏一句话生成。共用件：`lib/structured-llm.ts`（结构化 LLM 调用 + 修复循环：工作流生成 / 协作方案 / AI 点将三处同源）、`lib/persona-roster.ts`（成员解析：复用已启用 → 自动 slim 启用）、`lib/agent-kinds.ts`。加新的「多人格 → 流程」路径时复用这三件，不要再手写修复循环或成员解析。
- **统一 AI 生成管线**：画布 GenerateFlowDialog 走 `routes/flow-generator.ts`（CLI 优先/HTTP 兜底 → 别名归一 → `validateFlowTopology` → 修复循环 → 显式失败，无静默兜底；产物坐标经 `applyAutoLayout` 按拓扑重排）。
- **说需求 → 直接出结果（2026-12-26）**：首页「一句话生成」= 生成 → 落库 → **用这句话当输入直接起跑** → 落到运行现场页 `/runs/:runId`（`components/run-detail.tsx`：运行中直播终端 + 停止；结束后终稿按 Markdown 渲染在上、产出清单、「查看过程」折叠在下；再跑一次 = 暖缓存，断点可续时「从这里继续」）；画布退为「查看是怎么做的」。起跑被运行门拒绝（402 / 429 / 422…）回画布 `?created=1` + toast 说原因（流程不白建），「只生成，先看画布」保留旧路径；跳转由 `GenerateFlowDialog` 自己负责（`onCreated` 只通知调用方刷新列表）。元信息读 `GET /api/v1/runs/:runId`（与列表行同一份映射 `toRunItemDto`；**注册在全部静态 GET 之后**——Hono 按注册顺序匹配，`/:runId` 抢前会把 `/stats` 吃掉）。终稿渲染用零依赖的 `components/markdown-view.tsx`（纯函数 `parseMarkdown` + React 元素，不走 innerHTML；链接只放行 http(s) / mailto / 站内路径，图片不加载）；`/runs` 导航项改前缀匹配以点亮子路由。应答挂起与运行中插话不在现场页，回画布。
- **智能体工厂 `/factory`（真相源 `docs/agent-factory.md`）**：视图拆在 `components/agent-factory/`（`use-agent-factory.ts` 编排 hook + 顶栏/阵容/名单池/方案四个面板），纯逻辑（名单上限 12、去重、预设解析、localStorage `dagents.factory.v1` 校验）在 `lib/agent-factory-plan.ts` 并单测；**AI 点将** `POST /agent-factory/suggest`；**协作方案** `POST /agent-factory/compose`（不落库，不产垃圾 flow）。
- **registry-not-database 家族**：技能库 `~/.agents/skills`、Agent 人格库 `~/.agents/agent-library`（库/目录分离：agents 表只装「已启用」，`instantiate` 启用 + `drift` 三态同步；**Agent 广场** `/agents?tab=plaza` 浏览/启用/重导入，in-repo 双根 `quickstart-library` rank 50 + `builtin-library` rank 900 精选兜底——50 人格开箱即用，任何用户库同 id 覆盖内置）、流程模板中心（内置 JSON + `flow_templates` 表）。详见 `docs/skills-registry.md` / `docs/agent-library.md` / `docs/agent-plaza.md` / `docs/flow-templates.md`。
- **中英双语 i18n**：自然键（中文文案即 key），`apps/console/src/i18n/`；新增界面文案直接写中文并用 `t('中文')` 包裹，英文词条加到 `en/*.ts`；语言/主题切换在设置页。**词典卫生护栏** `i18n/__tests__/dict-hygiene.test.ts`：一个 key 只能在一个词典里（词典 spread 合并、同名键静默覆盖——曾让 15 个键的译文互相冲突），且每个 key 都得在源码里有字面量消费面（删功能连词条一起删；映射表词条的 label 也是源码字面量）。同一个中文词在不同处词性不同（如「启用」既是动作又是状态）时改源文案拆成两个 key，不要靠覆盖。
- **LLM Provider CRUD + 动态代理转发**（AES-GCM 解密；SSRF 防护在位）。
- **e2e 体系**：`apps/console/tests/e2e/`（UC 用例 + 执行态 + 运行页/调度/Webhook，Mock LLM Provider :4010 是确定性地基；专用测试库 `dagents_e2e`；配方见 `tests/e2e/README.md`——**先迁移再起网关**；CI 在 `.github/workflows/e2e.yml`）。`viewport-matrix.spec.ts` 覆盖真实页面 × 9 视口。e2e 的 `next dev` 是 webpack 模式，`next.config.mjs` 的 webpack 钩子让它忽略 `test-results/` 与 `playwright-report/`——Playwright 运行期间往那里写 trace 分块，曾触发空重建 + HMR 热更新把用例里进行中的客户端跳转冲掉（RN-03 开着 trace 2/2 失败）。**测试中途强杀可能残留 `e2e-mock-%` active provider 行——清理：`DELETE FROM llm_providers WHERE name LIKE 'e2e-mock-%'`**。
- **gateway 单测专用库**：vitest `globalSetup` 自动建/迁移 `dagents_gw_test`（worker fork 前注入 `POSTGRES_URL`），dev 库零触碰。
- **运维脚本**：执行轨迹 retention（`DAGENTS_RETENTION_DAYS` 默认 90 天，0 关闭）、备份 `scripts/backup.sh`、清理 `pnpm clean`、dev/build 互踩防护 `scripts/guard-build.mjs`、真机冒烟 `scripts/real-cli-smoke.sh`（claude / openclaw）、案例基线 `scripts/case-baseline.sh`（真实 CLI 跑微缩案例并核对成本落账全链）、整期案例 `scripts/case-issue.sh`（instantiate → run → wait → report；Agent 阶段 medium 时一期牌价 $1.5–3、6–18 分钟，此前 $2–10、十几到二十几分钟，跑的期间不要重建 workspace 包或改网关源码——会重启网关杀掉进行中的 run；并行起多期时每期给一个 `CASE_SANDBOX_DIR`）。
- 专题文档：`docs/workflow-engine.md`（执行模型 / 流式 / 已知限制）· `docs/background-workflows.md`（触发源与运行中心）。

## 已知问题

- **dev server 运行期间勿跑 `pnpm build` / `pnpm --filter @dagents/console build`**：生产构建会覆盖 `apps/console/.next`，导致 dev server 全站 500（`build-manifest.json` ENOENT）。误跑后用一键重启脚本恢复。全仓 `pnpm test` 已改 `dependsOn: ^build`（只建 workspace 包不建 console），无此风险。
- **dev 环境勿在长任务运行时并发全仓 build/test**：gateway dev 的 `tsx watch` 监视 workspace 包 dist——turbo 重建 `packages/*/dist` 会触发 gateway 自动重启，**进行中的 run 连同 CLI 子进程被终止**（boot sweep 会把悬空 run 收敛为 stopped）。生产部署无 tsx watch，不受影响。
- **workspace 包 src↔dist 漂移无门禁拦截**：workflow 包 vitest 跑 `src/`，而 gateway dev 与其集成路径经 package.json exports 吃 `dist/`——改 `packages/*/src` 后未重建 dist 时，单测全绿但网关运行时是旧行为。改 workspace 包源码后验证网关行为前先 `pnpm --filter <pkg> build`（dev 在跑时遵守上一条纪律）。部分兜底：`gateway __tests__/warm-cache-lineage-tokens.test.ts` 断言经 dist 的引擎 seedTokens 消费段，dist 陈旧即红。
- **console typecheck 偶发「找不到模块」指向 `.next-e2e/types`**：e2e 的 `next dev` 会把 `next-env.d.ts` 指向 `.next-e2e`；删过路由后该目录里的生成类型会过期。删 `apps/console/.next-e2e/types` 让它重生成即可。
- **`audit.test.ts` 的游标分页用例在全量并发下偶发**：`nextBefore` 按时间戳游标翻页，其他测试文件同时往共享测试库写审计行时会挤进窗口；单跑稳定。未修（与业务代码无关），遇到先单跑复核。
- **调度器是单网关进程内的 ticker**：原子认领保证多实例不重复起跑，但没有 leader 选举；一个数据库只跑一个开调度器的网关。
- **并行的真实上限是模型账户的限速，不是本机闸门**：网关默认 8 路并发 run / 16 个 CLI 进程，但 8 路同秒起跑实测就撞模型代理的账户限速（HTTP 429 / [1302]）——CLI 限流重跑兜住整期不作废，代价是失败那次白烧的 token 与等待时间；走同一账户的交互式使用（人或智能体）会与后台批次互相挤。8 路之上没探，见 `docs/case-profit.md` 的「下一处」。
- **e2e 隔离栈换网关端口必须同步 `GATEWAY_URL`**：BFF 只认 `GATEWAY_URL`（默认 :8080），`E2E_GATEWAY_URL` 只影响 seed 直连——漏配则浏览器路径全 502（tests/e2e/README 配方已注明）。
- 仍存在的已知取舍见 `docs/workflow-engine.md` 的「现状与限制」（customFunction 隔离非沙箱等）与 `docs/background-workflows.md` 的「已知取舍」。

## 配置

- 环境变量：`.env`（模板见 `.env.example`）；基础设施模板 `infra/.env.example`
- 稳定性相关（全部有默认值零配置可跑）：并发/资源闸 `DAGENTS_MAX_CONCURRENT_RUNS`(8) / `DAGENTS_MAX_CLI_PROCESSES`(16)；LLM 韧性 `LLM_HTTP_RETRY_ATTEMPTS`(3) / `LLM_HTTP_BREAKER_THRESHOLD`(3) / `LLM_HTTP_BREAKER_COOLDOWN_MS`(60000)；启动与 DB `DB_INIT_RETRY_MS`(60000) / `DB_POOL_MAX`(10) / `DB_POOL_IDLE_MS`(30000) / `DB_POOL_CONNECT_TIMEOUT_MS`(5000)；CLI 限流重跑 `DAGENTS_CLI_RATE_LIMIT_RETRIES`(3，设 0 关闭) / `DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS`(20000，指数退避、单次封顶 120000)。端点：`/livez`（进程活）/ `/health`（DB 可用）/ `/metrics`（Prometheus 文本，公开免鉴权）
- 权限闭环相关（R4；OQ-4 终裁默认 enforce）：`DAGENTS_HTTP_DOMAIN_POLICY`(warn｜enforce｜off，**默认 enforce**——未声明 allowedDomains 的 http flow 拒跑；存量迁移逃生门 = 显式设 warn 或 off；内置模板零缺席由 CI `scripts/scan-template-permissions.mjs` 阻断层把守) / `DAGENTS_CUSTOM_EXEC_TIMEOUT_MS`(15000，上限 60000)
- 可恢复执行相关（zcode-borrow）：`DAGENTS_JOURNAL_MAX_ROWS_PER_RUN`(100000) / `DAGENTS_JOURNAL_REPLAY_MAX`(20000)
- 后台工作流（2026-11-29）：`DAGENTS_SCHEDULER_DISABLED`(置 1 关闭调度器) / `DAGENTS_SCHEDULER_TICK_MS`(30000，下限 1000)；出事通知（2026-12-14）：`DAGENTS_RUN_WEBHOOK_URL`(站外 run 事件出口，未设=关闭) / `DAGENTS_RUN_WEBHOOK_SECRET`(HMAC 签名) / `DAGENTS_AWAITING_REAP_INTERVAL_MS`(60000，下限 5000)
- HumanInput 应答窗：持久 checkpoint 轨 `HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS`(86400s=24h；直跑与续跑/应答回流同源；超时后 answer 409 并**自愈收敛**为 failed+terminal——`convergeExpiredAwaitingRun`，boot sweep 亦收敛；**运行期由 `lib/awaiting-reaper.ts` 每分钟扫到期挂起并收敛**（`DAGENTS_AWAITING_REAP_INTERVAL_MS`）——2026-12-14 前长活网关上没人应答的挂起会永远停在待输入)
- 上下文管理相关：`DAGENTS_LLM_NODE_CONTEXT_CAP`(131072 字符) / `DAGENTS_FLOW_CONTEXT_CAP`(8192) / `DAGENTS_PERSONA_CONTEXT_CAP`(32000) / `DAGENTS_MERGE_CONTENT_CAP`(65536)
- 应用设置表 `app_settings`（2026-12-26，`repositories/app-settings.repo.ts`，密钥经 `crypto.ts` 的 `encodeSecret` 加密）：站外通知配置与花费上限存库、设置页可改；对应环境变量（`DAGENTS_RUN_WEBHOOK_URL` / `_SECRET`）降为兜底。没有「改上限要重启网关」这种事
- 部署形态与容器内 CLI：`DAGENTS_DEPLOYMENT`(docker｜native；未设时看 `/.dockerenv`，只影响 `/api/cli-runtimes` 的 `deployment` 与控制台提示) / `DAGENTS_CLI_INSTALL`(仅容器入口脚本读：claude｜openclaw，逗号分隔，启动时从 npm 装缺的) / `DAGENTS_CLI_INSTALL_TIMEOUT`(300 秒)
- 成本记账相关：`DAGENTS_PRICE_OVERRIDES`(JSON：模型 → `{input, output, cacheRead?, cacheWrite?}`，USD / 1M token；优先于厂商上报金额与内置价格表，订阅 / 第三方网关用户用它校正成自己的实际单价)
- 技能库 / 人格库根：`~/.agents/`（`skills/`、`agent-library/`，可用 `DAGENTS_SKILL_DIRS` / `DAGENTS_AGENT_LIBRARY_DIRS` 覆盖）
- 认证：无登录（本机模式）。Gateway 默认开放；如需对外暴露可设 `GATEWAY_API_KEY`（16+ 字符 bearer key）。公开路径：`/health` `/livez` `/metrics` 与 Webhook 入口 `/api/v1/hooks/<token>`（token 即凭证）。CLI 权限：`DAGENTS_CLAUDE_PERMISSION_MODE`（claude 档；缺省 bypassPermissions）
- 代码风格：`.prettierrc`（无分号 / 单引号 / printWidth 100）——新增文件随手格式化，**不要全仓一次性格式化**（会淹没审查 diff；仓库里有不少历史文件本就不是 prettier 风格，只格式化你新建的、或改前就干净的文件）
