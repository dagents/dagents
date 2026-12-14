# Workflow 引擎（@dagents/workflow）

> 本文是 dagents flow 系统的架构与设计文档：它做了什么、优点是什么、执行模型如何运转、哪些能力已到位 / 仍有限制。
>
> **2026-11-29 更新（聊天面与 Daemon 移除后）**：本文已按现行代码校正——没有聊天入口了
> （`@flow` / `@workflow` 命令、`/chats` 页、`GET /api/v1/chats/:id/stream` 均已删除），LLM 节点
> `includeChatHistory` / 宿主 `historyRetriever` 与 chat 时代的 `SseStreamer` 一并移除；HumanInput 只剩
> 持久 checkpoint 轨。所有起跑都经同一个入口 `POST /workflows/:id/run?async=1`，触发源
> （手动 / 续跑·应答 / 试运行 / 定时 / Webhook）见 [`background-workflows.md`](background-workflows.md)。
> 另：节点注册表现为 10 类（start / platformAgent / llm / http / condition / iteration / executeFlow /
> humanInput / directReply / customFunction）——下文 §3「Loop」小节、§4「Tool 节点」、条件路由里的
> ConditionAgent 与「现状与限制」末条（普通 Agent 节点）描述的是 D8 精简（2026-09-05）之前的节点集，
> 相关节点已删除（见 [`canvas-replacement-architecture.md`](canvas-replacement-architecture.md)），
> 文字保留作历史。

## 总览

```
console (Next.js)                      画布编辑器（自研 Canvas Kit，见 canvas-replacement-architecture.md）
   │  BFF（/api/* 直转发网关；Flowise 伪装层已随 vendor 拆除）
   ▼
gateway (Hono)                         装配执行上下文（DB / LLM / 工具 / 子流程 / 持久人机输入）
   │
   ▼
@dagents/workflow — DagExecutor        DB-free 的 DAG 执行引擎
   │
   ▼
llm_providers 表 → OpenAI 兼容 API     Agent (CLI)（platformAgent）节点 → tool-calling 循环
```

- **引擎**：`packages/workflow`（自研，替代 Flowise agentflow 引擎）
- **画布**：自研 Canvas Kit（`apps/console/src/components/flow-canvas/`，2026-09-05 替换 vendor/agentflow —— 决策与实施记录见 `canvas-replacement-architecture.md`）；页面装配在 `canvas/canvas-kit-page.tsx`
- **持久化**：flow 定义存 Postgres `flows` 表（`flow_data` JSONB = ReactFlow 的 nodes/edges/viewport）；每次运行写 `runs` + 每节点一行 `run_node_spans`

## 设计优点

### 1. 引擎与编辑器解耦，DB-free + 依赖注入

引擎不直接碰数据库：LLM client、agent 拉取器、工具注册表、子流程执行器、AbortSignal 等全部通过 `IExecutionContext`（`packages/workflow/src/types/execution.ts`）注入，由 gateway 装配（`apps/gateway/src/routes/workflow-clients.ts` 提供 client / fetcher / 工具基座，`apps/gateway/src/routes/workflow-engine-service.ts` 组装引擎基座与子流程执行器）。画布是自研 Canvas Kit（`apps/console/src/components/flow-canvas/`），其 `registry/node-spec.ts` 直接消费 `CANVAS_NODES`——不经 BFF 协议适配层（原把 `CANVAS_NODES` 转成 Flowise schema 的 `/api/flowise/api/v1/nodes` 路由已随 vendor 于 2026-09-05 拆除）。两侧可以独立升级替换。

### 2. 一份节点元数据，三处复用

画布节点面板、运行时节点注册表、AI 建流（画布「一句话生成」生成对话框）的节点参考清单，共用 `packages/workflow/src/nodes/node-registry-canvas.ts` 的 `CANVAS_NODES`。加一种节点只改一处，不会出现"画布上有但引擎不认"的漂移。

### 3. 并行波次调度 + 条件路由 + 真循环

`DagExecutor`（`packages/workflow/src/engine/executor.ts`）：

