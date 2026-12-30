import { Hono } from 'hono'
import { llmRoutes } from './routes/llm.js'
import { auditRoutes } from './routes/audit.js'
import { directoryRoutes } from './routes/directories.js'
import { agentsRoutes } from './routes/agents.js'
import { agentLibraryRoutes } from './routes/agent-library.js'
import { flowTemplateRoutes } from './routes/flow-templates.js'
import { flowGeneratorRoutes } from './routes/flow-generator.js'
import { agentFactoryRoutes } from './routes/agent-factory.js'
import { runCancelRoutes } from './routes/execution-cancel.js'
import { runLiveRoutes } from './routes/execution-live.js'
import { runMessageRoutes } from './routes/execution-message.js'
import { runResumeRoutes } from './routes/execution-resume.js'
// 画布试运行（R10）：POST /workflows/:id/trial + GET /runs/:runId/trial-calls
import { workflowTrialRoutes, trialCallsRoutes } from './routes/workflow-trial.js'
import { llmProviderRoutes } from './routes/llm-providers.js'
import { workflowsRoutes } from './routes/workflows.js'
// 后台工作流触发源（2026-11）：流程级 cron 调度 + 入站 Webhook
import { flowScheduleRoutes, scheduleRoutes } from './routes/schedules.js'
import { webhookRoutes, webhookIngestRoutes } from './routes/webhooks.js'
import { runsRoutes } from './routes/runs.js'
import { usageRoutes } from './routes/usage.js'
import { budgetRoutes } from './routes/budget.js'
import { runEventsRoutes } from './routes/run-events.js'
import { cliRuntimeRoutes } from './routes/cli-runtimes.js'
import { securityRoutes } from './routes/security.js'
import { skillsRoutes } from './routes/skills.js'
import { runQuery } from '@dagents/db'
import { createLogger } from '@dagents/shared'
import {
  requireAuth,
  verifyApiKey,
  bearerFromRequest,
  originAllowed,
  hostAllowed,
} from './auth.js'
import { reportErrorToSink } from './lib/error-sink.js'
import { renderMetrics } from './lib/metrics.js'

// `app` is exported separately from the `serve()` entry so tests can drive it
// via `app.request()` without binding a port. `index.ts` is the only place
// that actually listens.
export const app = new Hono()

// Liveness/readiness probe: HTTP 层活着返回 ok:true，同时探测 Postgres ——
// DB 挂掉时返回 503，避免编排器把一个所有业务路由都在 502 的实例当成健康。
app.get('/health', async (c) => {
  try {
    await runQuery('SELECT 1')
    return c.json({ ok: true, svc: 'gateway', db: 'up' })
  } catch {
    return c.json({ ok: false, svc: 'gateway', db: 'down' }, 503)
  }
})

/**
 * Liveness 探针（稳定性专项 2026-10-04）与 /health（readiness，探 DB）分离：
 * 本机单进程模式下「DB 断连」更该是「进程活着等 DB 回来」而不是「杀实例
 * 重启」——重启会丢掉全部进程内执行（AD-1 单进程红线）。编排器/脚本用
 * /livez 判进程存活，/health 判可服务性。
 */
app.get('/livez', (c) => c.json({ ok: true, svc: 'gateway' }))

/**
 * Prometheus 文本格式指标（稳定性专项 2026-10-04）：run 启动/终态计数、
 * CLI spawn 闸与 run 闸水位、run-live 缓冲截断、熔断器状态、进程基础指标。
 * 手写注册表（lib/metrics.ts），零依赖；本机 curl 可看，抓取端缺失不报错。
 */
