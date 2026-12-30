# Console E2E Test Harness

> **Scope:** Playwright browser e2e for the user-facing surface（Workflow-First IA：`/` = Flows 工作台 + 画布编辑器；Chat 会话面 —— FAB 副驾 / `/chats/[id]` / 侧栏会话树 / `@flow` 命令 —— 2026-11 整体退役，相关 spec 已删除或改走非聊天等价路径）.
> **Coverage:** UC 用户用例套件（源自 `docs/archive/specs/2026-07-25-user-cases-gap-analysis.md`，已归档）+ 执行态套件（工作流执行契约 / 多 Agent 协作 / 边界 / UI 旅程 / 人格库 / 模板中心 / IA 冒烟 / 画布布局与直链 / 终端视图 / 可操作终端 / 续跑与轨迹 / 提交裁决 / 试运行 / 产出清单 / 智能体工厂 / 权限守卫）+ 后台工作流（全局运行页 / 画布「定时」/ 画布「Webhook」）+ 视口矩阵.
> **Status（2026-12-26 重数；2026-12-29/31 加入 33 / 34 / 35 号 spec，+16）:** 33 个编号 spec 共 **162 active** `test()`（其中 CLI-SMOKE 需 `E2E_REAL_CLI=1` 才真正运行）+ **15 fixme** + **2 skip**；另有 `viewport-matrix.spec.ts` 由 1 处循环生成 **99 个用例**（11 屏 × 9 视口）.

This directory holds the **user-case e2e suite** — true end-to-end tests that drive a real browser through the console UI. They assert what the user sees and what the HTTP contract returns, not internal code behavior. Each test maps to a numbered user case (UC-ID) in the gap analysis.

Backend integration is covered by gateway route tests (`apps/gateway/src/__tests__/`, vitest + `app.request()`) — no separate in-process backend e2e suite exists today (原 `packages/e2e` 闭链套件已于 2026-08-16 审计中删除).

---

## Table of Contents