- **Kahn 拓扑排序 + 环检测**（报出未能参与排序的剩余节点 id 集合 —— 含环及其全部下游，非精确环路径）
- **并行分支**：同一波次（所有入边都已解析的节点）用 `Promise.all` 并发执行；波次按拓扑序推进，`executedNodes` 顺序保持确定
- **条件路由**：边上的 `sourceHandle` 匹配 Condition 节点的 `matched`/`result`（true/false），或 ConditionAgent 节点 LLM 选出的 `selected` 场景名；画布 Condition 节点的数字/Else 锚点（`${id}-output-N`）映射回 true/false 分支；不活跃分支的下游被剪枝跳过，跳过会传递。普通数据节点（输出无 `selected`/`result`）的锚点边默认激活，不再静默剪枝
- **节点配置双形态**（2026-08-16）：画布保存的 `data.inputs.<field>` 与 AI 生成/手写的平铺 `data.<field>` 在执行入口归一化（平铺打底、嵌套覆盖）
- **Loop / Iteration 真执行**：执行器识别 loop 控制节点，抽取从 `loop` / `iteration` 输出锚点可达的子图作为循环体，逐轮执行（旧单锚点图兼容：全部出边视为循环体）：
  - **Loop**：循环 `loopCount`/`maxIterations` 次（上限 `MAX_LOOP_COUNT`，默认 10；env 配成非数字时回落 10），每轮把上一轮的最终输出喂给下一轮；可选 `condition`（对 `$flow.state` 求值的 JS 表达式）提前跳出
  - **Iteration**：对 `items` JSON 数组逐项执行（上限 100 项，超出截断），每轮种子是当前项；`iterationIndex` / `iterationItem` / `iterationCount` 写入运行时状态，模板变量可引用
  - **有界并发（2026-10-04）**：iteration 节点 `concurrency` 输入（默认 1 = 串行；1-8）逐项并行——每项独立 runtime 覆盖层 + executedNodes 收集器，完成后按项序归并（确定性保持）；断点游标只沿连续完成前缀推进；体内嵌套迭代自动回退串行
  - **whileCondition 提前收敛（2026-10-04）**：iteration 节点可选 JS 表达式（经 `user-code-exec` worker 硬化求值，`$input`/`$inputText`/`$flow` 作用域）——每项完成后求值，真值即停止剩余项（「循环直到 X」的原生表达，仍受上限保护）；聚合输出带 `earlyExit` 标记；声明 whileCondition 时强制串行
  - **⚠️ 循环体内取当前项的正确姿势（2026-10-04 e2e 实弹）**：body 首节点单入边拿到的是**content 字符串**（引擎既有合并约定），`$input.item` 恒 undefined——当前项经 `$flow.state.iterationItem`（customFunction）或模板 `{{iterationItem}}`（prompt）取用；whileCondition 的 `$input` 则是 body 最深节点的输出对象（`$inputText` 其 content）
  - 聚合输出 `{ iterations, completedIterations, content }` 经 `result` 锚点流向下流（聚合输出无 `selected`/`result` 键，result 锚点边默认激活）
- **失败分支隔离（2026-10-04）**：任意节点可声明 `isolateFailure: true`——失败只塌缩本分支（下游因拿不到输出走 skipped 剪枝），run 不中断，终态 `partial_success`（有产出 + 带失败节点）；未声明的失败保持「整 run 失败」默认语义
- **显式最终输出（2026-10-04）**：节点声明 `finalOutput: true` 压过「拓扑最深节点」默认；多个显式节点并存时拓扑更深者胜
- **run 级 token 预算（2026-10-04）**：`POST /workflows/:id/run` body 可带 `tokenBudget`——波次结算后对账，越线即停，终态 `budget_exceeded`（产出截至停机点，错误消息带对账数字）

### 4. Agent (CLI) 节点与内联工具

- `Agent (CLI)`（注册名 platformAgentAgentflow）节点按 UUID 引用平台上注册的 Agent，运行时拉取 instructions/model/skills 驱动完整 tool-calling 循环（maxIterations 封顶 + token 用量累计）；引用关系保护 Agent 不被误删（`utils/agent-refs.ts`）
- `Tool` 节点在图上定义工具（名称 / 描述 / JSON Schema / JS handler）：到达时执行一次 handler，同时注册进本次运行的 toolRegistry 覆盖层，供下游 Agent 节点调用
- gateway 提供内置工具基座（`http_request`、`datetime_now`），每个 run 都可用
- toolRegistry 是按 run 的浅拷贝覆盖层（executor 内创建），Tool 节点的注册不会泄漏到其他 run

### 5. 全链路流式

