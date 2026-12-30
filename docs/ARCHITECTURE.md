# Dagents 架构总览（现状真相源）

> 更新：2026-11-29（聚焦「后台工作流 + 可视化编排」的简化重构之后）。本文回答
> "系统今天长什么样"，决策过程见各专题文档。分层契约与命令以 `AGENTS.md` 为准，
> 本文提供全景与关键链路。

---

## 1. 系统分层

```
console (Next.js App Router, :3000)
   │  /api/* BFF 直转发网关（gateway URL 只在服务端，单源 lib/gateway-proxy）
   │  自研 Canvas Kit 画布（flow-canvas/）· 运行中心 /runs · 运行现场页 /runs/:runId · 智能体工厂
   ▼
gateway (Hono, :8080)                    装配一切：路由/执行/持久化/触发源
   │  routes/ HTTP 关注点 + repositories/ 表访问单源
   │  @dagents/workflow DagExecutor       DB-free DAG 引擎（波次调度/迭代体/
   │                                       节点运行为显式方法）
   ▼
packages/                                contracts · workflow · agent-adapters · db · shared
   │
   ▼
本地 CLI（claude / openclaw）· Postgres(:15432) · Langfuse(:3001 可选)
```

- **无登录本机模式**：仅可选 `GATEWAY_API_KEY`（≥16 字符生效）。公开路径：
  `/health`、`/livez`、`/metrics`，以及入站 Webhook `/api/v1/hooks/<token>`（token 即凭证）。
- **浏览器 Origin 防线**：默认模式也校验 Origin——同源/环回自动放行，其余需
  `GATEWAY_ALLOWED_ORIGINS` 白名单；非浏览器客户端（curl/CLI/服务端 fetch）无 Origin
  不受影响。WS 握手同款。
- **CLI 第一性**：无 LLM Provider 配置时，LLM/Agent 节点走本地 CLI（零配置基线）；
  配了 Provider 则走 HTTP。
- **IA**：`/` = Flows 工作台；主导航 工作流 / 运行 / 智能体 / 工厂 / 技能（设置在页脚），
  导航项单源 `components/nav.ts`（⌘K 面板同源）。没有聊天面（2026-11-29 移除）。
- **桌面客户端 `apps/desktop`**（Electron）：编排 gateway + console 子进程，窗口接管
  console；详见 `docs/desktop-architecture.md`。

## 2. 执行入口统一

所有起跑都经同一个 HTTP 入口，没有任何一条路径绕过运行门：

```
手动（画布 / 列表运行对话框） ─┐
续跑 · 应答（execution-resume） ─┤
试运行（workflow-trial）      ─┼─▶ POST /workflows/:id/run?async=1
定时（lib/scheduler.ts）      ─┤      权限预检 → 拓扑预检 → run 并发闸 → 花费闸 → 审计
Webhook（routes/webhooks.ts） ─┘      → 执行引擎（异步，立即返回 runId）
```

- **异步运行**：立即返回 runId；进度经 `GET /runs/:runId/node-spans`（轮询）或
  `GET /runs/:runId/live`（SSE 直播，含 journal 前缀回放）。
- **运行前拓扑预检**：`validateFlowTopology` 的错误带机器可读 `code`；运行门只拦
  **执行必然失败**的四类——环 / 悬空边 / 节点类型缺失或未知
  （`isExecutionFatalError`）。编辑约定类（空流程 / 缺 start / 多个 start）保存面照常
  标红，但引擎容忍、照常起跑（既有契约，e2e ED-01b / WF-01 钉住）。
- **触发源的信任**：调度器与 Webhook 经进程内 `app.request()` 打到同一入口，请求头带
  本进程随机口令（`lib/run-triggers.ts`），运行入口据此把 `runs.source` 记为
  `schedule` / `webhook`；外部请求带同样的头也按手动运行处理。
- **旁观**：`/workflows/:id/canvas?run=<runId>` 可旁观任意运行，无论谁起的跑。
- **项目目录语境**：run body `directoryId` → 解析 `directories.path` → CLI client 闭包
  注入 cwd（Agent 在选定项目里干活）。