- [Quick Start](#quick-start)
- [Prerequisites](#prerequisites)
- [Running the Suite](#running-the-suite)
- [Test Inventory](#test-inventory)
- [Writing a New Test](#writing-a-new-test)
- [Seed/Cleanup Helpers](#seedcleanup-helpers)
- [Strategy: `test.fixme` for Unimplemented Features](#strategy-testfixme-for-unimplemented-features)
- [Debugging](#debugging)
- [Maintenance](#maintenance)

---

## Quick Start

```bash
# 1. Bring up the dev stack (Postgres via infra; gateway 内聚 workflow 引擎)
cd infra && docker compose up -d && cd ..
pnpm --filter @dagents/gateway dev &

# 2. Run the full e2e suite (boots Next dev on :3000 automatically)
pnpm --filter @dagents/console test:e2e

# 3. Or run a single module
pnpm --filter @dagents/console exec playwright test tests/e2e/03-directories.spec.ts
```

---

## Prerequisites

The e2e suite needs the dev stack up（workflow 引擎内聚在 gateway，无独立服务；dispatch / daemon 舰队 2026-11 退役，Redis 依赖已废弃）:

| Service | Port | Why |
|---------|------|-----|
| Postgres | `:15432` | directories / runs / agents / flows tables |
| Gateway | `:8080` | `/api/v1/directories/*`, `/api/v1/agents/*`, `/api/v1/workflows/*` |
| Console (Next) | `:3000` | Auto-booted by Playwright's `webServer` config — no need to start manually |

### Environment variables

| Var | Default | When to override |
|-----|---------|------------------|
| `POSTGRES_URL` | `postgresql://dagents:dagents_dev@localhost:15432/dagents` | Pointing at a non-default stack |
| `E2E_GATEWAY_URL` | `http://localhost:8080` | Gateway on a different port |
| `E2E_PORT` | `3000` | Console on a different port (avoids conflicts with another Next app on :3000) |
| `E2E_MOCK_LLM_PORT` | `4010` | Mock LLM Provider 端口（执行态套件 11~15 的确定性地基，见下） |

### Mock LLM Provider（执行态套件的确定性地基）

`fixtures/mock-llm-server/server.mjs` 是一个零依赖的 OpenAI 兼容 mock（node:http，
由 playwright `webServer` 数组与 console 一起拉起）。执行态 spec 在 `beforeAll`
里 `seedMockLlmProvider(ctx)` 把 active provider 指到它 —— 此后所有 LLM/Agent/
PlatformAgent 节点的响应都可脚本化、可在 `/__control/calls` 断言（「谁收到什么
prompt / 工具是否回灌 / 循环了几轮」的协作证据），不再依赖真实 CLI/模型。

- `POST /__control/script` 设置规则（`match.systemContains/userContains/…` +
  `respond.text/toolCalls/delayMs/mode:error|malformed|hang|toolLoop`）；
- `GET /__control/calls` 调用记录、`POST /__control/reset` 清空。
- ⚠️ 套件跑完 `dispose()` 会删掉插入的 provider 行并恢复原状；**若中途强杀
  测试，dev 库可能残留 `e2e-mock-%` active 行**（此时真实 LLM 调用会指向死
  mock）—— 清理：`DELETE FROM llm_providers WHERE name LIKE 'e2e-mock-%'`。

### 专用测试库（可选，全栈隔离）

`docs/e2e-test-plan.md` §4.4 的专用库 `dagents_e2e` 已建好（本机 :15432）。
完全隔离需要 gateway 也指向它（seed.ts 只控制测试进程的直连读写）：

> ⚠️ **先迁移再起网关（2026-10-08 实弹教训）**：dev gateway 启动**不会**自动
> 迁移目标库（迁移是 `pnpm --filter @dagents/db migration:run` 的显式步骤，
> CI e2e.yml 每次直建 fresh 库故无此问题）。本地 `dagents_e2e` 若是旧快照，
> 起网关后一切 runs 查询 502/`column ... does not exist`——工作流执行类
> spec 成片挂。跑前先对目标库执行迁移；要彻底干净可整库重建：

```bash
# 连接串别写死口令：infra 的缺省口令是 dagents_dev，但本机的 POSTGRES_PASSWORD 多半在 infra/.env
# 里改过——写死会在 seed 直连时报 "password authentication failed for user dagents"，一批用例 0ms 失败、
# 隔离网关也起不来（2026-12-14 实弹）。取仓库根 .env 的 POSTGRES_URL，只把库名换成 dagents_e2e：
export E2E_PG_URL="$(grep -E '^POSTGRES_URL=' .env | cut -d= -f2-)"; export E2E_PG_URL="${E2E_PG_URL%/*}/dagents_e2e"

# 0.（建议每次全量前）迁移/重建专用库：
docker exec dagents-postgres-1 psql -U dagents -d postgres \
  -c "DROP DATABASE IF EXISTS dagents_e2e" -c "CREATE DATABASE dagents_e2e OWNER dagents"
POSTGRES_URL="$E2E_PG_URL" pnpm --filter @dagents/db migration:run

# 1. gateway 指向专用库重启（GATEWAY_PORT 可换端口并行跑）。
#    DAGENTS_HTTP_ALLOW_PRIVATE=1：HTTP 节点用例指向 Mock :4010，SSRF 守卫
#    的官方逃生门（CI e2e.yml 同款；守卫语义由 workflow 包单测钉住）。
#    DAGENTS_DISABLE_LLM_FALLBACK=1（2026-10-04）：mock error 规则钉「节点
#    失败」断言时，CLI 降级会把确定性失败变成真 claude 慢成功——关掉降级
#    保持 e2e 确定性（生产不设）。
POSTGRES_URL="$E2E_PG_URL" \
  DAGENTS_HTTP_ALLOW_PRIVATE=1 \
  DAGENTS_DISABLE_LLM_FALLBACK=1 \
  GATEWAY_PORT=8081 pnpm --filter @dagents/gateway dev &

# 2. 套件指向该 gateway + 专用库。⚠️ 换了网关端口时 GATEWAY_URL 必须同步
#    （console BFF 只认 GATEWAY_URL，默认 :8080 —— 2026-09-17 全量重跑时
#    84 例全灭即此因：E2E_GATEWAY_URL 只影响 seed 直连，BFF 路径全 502）。
#    控制台另起一个端口：3000 被 dev console 占着，3001 被 Langfuse 占着，用 3002。
POSTGRES_URL="$E2E_PG_URL" \
  GATEWAY_URL=http://127.0.0.1:8081 \
  E2E_GATEWAY_URL=http://127.0.0.1:8081 \
  E2E_PORT=3002 pnpm --filter @dagents/console test:e2e
```

不重启 gateway 时套件退化为 dev 库 + 全套 seed/cleanup（默认路径，已稳定）。
CI（`.github/workflows/e2e.yml`）用 fresh Postgres 服务容器直建 `dagents_e2e`。

### Auth posture

Login was removed — the stack runs **auth-free** by design (本机模式). No login bootstrap is needed for e2e.

---

## Running the Suite

```bash
# Full suite (all 29 spec files, serial — workers:1 in config)
pnpm --filter @dagents/console test:e2e

# Single spec file
pnpm --filter @dagents/console exec playwright test tests/e2e/01-flows-home.spec.ts

# Single UC (by test name substring)
pnpm --filter @dagents/console exec playwright test -g "UC-DIR-04"

# With UI mode (interactive watcher — recommended when writing new tests)
pnpm --filter @dagents/console exec playwright test --ui

# Headed mode (watch the browser)
pnpm --filter @dagents/console exec playwright test --headed

# Generate HTML report
pnpm --filter @dagents/console exec playwright test --reporter=html
```

The config is at [`../playwright.config.ts`](../playwright.config.ts):
- `fullyParallel: false`, `workers: 1` — serial execution (the suite shares the dev-stack DB).
- `trace: 'retain-on-failure'` locally, `'on-first-retry'` on CI.
- `webServer.reuseExistingServer: true` — attach to an already-running `next dev` instead of booting a second one.

---

## Test Inventory

34 spec files（33 个编号 spec + viewport-matrix；31 号为 2026-12-26「说需求 → 直接出结果」，33 / 34 / 35 号为 2026-12-29/31 产品经理走查三轮的回归钉；02 / 09 / 13 号随 Chat 会话面、06 号随 daemon 舰队 2026-11 退役删除；18 号原是 2026-08-30 随 `/runs` 页删除而退役的运行历史 spec，2026-11 全局运行页回归后复用为 `18-runs-page`；24/26 各有两个 spec 重号）。计数为 `test()` / `test.fixme()` / `test.skip()` 字面出现次数（2026-11-29 grep 核实；2026-11 协作入口收敛：广场「团队场景」tab 两个用例退役、模板画廊改双 tab + 分类筛选、空态 Hero 四入口接线与智能体工厂 UI 外壳补位；同月 Chat 会话面退役：01 改名 `01-flows-home`、03 改为经设置页「项目目录」tab、08 去会话树补主导航 / ⌘K 用例、15 删 UI-04 改 UI-05 走画布旁观、19 删 IA-02；同日第二批（daemon 舰队 / 浏览器终端 / 未验证 CLI 适配器退役）：06 删除、15 删 UI-08（daemon 注册）、04 补 UC-AGT-02b（存量旧 kind 行）、07 补 UC-SET-CLI、视口矩阵改为 10 个真实页面）。

| File | Module | IDs | Active | Fixme | Skip |
|------|--------|-----|--------|-------|------|
| [`01-flows-home.spec.ts`](01-flows-home.spec.ts) | Flows 工作台主页（Workflow-First IA；UC 编号沿用归档 gap-analysis 原编号） | UC-CHAT-01 / 01b | 2 | 0 | 0 |
| [`03-directories.spec.ts`](03-directories.spec.ts) | Directories（API 契约 + 设置页「项目目录」tab 的列表 / 添加（选择框 + 手动输入路径）/ 改名 / 删除确认；一键打开：`openers` 信封、`/:id/open` 的 404 / 415 / 410、每行的打开菜单——打开器清单与打开动作走路由桩，CI 上没有桌面；2026-12-29：一句话生成 / 运行对话框里的「添加目录」） | UC-DIR-01~04、06~07（含 02b 手动输入路径；07 = 对话框里就地添加目录：选择框路由桩 + unavailable 转手动输入） | 15 | 1 | 0 |
| [`04-agents.spec.ts`](04-agents.spec.ts) | Agents (`/agents`, `/agents/{id}`；UC-AGT-02b = 存量旧 kind 行的中性「不支持的类型」chip) | UC-AGT-01~03 | 3 | 2 | 0 |
| [`05-agentflows.spec.ts`](05-agentflows.spec.ts) | Flows 列表 + 画布错误态（`/flows` = `/` 别名） | UC-FLW-01~07 | 4 | 5 | 0 |
| [`07-settings.spec.ts`](07-settings.spec.ts) | Settings (`/settings`；UC-SET-CLI = CLI 运行时表只剩 claude / openclaw 两行；UC-SET-BUDGET = 花费上限可读可存、超限横幅) | UC-SET-01~05 + CLI + BUDGET | 6 | 0 | 0 |
| [`08-sidebar-nav.spec.ts`](08-sidebar-nav.spec.ts) | 主导航（一级入口 / 折叠 / aria-current；终端 / 守护进程入口已下线）+ ⌘K 入口 + 设置页脚（无会话树） | UC-NAV-01~07 | 7 | 0 | 0 |
| [`10-workflow-engine.spec.ts`](10-workflow-engine.spec.ts) | Workflow CRUD API 契约 | UC-WF-01~12 | 5 | 7 | 0 |
| [`11-workflow-execution.spec.ts`](11-workflow-execution.spec.ts) | 工作流执行契约（Tier A：WF/OB） | WF-01~13, OB-01~06 | 16 | 0 | 0 |
| [`12-multi-agent.spec.ts`](12-multi-agent.spec.ts) | 多 Agent 协作专项（核心） | MA-01~18 + 冒烟锚 | 16 | 0 | 0 |
| [`14-workflow-edge.spec.ts`](14-workflow-edge.spec.ts) | 失败与边界（Tier D） | ED-01~07 + CLI-SMOKE | 7 | 0 | 2 |
| [`15-flows-ui-journey.spec.ts`](15-flows-ui-journey.spec.ts) | 浏览器 UI 旅程（Tier C） | UI-01/02/05 | 3 | 0 | 0 |
| [`16-agent-library.spec.ts`](16-agent-library.spec.ts) | Agent 人格库（浏览/启用/漂移） | — | 4 | 0 | 0 |
| [`17-flow-templates.spec.ts`](17-flow-templates.spec.ts) | 流程模板中心（模板库含团队分类 / 我的） | — | 6 | 0 | 0 |
| [`18-runs-page.spec.ts`](18-runs-page.spec.ts) | 全局运行页 `/runs`（行渲染 / 分组与来源筛选 / 侧栏高亮与进行中角标 / 通配帧实时刷新 / 行内看产出 / 删除运行记录 / 清除已删流程的记录 / 「加载更多」翻页；2026-11 后台工作流，编号复用） | RN-01~08 | 8 | 0 | 0 |
| [`19-workflow-first-ia.spec.ts`](19-workflow-first-ia.spec.ts) | Workflow-First IA 冒烟（含零 Flow Hero 四入口接线） | IA-01/03/05 | 3 | 0 | 0 |
| [`20-canvas-layout-autosave.spec.ts`](20-canvas-layout-autosave.spec.ts) | 画布布局自动保存（CDP 真实拖拽） | CV-LAY-01~03 | 2 | 0 | 0 |
| [`21-canvas-direct-url.spec.ts`](21-canvas-direct-url.spec.ts) | 画布直链 / 旁观渲染 | CV-01~02 | 2 | 0 | 0 |
| [`22-run-terminal-view.spec.ts`](22-run-terminal-view.spec.ts) | 运行终端视图（全量事件流） | RT-01~03 | 2 | 0 | 0 |
| [`23-operable-terminal.spec.ts`](23-operable-terminal.spec.ts) | 可操作终端（重跑/插话/stdin） | OT-01~04 | 4 | 0 | 0 |
| [`24-run-resume.spec.ts`](24-run-resume.spec.ts) | 断点续跑（失败 resume / 拓扑护栏 / HumanInput 持久挂起） | RM-01~03 | 3 | 0 | 0 |
| [`24-run-trace-view.spec.ts`](24-run-trace-view.spec.ts) | 运行结果「轨迹」视图（泳道时间线 / 事件台账 / Inspector） | TC-01~04 | 4 | 0 | 0 |
| [`25-agent-verdict.spec.ts`](25-agent-verdict.spec.ts) | 结构化提交裁决（R5） | AC-R5-1/4/5/6 | 2 | 0 | 0 |
| [`26-canvas-trial-run.spec.ts`](26-canvas-trial-run.spec.ts) | 画布试运行隔离口径（R10，直连网关 API） | AC-R10-1/3~7 | 3 | 0 | 0 |
| [`26-run-deliverables.spec.ts`](26-run-deliverables.spec.ts) | 渐进产物与失败抢救（R6） | DL-01~04 | 4 | 0 | 0 |
| [`27-agent-factory.spec.ts`](27-agent-factory.spec.ts) | 智能体工厂 UI 外壳（`/factory`：侧栏可达 / 名单池 / 点选 / 阵容记忆 / 生成闸门） | AF-01~05 | 5 | 0 | 0 |
| [`28-permission-guard.spec.ts`](28-permission-guard.spec.ts) | 声明式权限闭环（R4） | PG-01~03 | 3 | 0 | 0 |
| [`29-schedule.spec.ts`](29-schedule.spec.ts) | 画布「定时」对话框（cron 内联校验与预览 / 新建 → 停用清游标 → 删除 / 交付策略真库往返与清单行标签 / cron 机器码人话 / 卡片「上次没起来」深链开对话框 / 手机视口两个对话框可用；2026-11 后台工作流） | SC-01~06 | 6 | 0 | 0 |
| [`30-webhook.spec.ts`](30-webhook.spec.ts) | 画布「Webhook」对话框（启用揭示地址 → 直打网关入口 202 → `/runs` 来源 Webhook；轮换 / 停用 409 / 幂等重放 / `?dialog=webhook` 深链直接打开） | WB-01~04 | 4 | 0 | 0 |
| [`31-say-and-get-result.spec.ts`](31-say-and-get-result.spec.ts) | 说需求 → 直接出结果（一句话生成 → 自动起跑 → 运行现场页 `/runs/:runId`；起跑被拒回画布并说明原因；只生成不跑；运行中 / 失败 / 找不到三种形态；再跑一次。生成这一步走路由桩，落库 / 起跑 / 现场页全是真的）；对结果提意见走**真实**的网关修改管线（模型由 Mock LLM 脚本顶替，请求经 `route.continue` 注入 `selectedChatModel` 绕开本机 CLI）：版本快照可回滚 + 暖缓存重跑 + 新运行页头交代）；首页卡片以结果为中心（上次产出预览点进现场页；定时标签挂上 / 摘下）；页头的项目目录名 + 打开目录菜单（路由桩，只传目录 id；目录登记已注销时如实说明）；运行期间改动的文件（真临时目录 + 真网关：时段内写入的 md 列出并渲染，时段外的读不到）；挂起等输入在现场页直接应答（真网关：零模型流程挂起 → 问题与选项在本页 → 续跑到已完成；2026-12-28；2026-12-29 选项摆成卡片 + 输入框始终在场，节点没给选项时按需生成推荐回答——引擎钉在 Mock Provider，真网关生成并存 checkpoint、点一条填入可改） | SR-01~12 | 12 | 0 | 0 |
| [`32-canvas-viewport-fit.spec.ts`](32-canvas-viewport-fit.spec.ts) | 画布视口自愈（保存的视口里一个节点都看不到 → 首屏 fitView；有节点 → 原样还原且不回写） | VF-01~02 | 2 | 0 | 0 |
| [`33-short-paths.spec.ts`](33-short-paths.spec.ts) | 路径缩短与信息可见（产品经理走查第 1 轮，2026-12-29；全部零模型）：首页起跑被运行门拒绝——对话框提交前就预检、横幅说清是什么 / 怎么修 / 哪个节点、「去画布修」直达那个节点的检查器（`?node=` 用过即清）；挂起等输入的流程在首页卡片出「有运行在等你应答」直达应答框；失败的运行在现场页说出出错节点 + 人话结论、直达检查器；画布旁观页头有「运行现场页」；首页卡片的定时 / Webhook 标签可点直达对话框 | PP-01~05 | 5 | 0 | 0 |
| [`viewport-matrix.spec.ts`](viewport-matrix.spec.ts) | 视口矩阵（1 处循环生成；2026-11 改为 11 个真实页面，见下表） | 11 屏 × 9 视口 | 99* | 0 | 0 |
| [`34-pm-round2.spec.ts`](34-pm-round2.spec.ts) | 产品经理走查第 2 轮的回归钉（2026-12-31）：模型就绪判定读对信封（配了 Provider 首页不出「未配置」横幅，停用则回来）；Agent 详情页「使用它的流程」可点去画布；审计日志删流程的行显示名字 + 「动作类型 · 删除」只剩删除类 + 精确动作候选；工厂预设点击早于名单池加载也会自动套用 | PM2-01~04 | 4 | 0 | 0 |
| [`35-pm-round3.spec.ts`](35-pm-round3.spec.ts) | 产品经理走查第 3 轮（收口轮）的回归钉（2026-12-31；全部零模型）：没有模型时「一句话生成」提交前就预警、失败态的人话与「去设置」送达（信封 → 界面；BFF 透传 stage 由 `route.test.ts` 钉）；Provider 空态不再说「不配置也能跑」；手机上深链进设置选中的 tab 自动滚进视野；「CLI 运行时」页就地给安装命令 + 指南、首启横幅「去设置」落到这一页；试运行撞上没预供答案的 HumanInput 收尾为「已停止」且标记条说清为什么停；花费到上限被拒横幅只说一遍（网关原文折在「技术细节」）；模板确认框「去设置」后回首页直接重开 | PM3-01~07 | 7 | 0 | 0 |
| **Total** | | | **195 + 99\* = 294** | **15** | **2** |

> **Note:** `viewport-matrix.spec.ts` 的 99 个用例由 `for (viewport) × for (screen)` 循环从单一 `test()` 调用点生成（无水平滚动契约），上表按生成后的运行时数量计。`14-workflow-edge` 的 2 个 skip：ED-07b（LLM 挂起超时无法确定性 e2e）与 CLI-SMOKE 门（`E2E_REAL_CLI=1` 才放行其后的真实 CLI 冒烟用例）。

#### 视口矩阵的 11 屏

2026-11：daemon 舰队 / 浏览器终端退役同批，矩阵从「5 个已不存在的路由反复量 404 页」改为 10 个真实页面 —— 应用现有的全部 8 个路由（画布 / Agent 详情 / 编辑跑在 `beforeAll` 种下的 flow + agent 上）+ 可深链的 Agent 广场页面态 + 404 页本身（一条显式未知路由）。同月后台工作流落地后加第 11 屏 `/runs`（全局运行页；`beforeAll` 另插一条已完成的 run，量的才是最宽的行形态，<760px 时表格堆叠成卡片行）。矩阵因此依赖运行中的 e2e 栈。加一屏 = 往 `SCREENS` 追加一行（路径可带 `:flowId` / `:agentId` 占位符）。

| # | Screen | Route | 说明 |
|---|--------|-------|------|
| 1 | Flows 工作台 | `/` | |
| 2 | 全局运行页 | `/runs` | seeded run（2026-11 后台工作流） |
| 3 | 画布编辑器 | `/workflows/:flowId/canvas` | seeded flow（start → directReply） |
| 4 | 我的 Agents | `/agents` | |
| 5 | Agent 广场 | `/agents?tab=plaza` | 深链 page state |
| 6 | Agent 详情 | `/agents/:agentId` | seeded agent |
| 7 | 编辑 Agent | `/agents/:agentId/edit` | seeded agent |
| 8 | 智能体工厂 | `/factory` | |
| 9 | 技能库 | `/skills` | |
| 10 | 设置 | `/settings` | |
| 11 | 404 页 | `/not-a-real-route` | `app/not-found.tsx` |

### Status legend

- **Active** = `test(...)` — assertions run against the current implementation. Should pass on a healthy dev stack.
- **Fixme** = `test.fixme(...)` — the feature is unimplemented (or partially implemented). The body drafts the expected assertions so activation is mechanical when the feature lands. Fixme tests are skipped by Playwright and reported as "skipped" in the output.

---

## Writing a New Test

### 1. Identify the UC

Find the user case in `docs/archive/specs/2026-07-25-user-cases-gap-analysis.md`（已归档，快照不再更新）. Note its UC-ID (e.g. `UC-CHAT-09`) and status (✅ / ⚠️ / ❌).

### 2. Pick the file

Add to the spec file whose UC range covers your case. Use the table above. If the case belongs to a new module, create a new numbered file.

### 3. Follow the pattern

```typescript
import { test, expect } from '@playwright/test'
import { createSeedContext, seedFlow } from './helpers/seed'
import { linearFlow, directReplyNode } from './helpers/flow-builder'

test.describe('Module name (UC-XXX-NN ~ MM)', () => {
  let ctx: Awaited<ReturnType<typeof createSeedContext>>
  let flowId: string

  test.beforeAll(async ({ request }) => {
    ctx = await createSeedContext()
    flowId = await seedFlow(ctx, request, {
      name: 'My test flow',
      flowData: linearFlow([directReplyNode('reply', { text: 'done' })]),
    })
  })

  test.afterAll(async () => {
    await ctx?.dispose()
  })

  test('UC-XXX-NN: short description', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('.flow-card').filter({ hasText: 'My test flow' })).toBeVisible()
  })

  // For unimplemented features:
  test.fixme('UC-XXX-MM: unimplemented thing', async ({ page }) => {
    // Gap: explain what's missing and why (reference gap-analysis §N)
    // Draft the expected assertions so activation is mechanical.
    await page.goto('/')
    await expect(page.locator('.some-future-selector')).toBeVisible()
  })
})
```

### 4. Selector strategy

Prefer semantic locators in this order:

1. `getByRole('button' | 'tab' | 'heading' | 'link' | 'alertdialog', { name: ... })` — survives CSS refactors.
2. `getByLabel('visible label')` — for inputs with associated labels.
3. `getByPlaceholder('...')` — for inputs without labels.
4. `getByText('visible text')` — for non-interactive text content.
5. `page.locator('.css-class')` — last resort, for elements without good ARIA. Verify the class exists by reading the component source first.

### 5. Verify

```bash
# Typecheck
pnpm --filter @dagents/console exec tsc --noEmit

# Run your new test
pnpm --filter @dagents/console exec playwright test tests/e2e/your-file.spec.ts
```

---

## Seed/Cleanup Helpers

All shared seed/cleanup logic lives in [`helpers/seed.ts`](helpers/seed.ts);
DAG 构造辅助（`node`/`edge`/`linearFlow`/`parallelFlow` + 各节点类型快捷构造，
平铺 `data.<field>` 形态）在 [`helpers/flow-builder.ts`](helpers/flow-builder.ts)。

### API

| Function | Returns | Purpose |
|----------|---------|---------|
| `createSeedContext()` | `SeedContext` | Initialize `@dagents/db`, return a context tracking seeded IDs |
| `seedDirectory(ctx, opts?)` | `directoryId: string` | Insert a `directories` row |
| `seedAgent(ctx, opts?)` | `agentId: string` | 直接插 `agents` 行（gateway `insertAgent` 同列集，各带一条 `workspaces` 行）；`opts.kind` 可传已退役 kind 造存量行 |
| `seedMockLlmProvider(ctx)` | `providerId` | 把 active LLM provider 切到本地 mock（4010），dispose 恢复 |
| `seedFlow(ctx, request, opts)` | `flowId: string` | 经 `POST /api/workflows` 建 flow（真实创建路径） |
| `seedPlatformAgent(ctx, opts)` | `agentId` | 直接插 `agents` 行（PlatformAgent 节点的 fetcher 数据源） |
| `setMockLlmScript(script)` / `resetMockLlm()` / `mockLlmCalls()` | — | Mock LLM 的编排/取证三件套 |
| `ctx.dispose()` | `Promise<void>` | Delete all seeded rows in FK-safe order |

### Design notes

- **Dynamic import of `@dagents/db`:** `@dagents/db` is not a declared console dependency (the console app itself never touches the DB layer — only the gateway does). The helpers dynamically import it inside `createSeedContext()` so the console's build graph stays clean.
- **`POSTGRES_URL` must be set before the dynamic import:** `AppDataSource` captures the env at module-construction time. `createSeedContext()` sets it on `process.env` *before* `await import('@dagents/db')`.
- **Cleanup is idempotent:** `dispose()` uses `DELETE ... WHERE id = ANY($1::uuid[])` on each tracked ID array. Empty arrays are skipped. Safe to call multiple times.
- **FK-safe order:** spans → runs → flows → agents → workspaces → llm_providers → directories.

### When to seed via API vs. DB

- **Via API (`seedFlow` via `POST /api/workflows`):** when the seed exercises a real production path that the test depends on.
- **Via DB (`seedDirectory` / `seedAgent` / `seedPlatformAgent` use `runQuery` directly):** when no API exists for the row, or when the test needs exact field values the API would not accept (e.g. `seedAgent` with a retired kind — the create API rejects it with 400, but stored rows from before the 2026-11 adapter clean-up still exist).

---

## Strategy: `test.fixme` for Unimplemented Features

The gap analysis identifies **22 fully unimplemented** and **22 partially implemented** user cases out of 67. Rather than skip these, the suite uses `test.fixme(...)` with:

1. **A comment explaining the gap** — references the gap-analysis section and the specific missing piece.
2. **A drafted body** with the expected selectors and assertions — so when the feature lands, removing `.fixme` activates a real test mechanically.

### Why `test.fixme` (not `test.skip`)

- `test.fixme` reports as "skipped" in the output but is **visible in the test file** — a future implementer sees the draft and knows what to assert.
- `test.skip` is conditional and easy to miss; `test.fixme` is unconditional and loud in the report.
- Playwright's `--forbid-only` + CI config doesn't fail on `fixme`, so the suite stays green.

### When to activate a fixme

When the feature lands:

1. Read the fixme body and the gap-analysis row it references.
2. Verify the drafted selectors still match the new implementation (read the component source).
3. Remove `.fixme` — the body becomes a real `test(...)`.
4. Run the test against the dev stack to confirm it passes.

### Known stale gap-analysis notes

During spec writing, several subagents found that the gap analysis (written 2026-07-25) was **already stale** for a few cases — the code had advanced beyond what the analysis recorded. The specs handle this by writing **real `test()` for the working part** and a `test.fixme` only for the genuinely missing piece, with a comment noting the gap-analysis note is outdated.

2026-11：此前列在这里的过期条目（UC-CHAT-02 / 03、UC-NAV-05 / 08、UC-TRG-02 ~ 04）全部属于 Chat 会话面，已随会话面退役一并删除；归档的 gap-analysis 不再更新。

---

## Debugging

### Trace viewer

Failed local runs write a trace (config: `trace: 'retain-on-failure'`):

```bash
pnpm --filter @dagents/console exec playwright show-trace test-results/<spec>/.playwright-traces/trace.zip
```

### Screenshots

Failed tests automatically capture a screenshot. Find it under `test-results/<spec>/test-failed-1.png`.

### Console logs

```typescript
test('debug a page', async ({ page }) => {
  page.on('console', msg => console.log('BROWSER:', msg.text()))
  page.on('pageerror', err => console.log('PAGE ERROR:', err.message))
  await page.goto('/')
})
```

### Slow motion

```bash
pnpm --filter @dagents/console exec playwright test --headed --workers=1
```

### Common failures

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| `net::ERR_CONNECTION_REFUSED` on `/api/*` | Gateway (:8080) not running | `pnpm --filter @dagents/gateway dev &` |
| `ECONNREFUSED 127.0.0.1:15432` | Postgres not up | `cd infra && docker compose up -d postgres` |
| 401 on `/api/*` | SSO gated on dev stack | Run against an SSO-gated-off stack |
| 502/503 on `/api/flows/*` | Gateway 的 workflow 执行入口异常 | Check gateway logs（引擎已内聚在 gateway，无独立服务） |
| Timeout on `goto('/')` | Console dev server failed to boot | Check `next dev` logs; try `E2E_PORT=3001` to avoid :3000 conflicts |

---

## Maintenance

### When the gap analysis changes

The gap analysis at `docs/archive/specs/2026-07-25-user-cases-gap-analysis.md`（已归档；写作时为 UC 定义的真相源）. If a fixme is activated or UC coverage changes:

1. **UC status changes (⚠️ → ✅):** find the corresponding `test.fixme` in the spec file, remove `.fixme`, verify the body assertions still match the implementation, run the test.
2. **New UC added:** add a new `test(...)` or `test.fixme(...)` to the relevant spec file. Update the Test Inventory table in this README.
3. **UC removed:** delete the corresponding test. Update the Test Inventory table.

### When selectors change

The specs prefer semantic locators (`getByRole`, `getByLabel`) precisely because CSS class names change. When a component refactor breaks a CSS-class selector:

1. Read the new component source.
2. Update the selector to a semantic locator if possible, or to the new class name.
3. Run the affected spec to confirm.

### When the dev stack changes

If the docker-compose port mappings change (e.g. Postgres moves from :15432 to :5432), update:

1. `helpers/seed.ts` — `E2E_POSTGRES_URL` default.
2. This README — Prerequisites table.
3. `playwright.config.ts` — if the console port changes.

### Adding a new module

1. Create `NN-module-name.spec.ts` with the next number.
2. Add the file header docblock (module, UC range, status, prerequisites).
3. Add `beforeAll`/`afterAll` with seed/cleanup.
4. Write one `test()` or `test.fixme()` per UC.
5. Update the Test Inventory table in this README.
6. Run `pnpm --filter @dagents/console exec tsc --noEmit` to verify.

### Relationship to other test suites

| Suite | Location | Scope | When to use |
|-------|----------|-------|-------------|
| **Playwright user-case e2e** (this) | `apps/console/tests/e2e/` | Browser-driven UI + HTTP contract | Verifying user-visible behavior per UC |
| Console unit tests | `apps/console/src/**/__tests__/` | vitest, isolated component/lib tests | Verifying component logic in isolation |
| Gateway route tests | `apps/gateway/src/__tests__/` | vitest + `app.request()` | Verifying gateway HTTP contract |

The Playwright suite is the **top of the testing pyramid** — it should remain small and focused on user cases. Push detailed assertions down to the unit suites when a Playwright test grows beyond ~50 lines of assertions.