- **节点增量回调是唯一的流式原语**：LLM / Agent 节点生成过程中逐段回调 `onNodeDelta`（`IStreamDelta`：`text` = 正文增量 / `activity` = 过程活动，如 thinking 摘要、工具调用、裁决轮次），由 executor 按「当前节点」绑定，节点内部不感知 nodeId；customFunction（`$exec` 起止）与 http 节点也发 `activity` 行
- `LLM` 节点只要 `llmClient` 实现了 `chatStream`（且未声明 `outputSchema`）就走流式（OpenAI 兼容 SSE 解析，见 `workflow-clients.ts`），每个 delta 回调 `onNodeDelta`；客户端没有 `chatStream` 或走输出契约模式时退回单次 `chat`
- **旁观端两条路拿同一份增量**：`GET /api/v1/workflows/runs/:runId/live`（SSE 直播帧流，`apps/gateway/src/routes/execution-live.ts` + `apps/gateway/src/run-live-registry.ts`——hello.replay 全量前缀 + 逐帧实时，条目 404 时由 `run_node_journal` 前缀回放兜底，两者皆无才让客户端回退轮询）或 `GET /api/v1/workflows/runs/:runId/node-spans` 轮询（宿主经 span-writer 节流落库）。结果面板的终端视图与轨迹视图是同一事件流的两个投影（`apps/console/src/lib/run-trace-model.ts`）
- chat 时代的 `SseStreamer`（`packages/workflow/src/engine/sse-streamer.ts`，面向聊天 SSE 的 token 队列）与 console 解析器 `apps/console/src/lib/sse.ts` 已随聊天面移除（2026-11-29）

### 6. 节点级可观测 + Langfuse 落库

- 每次 run 写一行 `runs` + 每个执行节点一行 `run_node_spans`（状态 / 起止 / 耗时 / token / cost / input / output），console Inspector 按节点渲染
- **Iteration/Loop 终态可见**（2026-08-27）：controller 节点在体内执行完成后重发 `onNodeEnd`，span 的 `output` 落聚合终态（`completedIterations` / `iterations`），`ended_at` = 整轮循环真实完成时刻（此前 span 定格在 start 快照，终态字段永久丢失——6 例既有 e2e 失败的根因）
- **失败节点也记 tokens**：被看门狗清理/取消的 CLI 调用把已产生 usage 附着到错误对象（`workflow-clients.ts`），executor 失败路径拾取落 span
- **成本透传**（2026-12-14）：宿主在节点 `usage` 上报 `cost`（全部模型计价才有）→ `IExecutedNode.cost` → `run_node_spans.cost`；`usage.models` 是按真实模型的明细（含 `basis` 来源）。用量加总一律走 `utils/token-usage.ts` 的 `addTokenUsage`，不手写相加
- **Langfuse 导出已接通**（v2 兼容）：`packages/shared/src/langfuse.ts` 把 executed nodes 组装成 trace + generation/span 事件，POST 到 v2 的 `/api/public/ingestion`（v2 无 OTLP 端点，这是 SDK 同款 REST 路径）；成功后把 trace_id（= runId）回填到 `run_node_spans.trace_id`
- 开启方式（默认关）：在根 `.env` 填 `LANGFUSE_BASE_URL` / `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY`（UI → Settings → API Keys 申请），重启 gateway

### 7. 人机协同与子流程

> 2026-11-29：本节原题「融进聊天的一等公民」——聊天绑定 flow、`@flow` 强制走 flow、`@workflow` 命令建流、`Retriever` 会话检索四项均已随聊天面删除（`Retriever` 节点更早，2026-09-05 随 D8 删除）。AI 建流入口只剩「一句话生成」（流程页空态 / 画布工具栏，同一个生成对话框）与智能体工厂（`agent-factory.md`）。