app.get('/metrics', (c) =>
  c.body(renderMetrics(), 200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' }),
)

/**
 * Gateway auth + browser-origin middleware.
 *
 * The gateway is a local-machine service and runs open by default (no login).
 * The only optional gate is `GATEWAY_API_KEY`: when set (16+ chars), every
 * non-public route requires it as a bearer token — for operators who expose
 * the gateway beyond localhost.
 *
 * Cross-origin browser guard (ALWAYS on, even in open mode): requests that
 * carry an `Origin` must be same-origin / loopback / in GATEWAY_ALLOWED_ORIGINS.
 * Without this, any web page the operator visits could drive the whole API
 * (simple requests skip CORS preflight; 127.0.0.1 binding does not stop the
 * operator's browser). Non-browser clients send no Origin and are unaffected.
 *
 * Public routes (always reachable, auth not required):
 *   - `/health`
 *
 * NOTE: this middleware must be registered BEFORE any route that should be
 * gated (Hono runs matched handlers in registration order — a route registered
 * above this block would skip the gate entirely).
 */
app.use('*', async (c, next) => {
  const host = c.req.header('host') ?? ''
  // Host 先于 Origin：rebinding 页面的 Host 与 Origin 同名（「同源」自洽），GET 甚至不带
  // Origin——只认环回 / 私网 IP / 白名单的 Host 才挡得住（绑定地址只影响私网 IP 认不认，见 auth.ts）
  if (!hostAllowed(host)) {
    return c.json({ success: false, error: 'host rejected' }, 403)
  }
  const origin = c.req.header('origin')
  if (origin && !originAllowed(origin, host)) {
    return c.json({ success: false, error: 'cross-origin request rejected' }, 403)
  }

  if (!requireAuth()) {
    await next()
    return
  }

  // API key gate is configured. Check public routes.
  const path = new URL(c.req.url).pathname
  // `/api/v1/hooks/<token>` 是入站 Webhook 的入口：token 本身就是凭证（库内只存
  // sha-256），外部系统调用时不该再要求网关 API key——按公开路径放行。
  const isPublic =
    path === '/health' ||
    path === '/livez' ||
    path === '/metrics' ||
    path.startsWith('/api/v1/hooks/')
  if (isPublic) {
    await next()
    return
  }

  // Check API key (for programmatic access).
  const bearer = bearerFromRequest(c)
  if (verifyApiKey(bearer)) {
    await next()
    return
  }

  return c.json({ success: false, error: 'authentication required' }, 401)
})


// LLM provider proxy: dynamically forwards to the user-configured LLM provider
// based on X-LLM-Provider-Id header (or first active provider).
app.route('/api/v1/llm', llmRoutes)

// Audit log query endpoint (M6.6 / P1.4.T6): read side of the audit trail.
// The trail names actors + targets — meant for the local operator, not end users.
app.route('/api/v1/audit', auditRoutes)

/**
 * Directory CRUD API: directories list + detail + create + update + delete.
 * Parameterised raw SQL via `runQuery`.
 */
app.route('/api/v1/directories', directoryRoutes)


/**
 * Agent catalogue read API (v0.3-M9.1 / 后端契约 1): the design-aligned
 * `GET /api/v1/agents` + `GET /api/v1/agents/:id` the console's agents page +
 * agent-detail page render. Source of truth is `design/js/agents-data.js`; the
 * route maps the platform-owned `agents` table 1:1 onto that single-agent
 * object shape (id/name/kind/roles/instructions/skills/visibility/concurrency/
 * model/runtime/owner/activity[{total,ok,fail}]/status/availability/summary +
 * the design's run-context + derived fields).
 */
app.route('/api/v1/agents', agentsRoutes)


// agent-templates 已退役（2026-08-23）：预设翻译为 quickstart-library 人格，见 routes/agent-library.ts

/**
 * Agent Library (docs/agent-library.md): registry-not-database 人格库目录 +
 * instantiate（启用 = fork 成 agents 行）+ drift/reimport（上游同步三态）。
 * 与 agent-templates 相邻：同一「一键创建 Agent」UX 家族，只是真相源从
 * in-repo 静态目录换成挂载的文件系统库（如 agency-agents 的 git clone）。
 */
app.route('/api/v1/agent-library', agentLibraryRoutes)

/**
 * Flow Templates（docs/flow-templates.md）：内置（in-repo JSON）+ 用户（表）
 * 双源模板中心 —— list / from-flow（画布另存为模板）/ instantiate（persona
 * 重绑或降级 LLM 节点）/ delete（仅用户模板）。
 */
app.route('/api/v1/flow-templates', flowTemplateRoutes)

/**
 * Unified AI flow-generation pipeline (docs/product-plan.md 方案 A1): the
 * canvas GenerateFlowDialog BFF proxies this route. One prompt, one engine
 * policy (CLI-first + HTTP insurance), one validator — no second
 * implementation.（chat `@workflow` 入口已随聊天面移除，2026-11。）
 */
app.route('/api/v1/flow-generator', flowGeneratorRoutes)

/**
 * Agent Factory（docs/agent-factory.md）：圈选智能体 → LLM 协作方案 →
 * 确定性编译 FlowData（不落库，满意后由控制台走标准 workflows 创建）。
 */
app.route('/api/v1/agent-factory', agentFactoryRoutes)

/**
 * Execution cancellation (spec D5): POST /workflows/runs/:runId/cancel
 * finds the live execution in the in-process registry and aborts it.
 * 409 when nothing is running.
 */
app.route('/api/v1/workflows', runCancelRoutes)
app.route('/api/v1/workflows', runMessageRoutes)
// 运行实时终端（live attach）：GET /runs/:runId/live SSE 帧流
app.route('/api/v1/workflows', runLiveRoutes)
// 断点续跑（§6.5）：GET checkpoint / POST resume / POST answer
app.route('/api/v1/workflows', runResumeRoutes)
// 画布试运行（R10，design-sharp §3.4-④）：POST /workflows/:id/trial（fake
// llmClient 注入 + source='trial' 隔离写入口径）；trial-calls 证据端点挂
// /api/v1/runs 前缀（契约路径 GET /api/v1/runs/:runId/trial-calls）。
app.route('/api/v1/workflows', workflowTrialRoutes)
app.route('/api/v1/runs', trialCallsRoutes)

/**
 * LLM Provider CRUD API: llm provider list + detail + create + update + delete + test.
 */
app.route('/api/v1/llm-providers', llmProviderRoutes)

/**
 * Workflows CRUD API: workflow list + detail + create + update + delete.
 */
/**
 * 后台工作流触发源（docs/background-workflows.md）：
 *   - 流程级 cron 调度：GET/POST /workflows/:id/schedules、PATCH/DELETE /schedules/:id、
 *     POST /schedules/preview。游标由 lib/scheduler.ts 的 ticker 驱动起跑。
 *   - 入站 Webhook：GET/PUT/DELETE /workflows/:id/webhook 管理；POST /hooks/:token
 *     是外部系统入口（公开路径，token 即凭证）。
 * 两者起跑都经进程内 app.request() 打到下面的 POST /workflows/:id/run——与手动
 * 运行同一套门（权限预检 / 拓扑预检 / 并发闸）。先于 workflowsRoutes 挂载。
 */
// 只挂流程作用域的子路由：flowScheduleRoutes（/:id/schedules）与 webhookRoutes
// （/:id/webhook）——路径与 workflowsRoutes 的 /:id、/:id/run|layout|versions|analytics
// 不冲突。scheduleRoutes 自身的 PATCH/DELETE /:id 挂在独立前缀 /api/v1/schedules 下。
app.route('/api/v1/workflows', flowScheduleRoutes)
app.route('/api/v1/workflows', webhookRoutes)
app.route('/api/v1/schedules', scheduleRoutes)
app.route('/api/v1', webhookIngestRoutes)

app.route('/api/v1/workflows', workflowsRoutes)

/**
 * 跨 Flow 运行历史（PRD F5）：runs 按时间倒序 + 流程名 + 失败摘要。
 */
app.route('/api/v1/runs', runsRoutes)

/**
 * Usage & cost billing API (方案 D / AD-3): SQL aggregation over the
 * append-only `usage_events` table — the billing truth source written by the
 * workflow-run / dispatch terminal states. Console's Settings →
 * 用量与成本 tab reads this via its BFF proxy.
 */
app.route('/api/v1/usage', usageRoutes)
// 全局花费上限（2026-12-26 产品走查）：设置页「用量与成本」的读写面；
// 判定在 lib/run-budget.ts，运行门三处入口共用。
app.route('/api/v1/budget', budgetRoutes)
// 站外 run 事件出口的状态面与自检（案例盈利轮 R3）
app.route('/api/v1/run-events', runEventsRoutes)

/**
 * CLI Runtime detection (open-design parity): scans the gateway host's PATH
 * for installed CLI agent binaries and returns real-time install status.
 * The console's settings → CLI 运行时 tab calls this instead of showing
 * a hardcoded "未配置" for every row.
 */
app.route('/api/v1/cli-runtimes', cliRuntimeRoutes)
// 安全配置状态（两个布尔）：密钥页据此提示「可逆编码存库」/「鉴权未开启」
app.route('/api/v1/security', securityRoutes)

/**
 * Skills catalog (registry-not-database): runtime discovery of local agent
 * skills (`~/.agents/skills` + `DAGENTS_SKILL_DIRS`), the cross-client
 * convention shared by Cursor / Gemini CLI / Copilot CLI. Read-only — the
 * filesystem is the source of truth, nothing is persisted.
 */
app.route('/api/v1/skills', skillsRoutes)

// Unified error envelope — always JSON, never plain text. Hono's default 404
// and 500 handlers emit text/plain, which leaks the framework + gives callers
// nothing parseable; these wrap every error in the standard `{ success, error }`
// shape the rest of the API uses.
app.notFound((c) => c.json({ success: false, error: 'not found' }, 404))
app.onError((err, c) => {
  const log = createLogger({ svc: 'gateway:error' })
  log.error('unhandled error', { error: err.message, stack: err.stack })
  // 可选聚合出口（DAGENTS_ERROR_WEBHOOK 未配置时为显式 no-op）
  reportErrorToSink(err, 'gateway')
  return c.json({ success: false, error: 'internal server error' }, 500)
})