- **打开项目目录（2026-12-26）**：`GET /api/v1/directories/openers` 探测网关所在机器上能用的
  IDE 与文件管理器（`lib/directory-openers.ts`，依赖全注入、30 秒缓存；Docker 里恒为空），
  `POST /api/v1/directories/:id/open` `{ opener, reveal? }` 按数据库 id 解析目录后以
  `shell:false` 起一个 detached 进程（目录不在磁盘上 410）；`reveal` 经 `lib/safe-path.ts`
  校验必须落在目录内。写日志、不写审计。
- **运行期间改动的文件（2026-12-26）**：`GET /api/v1/runs/:runId/files` 有界扫描项目目录里修改
  时间落在运行时间段内的文件（`lib/run-files.ts`；前提不满足回 200 + `available:false` + 原因），
  `GET /api/v1/runs/:runId/files/content?path=` 只读窗口内的 markdown / 文本（256KB 截断；窗口外
  404、其余类型 415）。是推断不是记录——引擎不记文件改动。
- **花费闸（2026-12-26）**：`lib/run-budget.ts`——日 / 月美元上限存 `app_settings`，已花取
  `usage_events.cost` 自网关本地日历窗口起算；超限回 402 `budget_exceeded`（手动 / 续跑 /
  应答三处入口，试运行豁免）。只拦新的起跑，在途不受影响；读库出错放行。调度器被拒记
  `skipped_budget`。
- **运行现场页的读源（2026-12-26）**：`GET /runs/:runId`（一条运行的元信息，与列表行同一份
  映射 `toRunItemDto`；**注册在全部静态 GET 之后**——Hono 按注册顺序匹配）。
- **按意见修改流程（2026-12-26）**：`POST /workflows/:id/revise`（对结果提意见；`flow-generator.ts`
  的 `reviseFlow` 与生成同一条管线，旧结构先存版本快照；`unchanged` 不存空版本，失败不动流程）。
- **首页卡片摘要（2026-12-26）**：`POST /runs/summary` 每行带「最近一次留下产出的运行」
  （`runs.repo.ts` `summarizeRunsByFlow` 的 `produced` lateral；已收尾、非试运行；产出在 SQL 侧
  截短 `OUTPUT_PREVIEW_SQL`，预览整形 `lib/output-preview.ts`，提取仍走 `extractDeliverableText`）
  与触发源（`flow-triggers.repo.ts` `summarizeTriggersByFlow`：启用调度里最早的游标 + Webhook）。
- **运行记录删除（2026-12-26）**：`DELETE /runs/:runId`（在途 409）、`DELETE /runs/orphans`
  （已删流程留下的记录）、`DELETE /workflows/:id?deleteRuns=1`（级联删已收尾的运行）。删序
  单源 `retention.ts` 的 `deleteRunsByIds`；`usage_events` 与 `audit_log` 永不删。

后台工作流（调度 / Webhook / 运行中心）的完整语义见
[`docs/background-workflows.md`](background-workflows.md)。

## 3. 权限模型（非交互 CLI 授权）

| CLI | 非交互权限 | 覆盖开关 |
|---|---|---|
| claude | `--permission-mode bypassPermissions`（默认） | `DAGENTS_CLAUDE_PERMISSION_MODE`（acceptEdits/default/none） |
| openclaw | `agent --local`（无权限开关；阻塞参数清单见适配器） | — |

**兜底**：`apps/console/src/lib/refusal-detect.ts` 识别回复中的权限拒绝话术 → 结果面板
黄警（done 不伪装成功）。

**声明式权限闭环（R4）**：http 节点 `allowedDomains` / customFunction 节点
`allowedCommands`；默认 `enforce`——未声明域名清单的 http 流程拒跑；单源
`packages/workflow/src/utils/flow-permissions.ts`。

**其他输入面**：运行的 `cwd` 只收 `directoryId` 引用；HTTP 节点与 http_request 工具共用
SSRF 守卫（私网/环回/链路本地阻断，逃生门 `DAGENTS_HTTP_ALLOW_PRIVATE=1`，e2e 栈启用）。

## 3.1 进程生命周期