- **HumanInput 人机协同**（`apps/gateway/src/routes/resume-execution.ts` 的 `makePersistentHumanInputResolver`）：**全路径统一的持久挂起**——预供答案命中（run body `state.humanInputs`，按 prompt 键）直接放行；缺答案时节点 reject `HumanInputPendingError`，引擎本次执行以 `awaiting` 结束（不算失败），run 行置 `awaiting_input`，`run_checkpoints` 写 `awaiting_input` 载荷（含 `deadlineAt`）。应答窗 `HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS`（默认 24h），**直跑与续跑 / 应答回流两条路径同源**；应答经 `POST /api/v1/workflows/runs/:runId/answer`（同 runId 原地继续），超时后 answer 回 409 并自愈收敛为 failed（`convergeExpiredAwaitingRun`；boot sweep 对过期挂起做同款收敛；**运行期由 `lib/awaiting-reaper.ts` 每分钟扫到期挂起并收敛 + 通知**，2026-12-14 起——挂起与超时都会发站外事件）。挂起态在 DB、不在网关内存——重启不丢。原聊天内存轨（等下一条聊天消息，`HUMAN_INPUT_TIMEOUT_MS` 默认 5 分钟）已随聊天面移除，该环境变量不复存在
- **ExecuteFlow 子流程**（`workflow-engine-service.ts` 的 `flowExecutor`）：加载目标 flow，用父 run 的同一套 clients（LLM / agent 拉取 / 内置工具 / 受控执行通道）递归装配子引擎执行，上游输出自动作为子流程输入；嵌套上限 3 层 + 祖先链防环（超限 = 节点拒绝档，见下表）；子引擎以**同一 runId** 装配，其节点 span（span-writer）与直播帧（live tap）落在父 run 名下

## 执行模型速查

| 机制 | 行为 |
|---|---|
| 同波次节点 | 并发执行（`Promise.all`） |
| 分支剪枝 | 条件不匹配的边不激活；无活跃入边的节点跳过并传递 |
| 多入边合并 | 单入边取 `content` 字符串；多入边浅合并 + content 换行拼接。**下游消费契约（2026-08-27）**：LLM / PlatformAgent 节点优先取拼接后的 `content`，仅当其缺失时回退 `text`（浅合并的 `text` 只剩最后一条边）——N 进 1 汇总不再丢上游 |
| 失败语义 | 波次内失败：记录后整次 run 置 failed（同波其余节点跑完） |
| 空产出守卫 | LLM / PlatformAgent 节点最终正文为空（trim 后 0 字）即抛错、节点标 failed——诚实失败优于空壳成功流向下游（真实复跑曾出现 180s 后 content="" 且 status=done） |
| CLI 执行时长 | **无墙钟上限**（2026-08-27 产品决策）：仅静默看门狗 `WORKFLOW_CLI_INACTIVITY_TIMEOUT_MS`（默认 300s，逐行输出即重置）；非完成状态（timeout/aborted/cancelled/failed）一律抛错，usage 附着到错误对象、失败节点 span 仍记 tokens |
| finalOutput | 拓扑序最深的已执行节点的输出 |
| AbortSignal | 波次间与循环轮间检查；HTTP LLM 调用带 `LLM_HTTP_TIMEOUT_MS`（非流式总预算 / 流式空闲看门狗）+ signal；CLI 调用接 signal（SIGTERM→SIGKILL） |
| 循环体边界 | `loop`/`iteration` 锚点可达子图；`result` 锚点承接聚合输出；**体内完成后重发 `onNodeEnd`**——controller 终态 span 含 `completedIterations`/`iterations`，endedAt 反映整轮真实耗时 |
| HumanInput | **持久挂起（checkpoint 轨）**：`state.humanInputs`（按 prompt 键）预供答案命中即放行；缺失即 run `awaiting_input` + checkpoint `awaiting_input`（应答窗 `HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS` 默认 24h）→ `answer` 端点回流原地续跑；超时收敛 failed。直跑与续跑 / 应答回流同源（原聊天轨「挂起等下一条用户消息」已随聊天面移除，2026-11-29） |
| ExecuteFlow | 子流程共享父 run clients；深度上限 3 + 祖先链防环；子引擎同 runId，span 落父 run 名下 |

## 上限与失败语义对照表（2026-10-07，R9 9d；R4/R5 档位 2026-10-08 集成裁决落地）

> 上限词汇统一两档：**节点拒绝**（该节点可调整后重试、run 不整体翻红——行级黄警，
> `NodeRejectedError` → 复用 isolateFailure 管道 → run 终态 `partial_success`）vs
> **run 失败**（现有红态）。**R4 白名单拒绝与 R5 裁决失败已按本表「节点拒绝」档
> 落地（2026-10-08 集成裁决：二选一勿双写，采 R9d 词汇）**——错误文案首词统一
> 「节点被拒绝：」。声明型超限的失败 span 状态为 `'rejected'`（DB CHECK 词表已由
> 迁移 `1720000106200` 放宽承载）。

| 上限 | 档位 | runs 终态 | UI 呈现 |
|---|---|---|---|
| run 并发闸（`apps/gateway/src/lib/run-gate.ts`，`DAGENTS_MAX_CONCURRENT_RUNS` 默认 8） | 准入型 | —（run 不创建，429） | 启动失败 toast（画布现状） |
| CLI spawn 闸（`apps/gateway/src/lib/cli-spawn-gate.ts`，默认 16） | 资源型排队 | —（等待不失败） | 排队静默 + >5s warn 日志（现状） |
| 模型侧限流（CLI 路径，`apps/gateway/src/lib/cli-rate-limit-retry.ts`：只认 429 / 速率限制 / overloaded，`DAGENTS_CLI_RATE_LIMIT_RETRIES` 默认 3、`DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS` 默认 20 秒起指数退避、单次封顶 120 秒——案例盈利轮 R9） | 资源型等待 + 重跑（`chat` 整段重跑、`chatStream` 仅首增量前；失败那次的用量累进账单） | 预算耗尽后节点失败：`failed`（节点声明 `isolateFailure` 时 `partial_success`） | 过程流一行「模型侧限流（429）：N 秒后重试（第 k 次）」；`/metrics` 计数 `dagents_cli_rate_limit_retries_total` |
| 迭代项上限 100（`iteration.node.ts` 主抛 + `executor.ts` runIterationBody 兜底） | **节点拒绝** | `partial_success` | 节点黄警徽章「已拒绝（可重试）」+ 错误带缩小列表指引 |
| 子流程深度 3（`workflow-engine-service.ts` flowExecutor 守卫） | **节点拒绝** | `partial_success` | 同上（指引 = 减少嵌套） |
| 节点重试耗尽（`executor.ts` runNode，**仅声明 `retries ≥ 1` 且耗尽**；缺省 retries=0 保持原错误直抛 = run failed） | **节点拒绝** | `partial_success` | 同上（指引 = 检查该节点后重跑） |
| http 域名守卫拒绝（`flow-permissions.ts assertAllowedHttpDomain`：declared-but-violated / invalid deny-all / enforce 缺席——R4） | **节点拒绝** | `partial_success` | 同上（指引 = 域名清单补充后重试） |
| $exec 白名单拒绝（`user-code-exec.ts` 父侧裁决 + `controlled-exec.ts` 二次复核：未声明通道 / 命令 ∉ 清单——R4） | **节点拒绝** | `partial_success` | 同上（指引 = 命令白名单补充后重试） |
| platformAgent outputSchema 裁决预算耗尽（`platform-agent.node.ts` 三值裁决，`VERDICT_MAX_INTERACTIONS=3`——R5） | **节点拒绝** | `partial_success` | 同上（错误带违规明细 path/期望/实际） |
| platformAgent maxIterations 软截断（`platform-agent.node.ts`） | 软截断（非失败） | `completed`（现状） | 尾注文本照流（现状） |
| run 级 tokenBudget（`executor.ts`，越线停机） | 预算型 | `budget_exceeded`（现状） | 红态 + 对账数字（现状） |

归类原则：资源型排队等待不失败（CLI spawn 闸；模型侧限流同理是等待后重跑，但预算有限，耗尽即节点失败）；声明型超限（迭代项上限、子流程深度、声明了 retries
的重试耗尽、R4 权限声明白名单拒绝、R5 outputSchema 契约不符）= 节点拒绝档；预算型 =
run 级 `budget_exceeded` 终态；准入型 = 429 拒新 run 不变。

## 现状与限制（诚实清单）

> 这一节记录的是**仍真实存在的设计取舍**及其升级路径——不是待办清单。已修复的问题会从这里移除。