- **优雅停机**：SIGTERM/SIGINT → 停调度器 → 停接新连接 → `executionRegistry.abortAll()`
  （5s 落库预算，各执行自持久化终态）→ WS 全客户端发 `gateway-shutdown` 关门帧 →
  tracing/DB 连接池关闭。
- **boot sweep**：收敛 `runs` 在途行 → `stopped(interrupted)`、`run_node_spans` 卡
  running 的行、悬空 `run_checkpoints` → `resumable`、过期挂起的 awaiting → failed；
  每步独立容错。
- **调度器**：启动即 tick 一次承接重启后的游标（停机期间错过的缺省不补跑；调度可声明
  `catch_up=run_once` 恢复后补跑一次、`overlap=skip` 上一轮没跑完就不叠新一轮），之后每
  `DAGENTS_SCHEDULER_TICK_MS`（默认 30s）；`DAGENTS_SCHEDULER_DISABLED=1` 关闭。
- **案例账本**（2026-12-14）：`repositories/flow-economics.repo.ts` 一条 SQL 按流程聚合成品率 / 总花销 / 单位成品成本 / 浪费
  （成品 = `completed`；分母 = 已结束运行；花销 = `usage_events` 求和；未计价点名）；`POST /api/v1/runs/summary`（卡片面）
  与 `GET /api/v1/workflows/:id/analytics`（展开区）同源。口径章程 `docs/case-profit.md`。
- **run 事件出口**（2026-12-14）：`DAGENTS_RUN_WEBHOOK_URL` 指向 HTTP 端点时，run 终态 / 待输入 / 定时触发没起来各 POST 一条 JSON（`lib/run-events-webhook.ts`，可选 HMAC 签名，落库之后组装载荷）；`lib/awaiting-reaper.ts` 每分钟把应答窗超时的挂起收敛为 failed。控制台侧通知链挂应用壳经通配订阅收任何 run 的帧。
- **错误出口**：`DAGENTS_ERROR_WEBHOOK` 指向 HTTP 端点时，未捕获错误 POST 一条 JSON；
  未配置 = 显式 no-op。

## 4. 数据模型（核心表）

| 表 | 职责 |
|---|---|
| `agents` | 已启用 Agent（`kind` ∈ claude / openclaw；`library_meta` 人格库溯源；`availability` 读侧由 kind 推导） |
| `flows` / `flow_versions` | 工作流定义（`flow_data` JSONB = nodes/edges/viewport；`context_md` 流程级上下文；版本快照/回滚） |
| `flow_templates` | 用户保存的模板（内置模板是仓库内 JSON） |
| `runs` | 运行记录（status 九态 / `source` 触发来源 / `stop_reason` / `frozen_agents` / `models`） |
| `run_node_spans` | 节点级进度（观测投影；唯一索引 `(run_id,node_id)`） |
| `run_node_journal` | 执行决策与事件流的真相源（resume / 暖缓存 / live 回放的依据） |
| `run_checkpoints` | 断点续跑控制态（topo_hash/snapshot/awaiting） |
| `usage_events` | 成本账单真相源（append-only） |
| `flow_schedules` | 流程级 cron 调度（`next_run_at` 游标 + 上次触发结果） |
| `flow_webhooks` | 入站 Webhook（每流程一条，只存 token 的 sha-256） |
| `directories` | 项目目录注册表（运行的工作目录语境；「打开目录」也只按它的 id 解析路径） |
| `llm_providers` | HTTP Provider 配置（key AES-GCM 加密存储） |
| `audit_log` / `generator_attempts` | 审计留痕 / AI 生成埋点（目标类型含 `run`） |
| `app_settings` | 应用设置（`key` → JSONB `value`，`secret` 列存加密值）：站外通知配置、花费上限；设置页可改，环境变量兜底（2026-12-26） |

**存量表（代码已无引用，表与数据保留、不写迁移）**：`chats` / `chat_messages`（聊天面
已移除）、`daemons` / `agent_daemons` / `dispatch_tasks` / `dispatch_task_events`
（daemon 派遣模型已移除）。`runs.chat_id` / `agent_daemon_calls` 同为历史列。