- **JS 执行（CustomFunction 已硬化，2026-09-06；2026-10-04 纠偏）**：CustomFunction 在 worker_threads 执行（`user-code-exec.ts`）—— 超时强杀（默认 5s，`CUSTOM_FN_TIMEOUT_MS`）、AbortSignal 贯穿、危险全局（require/process/globalThis/fetch/Worker）形参遮蔽。**这是隔离不是沙箱**：刻意逃逸（constructor 链）拦不住；多用户化之前需换 isolated-vm/子进程级真沙箱。（旧条目称「Tool handler 与 Loop condition 仍是同步 new Function」已过时——Tool/Loop/conditionAgent/retriever 节点随 D8 精简删除，仓内唯一用户 JS 是 CustomFunction；2026-10-04 起 iteration 的 whileCondition 求值也走 user-code-exec 硬化路径）
- **声明式权限闭环（R4，2026-10-07，design `docs/zcode-borrow/design-permission.md`）**：http 节点 `allowedDomains`（hostname 精确匹配，重定向逐跳复检，与 SSRF 叠加——两层都过才放行）与 customFunction 节点 `allowedCommands`（裸命令名白名单，授权**新增的受控命令通道** `$exec(cmd, args)`——用户代码经 worker RPC → 引擎白名单裁决 → gateway `controlled-exec.ts` 受控 no-shell spawn；缺席 = 通道不存在 = 全封）。语义阶梯 fail-closed：`[]` = 显式空集 = 全拒；malformed 声明 = deny-all（改 JSON 绕不过——拓扑校验 error + 保存门 422 + 运行时守卫三层兜底）。策略开关 `DAGENTS_HTTP_DOMAIN_POLICY ∈ {enforce(默认)|warn|off}`（**2026-10-08 OQ-4 终裁：版本线裁决，enforce 随 R4 批次同版发布**——模板中心与生成器产物已全量带声明（内置模板零缺席由 CI `scan-template-permissions.mjs` 阻断层把守），未声明 http flow 拒跑且错误自带补声明指引；存量用户流程迁移逃生门 = 显式设 warn（缺席放行 + 过程流留痕 + `dagents_permission_undeclared_http_runs_total` 计数）或 off；declared-but-violated 在任何策略下都拒绝；未知 env 值回落更严一侧 enforce）；单次 exec 超时 `DAGENTS_CUSTOM_EXEC_TIMEOUT_MS`（默认 15s，上限 60s）。**诚实边界（防误读）**：闭环了 http **节点** ≠ 闭环全部出站面——platformAgent 的 `http_request` 内置工具与 CLI Bash 工具不在 R4 v1 管辖（OQ-3，`workflow-clients.ts` 的 `--disallowedTools` 反向先例留在原地）；受控通道拒收 win32 npm `.cmd`/`.bat` shim（shell spawn + 用户可控 args = 注入面，宁拒不裸奔）。`$exec` 的异步形态：函数体契约是「同步 return 或 return Promise」——await 需 async IIFE 写法 `return (async () => { const r = await $exec(...) })()`；**worker 墙钟与在途 exec 的交互（2026-10-08 验收遗留 #6c 裁决落地，取代旧「调大 env」临时口径）**：worker 超时是 deadline 模型——初始预算（`CUSTOM_FN_TIMEOUT_MS` 默认 5s）只管用户自己的计算，在途受控 exec 把 deadline **单调抬升**到至少「该 exec 超时 + 2s 余量」（等待宿主的时间不烧计算预算；抬升有界 ≤ 单次 exec 上限 60s + 余量，exec 回执后死循环照样被杀）；宿主 abort/函数 settle 仍级联 abort 在途 exec（`user-code-exec.test.ts` 三例钉住）
- **会话历史层已不存在（2026-11-29）**：Retriever 节点随 D8 删除（2026-09-05），其后补位的 LLM 节点 `includeChatHistory`（宿主 `historyRetriever` 的「关键词命中 ×3 + 时间衰减 ×2 + 同会话 +2」混合检索）又随聊天面一并移除——引擎与上下文预算（`utils/context-budget.ts`）不再有「聊天历史」这一层，`IExecutionContext` 也没有 `historyRetriever` 接缝
- **HumanInput 的挂起态是持久的（checkpoint 轨，单进程本机模式）**：挂起状态落 `run_checkpoints`（`awaiting_input` + `deadlineAt`），不在网关内存——重启不丢，应答窗内 `answer` 即可原地续跑。应答窗 `HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS`（默认 24h；坏值 / 非正数回退缺省），**直跑与续跑 / 应答回流两条路径同源**；超时后 `answer` 回 409 并自愈收敛为 failed + checkpoint terminal（`convergeExpiredAwaitingRun`），boot sweep 对过期挂起做同款收敛。原「聊天内存轨」（挂进程内 Promise、`HUMAN_INPUT_TIMEOUT_MS` 5 分钟、重启即丢）已随聊天面整体移除（2026-11-29）——该环境变量不复存在；「控制通道住进程内、状态事实落 DB」的红线论证见 ADR `docs/superpowers/specs/2026-10-07-pending-state-in-memory-red-line.md`（文中 `pendingByChat` 相关段落描述的是已移除的聊天轨）。应答面在画布（挂起态的应答输入区）与运行中心 `/runs`（见 `background-workflows.md`）
- **「kill 网关」级真 e2e（26-run-recovery.spec）v1 不立项（2026-10-08 验收遗留 #2 裁决）**：可恢复性语义已由等价模型分锚钉住——boot sweep 收敛（`boot-sweep.test.ts`：kill→`stopped(interrupted)` + 悬空 span + checkpoint→resumable 三件）、kill=停止发射模型下的 journal 回放一致性（`journal-replay-superset.test.ts`：订阅者已收每帧 ⊆ journal 行集、seq 对齐后 canonical 逐字节相等）、暖缓存全链真执行（`warm-cache-lineage-tokens.test.ts`：真跑前驱 → `warmFromRunId` → cached span 继承 + lineage 对账，经 dist 引擎消费段兼作 src↔dist 漂移门禁）、迭代断点 per-ordinal（`executor-resume.test.ts`）、resume 旅程真 e2e（`24-run-resume.spec.ts` RM-01）。真「进程杀死 + 浏览器断连重连」旅程需要 playwright 之外的进程编排 fixture（webServer 生命周期不覆盖测试中段 kill/restart）——升级路径：自托管 e2e runner 落地后按 `docs/e2e-test-plan.md` 补 26 号 spec（kill :8081 → 重启 → health → 断连页重连 → resume 续跑断言）；在此之前 UI 断连重连面如实留在验收报告 notCovered。
- **Langfuse 需手工申请 keys**；未配置时导出静默关闭，不影响 run
- **LLM 请求与 CLI 执行的超时与显式取消**（2026-08-22 执行取消 spec；2026-08-27 修订超时策略）：HTTP 调用带 `LLM_HTTP_TIMEOUT_MS`（默认 120s，流式为空闲看门狗）；CLI 执行**不设墙钟上限**（Agent 自主长跑是常态——曾有 4 路并行 Agent 在 180s 墙被截断成「部分文本 + done」的假成功），全部 CLI 路径只保留静默看门狗：工作流节点 `WORKFLOW_CLI_INACTIVITY_TIMEOUT_MS`（默认 300s，逐行输出即重置）；看门狗触发或显式取消 → 非完成状态一律抛错（节点 failed、span 记录原因与已产生 tokens）。用户显式取消经 `POST /api/v1/workflows/runs/:runId/cancel` → 内存执行注册表 → AbortSignal → adapter SIGTERM/SIGKILL。（2026-11-29：聊天 inline 路径的 `INLINE_INACTIVITY_TIMEOUT_MS`、`POST /chats/:id/cancel`，以及 dispatch/daemon 远程任务取消、`@daemon` 命令，已随聊天面与 Daemon 移除。）仍存的取舍：SSE/WS 掉线**不**隐式取消（显式取消才停）
- **普通 Agent 节点无工具循环**：`agentAgentflow` 是单次 LLM 调用（不读 tools/maxIterations）；需要工具循环用 `platformAgentAgentflow`

## 2026-10-04 多人格优化轮（12 项）

> 十二个人格视角（内置人格库选角）对工作流系统的专项优化；引擎语义改动均有
> `executor-v2-semantics.test.ts`（17 例）钉死。

| # | 人格 | 交付 |
|---|---|---|
| 1 | Backend Architect | 失败分支隔离（`isolateFailure` → `partial_success`）+ 显式 `finalOutput` 指定 |
| 2 | Prompt Engineer | LLM 节点 `outputSchema` 输出契约（schema 编入 system + 解析校验 + 一轮修复重试 + `json` 字段供 `{{id.json}}`）+ 多入边合并 64KB 截断（`DAGENTS_MERGE_CONTENT_CAP`，保头尾+省略标记） |
| 3 | AI Engineer | `includeChatHistory` 混合会话检索（关键词×3 + 时间衰减×2 + 同会话+2；pgvector 升级路径=换 `historyRetriever` 实现）——**已随聊天面移除（2026-11-29）** |
| 4 | Reality Checker | golden/property 测试网：`executor-v2-semantics.test.ts` 钉新语义 |
| 5 | AppSec Engineer | 诚实清单纠偏（Tool/Loop 已删，唯一用户 JS 已硬化）+ whileCondition 求值复用 user-code-exec |
| 6 | DevOps Automator | iteration `concurrency`（1-8 有界并行，项序归并保确定性）+ run 级 `tokenBudget`（→ `budget_exceeded`） |
| 7 | Frontend Developer | 校验错误画布高亮（`applyRunStates` 标红问题节点 + 悬停错误）；子图折叠待立项（需产品/设计输入） |
| 8 | Analytics Reporter | `GET /workflows/:id/analytics`（节点类型×执行/失败率/平均/P95/tokens + 近 30 run 趋势）+ FlowRunsPanel「节点画像」表 |
| 9 | Product Manager | iteration `whileCondition`（「循环直到 X」原生表达）+ 生成器词汇更新 |
| 10 | UX Researcher | 聊天详情页 HITL 应答条（对齐悬浮副驾 F6）——**聊天面已移除（2026-11-29），应答面现为画布与运行中心** |
| 11 | Codebase Archaeologist | `flow_versions` 版本快照链（结构保存自动存档近 20 版、回滚先存档可撤销）+ 画布「版本」面板 |
| 12 | Agents Orchestrator | `executeFlowAgentflow` 子流程一等节点复活（引擎 DB-free，宿主注入 `flowExecutor`；同 runId 子引擎 spans 并入父 run；深度上限 3 + 祖先链防环）；运行谱系——runs 列表带 `resumedFromRunId`，FlowRunsPanel 续跑行缩进 + ↩ chip |