**不落库**：人格库与技能库均 registry-not-database（文件系统 = 真相源：
`~/.agents/agent-library`、`~/.agents/skills`）。人格库另有 in-repo 双根：
`quickstart-library`（rank 50）与 `builtin-library`（rank 900，广场精选兜底）；见
`docs/agent-plaza.md`。

## 5. 智能体协作：三条入口，一套共用件

| 入口 | 做法 | 适合 |
|---|---|---|
| **模板中心**（流程页「从模板开始」） | 静态图：11 个通用内置（含案例模板 `case-weekly-deliverable`）+ 9 个团队剧本（`category: team`）+ 用户另存的模板；实例化时按人格名重绑（复用已启用 → 库内自动启用 → 缺失降级 LLM 节点） | 开箱即用的成熟剧本 |
| **智能体工厂** `/factory` | 圈人 + 任务 → LLM 产出协作方案（stages 引用 roster 短键）→ `compilePlanToFlow` 确定性编译 → 带反馈反复优化 | 专属协作流水线 |
| **画布** | 手画，或工具栏「一句话生成」（`flow-generator.ts`，LLM 画图 + 一轮修复） | 任意流程起稿 |
| **一句话生成**（首页工具栏 / 空态 Hero） | 说需求 → `flow-generator.ts` 生成 → 落库 → **用这句话当输入直接起跑** → 运行现场页 `/runs/:runId`（起跑被拒回画布并说明原因；「只生成，先看画布」保留旧路径） | 要结果，不要先学画图 |

共用件（2026-11-29 收敛，此前三处各写一份）：
`lib/structured-llm.ts`（结构化 LLM 调用 + 修复循环）、`lib/persona-roster.ts`（成员
解析：复用已启用 → 自动 slim 启用）、`lib/agent-kinds.ts`（kind 白名单与人格宿主策略）。
生成的协作流程末阶段标 `finalOutput`，`run.output` 是真实产出。

## 6. Console 关键模块

| 模块 | 位置 | 职责 |
|---|---|---|
| 应用壳 | `components/app-shell.tsx` + `app-nav-sidebar.tsx` + `nav.ts` | 侧栏 / ⌘K 面板 / 导航项单源；「运行」带运行中角标（`lib/use-run-activity.ts`） |
| Canvas Kit | `components/flow-canvas/` | 自研画布（kit/model/palette/registry/inspector）；替换记录见 `canvas-replacement-architecture.md` |
| 画布页装配 | `components/canvas/canvas-kit-page.tsx` | 运行输入面板/进度轮询/结果面板/未保存守卫；工具栏「定时」「Webhook」按钮在 `canvas/canvas-trigger-buttons.tsx`（配置了调度或钩子时带标记点） |
| 结果面板 | `components/canvas/canvas-results-panel.tsx` | 摘要/终端/轨迹三视图 + 产出清单 |
| 轨迹投影 + 视图 | `lib/run-trace-model.ts` + `canvas/canvas-trace-view.tsx` | 帧流/spans → 统一 `RunTraceModel`；节点泳道甘特/事件台账/Inspector |
| 工作流首页 | `components/flows-view.tsx` + `flow-card-result.tsx` + `lib/flow-card-result.ts` | 流程卡片：状态徽章 / 成品率 / 标题下「上次产出」两行预览（点进运行现场页）+「定时 · 下次 …」「Webhook」标签；摘要经 `useRunActivity` 的通配帧驱动刷新（后台触发的起跑 / 收尾看得到） |
| 运行中心 | `components/runs-view.tsx` + `runs-result-detail.tsx` + `lib/runs.ts` + `lib/use-run-activity.ts` | 跨流程运行列表：状态分组/来源/流程筛选、加载更多、行内动作（含删除已收尾的运行、页首清除已删流程的记录）；行首展开钮行内看产出（终稿 + 按节点折叠的产出清单，`GET /api/v1/runs/:id/result`，按需取、取过即缓存）；`use-run-activity` 是页面级单例 store（一个 `/runs/stats` 轮询 + 一个 WS 通配订阅，侧栏角标与运行页共用） |
| 运行现场页 | `components/run-detail.tsx` + `run-feedback.tsx` + `markdown-view.tsx` + `lib/markdown-detect.ts`（`looksLikeMarkdown`：像 Markdown 的节点产出才渲染）+ `directory-open-button.tsx`（一键打开项目目录，设置页目录行共用）+ `run-files.tsx` + `lib/run-files.ts`（运行期间改动的文件：清单、行内预览、复制路径、在文件管理器中显示）+ `lib/runs.ts`（`startRun` / `fetchRunItem` / `runPageHref` / `saveReviseNote`）+ `lib/flow-revise.ts` | `/runs/:runId`：说需求 → 直接出结果的落点。运行中直播终端 + 停止；结束后失败原因 → 终稿（按 Markdown 渲染，零依赖、不走 innerHTML）→ 产出清单 → 折叠的过程；再跑一次（暖缓存）/ 断点可续时「从这里继续」/「查看是怎么做的」回画布旁观；结果下方「对结果提意见」→ 修改同一个流程 + 暖缓存重跑，新运行页头交代改了什么。数据三条线：单行元信息、node-spans 轮询（终态判据 + 回放源）、SSE 直播 |
| 智能体工厂 | `components/agent-factory/` + `lib/agent-factory-plan.ts` | 指挥台（阵容 / 名单池 / 方案）；纯逻辑下沉 lib 并单测 |
| 模板库 | `components/flow-template-gallery.tsx` | 模板库（分类筛选含团队）/ 我的模板 |
| 设置 | `components/settings-view.tsx` | LLM Provider / CLI 运行时 / 项目目录 / 通知 / 用量与成本（含花费上限）/ 审计 / 规划中 |
| 定时对话框 | `canvas/schedule-dialog.tsx` + `lib/schedule-presets.ts` | 「重复方式」白话选择器（每天 / 每周 / 每隔 N ↔ 五字段 cron 互转的纯函数；cron 的派生视图，不是第二份状态） |
| 部署形态 | `lib/deployment.ts` | 读 `/api/cli-runtimes` 的 `deployment`（native / docker）：容器里 CLI 检测的是容器内 PATH、没有系统文件夹选择框——首启提示、「CLI 运行时」「项目目录」页据此换说法，「添加目录」走手动输入路径 |
| i18n | `src/i18n/` | 自然键方案（中文文案=key，`en/` 分模块词典，缺译回退中文） |