**端到端验证（2026-10-04，dev 网关黑盒 16 断言全过）**：子流程执行/输出承接、迭代并发聚合、
失败隔离（partial_success + 下游剪枝 + runs 可见）、whileCondition 提前收敛（earlyExit）、
finalOutput 指定、版本快照/回滚往返（回滚先存档）、analytics 出数。过程中实弹逮出两处：
`runs_status_chk` 约束缺新终态（迁移 1720000103000 放宽）与循环体取项陷阱（见上）。

**大图导航纠偏**：画布 MiniMap（可平移缩放）+ Controls 早已在位（flow-editor.tsx）——
「50+ 节点无导航」的旧印象不实；真正缺的只有子图折叠（需产品裁决折叠态是否持久化、
引擎如何对待折叠组，暂不立项）。

新终态语义（runs.status / 引擎 ExecutionStatus）：`partial_success`（有产出 + 隔离失败记账）、
`budget_exceeded`（预算停机，产出截至停机点）——chat 路径（已移除）分别映射为「完成 + 提示行」与
「停机消息」；画布直跑 200 + 显式 status 字段。

## 关键文件索引

| 关注点 | 位置 |
|---|---|
| 执行器（波次调度 / 循环体） | `packages/workflow/src/engine/executor.ts` |
| 运行直播（SSE 帧流） | `apps/gateway/src/routes/execution-live.ts` + `apps/gateway/src/run-live-registry.ts` |
| 执行上下文契约 | `packages/workflow/src/types/execution.ts` |
| 节点注册 + 画布元数据 | `packages/workflow/src/nodes/node-registry-canvas.ts` |
| gateway 装配（LLM client / agent 拉取 / 内置工具） | `apps/gateway/src/routes/workflow-clients.ts` |
| 引擎基座组装 + 子流程执行器 | `apps/gateway/src/routes/workflow-engine-service.ts` |
| 人机协同（持久挂起 / 应答 / 超时收敛） | `apps/gateway/src/routes/resume-execution.ts`（resolver + checkpoint 钩子）· `apps/gateway/src/routes/execution-resume.ts`（resume / answer / checkpoint 端点）· `apps/gateway/src/repositories/run-checkpoints.repo.ts`（应答窗 / 超时收敛） |
| run 路由 + span 落库 + Langfuse | `apps/gateway/src/routes/workflows.ts` |
| 执行取消（注册表/cancel 端点） | `apps/gateway/src/execution-registry.ts` + `routes/execution-cancel.ts` |
| 统一 AI 生成管线（画布「一句话生成」） | `apps/gateway/src/routes/flow-generator.ts` |
| flow 拓扑校验（单源） | `packages/workflow/src/utils/validate-topology.ts` |
| Langfuse 客户端 | `packages/shared/src/langfuse.ts` |
| console 直播帧解析 | `apps/console/src/lib/run-live-protocol.ts` |