## 7. 测试体系

| 层 | 位置 | 说明 |
|---|---|---|
| 单测/集成 | 各包 vitest | gateway 打真库但钉 `dagents_gw_test`（不碰 dev 库）；跑前自动建库+迁移 |
| 执行态 e2e | `apps/console/tests/e2e/` | Playwright + Mock LLM Provider（端口 4010）；专用库 `dagents_e2e`；**换网关端口必须同步 `GATEWAY_URL`**（BFF 只认它）；`viewport-matrix` 覆盖 11 个真实页面（含 `/runs` 与 404 页）× 9 视口 |
| 引擎语义 | `packages/workflow/src/__tests__/executor-semantics.test.ts` | 并行部分失败/嵌套迭代/取消/截断/合并顺序等脆弱契约的钉子 |
| 适配器真机 | `scripts/real-cli-smoke.sh` | 本机/自托管 runner 手跑；`.github/workflows/real-cli.yml` nightly（缺 CLI = 如实 SKIP）；仅 claude / openclaw 两个受支持适配器 |

**开发机注意**：高负载时 jsdom 测试可能超时（已加固 testTimeout=20s）；`pnpm build`
会覆盖 `.next` 致 dev 全站 500（跑过 build 后用 `restart-gateway.sh` 恢复）。e2e 的
`next dev` 会把 `next-env.d.ts` 指向 `.next-e2e`——删路由后若 typecheck 报找不到模块，
删 `apps/console/.next-e2e/types` 让它重生成。e2e 的 `next dev` 是 webpack 模式，
`next.config.mjs` 让它的监视器忽略 `test-results/` 与 `playwright-report/`（Playwright
实时写入 trace 分块曾触发空重建 + HMR，把用例里进行中的客户端跳转冲掉）。

## 8. 专题文档索引

见 [`docs/README.md`](README.md)。架构决策记录：`superpowers/specs/`（系统架构）、
`canvas-replacement-architecture.md`（画布替换）、`AGENTS.md` 架构要点段。
