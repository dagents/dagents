import { serve, type ServerType } from '@hono/node-server'
import { AppDataSource, initDb } from '@dagents/db'
import { createLogger } from '@dagents/shared'
import { startTracing } from '@dagents/shared/otel'
import { app } from './app.js'
import { wsHub } from './ws-hub.js'
import { executionRegistry } from './execution-registry.js'
import { startRetentionTimer } from './retention.js'
// 后台工作流定时触发（2026-11）：DB 游标驱动的 cron 调度器，见 lib/scheduler.ts
import { createScheduler, startScheduler, TriggerRejectedError } from './lib/scheduler.js'
import { triggerRun } from './lib/run-trigger-fire.js'
import { sweepDanglingExecutions } from './boot-sweep.js'
import { reportErrorToSink } from './lib/error-sink.js'
import { startAwaitingReaper } from './lib/awaiting-reaper.js'
import { emitScheduleFailedEvent } from './lib/run-events-webhook.js'
import { retryUntilDeadline, DB_INIT_RETRY_MS } from './lib/db-init-retry.js'
import { apiKeyMisconfiguration } from './lib/auth-config.js'

const tracing = startTracing('gateway')
const log = createLogger({ svc: 'gateway:main' })

const port = Number(process.env.GATEWAY_PORT ?? 8080)
// 默认绑定 127.0.0.1，防止网关被局域网直接访问绕过 console 代理层。
// 如需从其他设备访问（如远程开发），显式设置 GATEWAY_HOST=0.0.0.0。
const hostname = process.env.GATEWAY_HOST ?? '127.0.0.1'

// 鉴权配置先于一切（挑刺客户第 4 轮）：GATEWAY_API_KEY 设了但不足 16 字符时鉴权整体不生效——
// 与其静默敞着，不如拒绝启动并把话说明白（配置错误是用户能一眼修好的那种）。
const authMisconfig = apiKeyMisconfiguration()
if (authMisconfig) {
  log.error('refusing to start — ' + authMisconfig)
  process.exit(1)
}

// 启动期依赖重试（稳定性专项 2026-10-04）：docker compose 竞态 / 机器重启
// 顺序里 Postgres 慢半拍，网关不该当场退出等人工 restart。预算内带退避
// 重试（默认 60s），超窗仍失败才带着最后一次错误退出。
await retryUntilDeadline(() => initDb(), {
  onRetry: ({ attempt, delayMs, error }) => {
    log.warn('db init failed — retrying until deadline', {
      attempt,
      delayMs,
      budgetMs: DB_INIT_RETRY_MS(),
      error: error instanceof Error ? error.message : String(error),
    })
  },
})

/**
 * Boot sweep（execution-cancellation spec D7 / architecture AD-6）：收敛悬空
 * 执行行——2026-10-07 可恢复性地基起 runs/spans 收敛为 stopped(interrupted)、
 * checkpoint 收敛 resumable（中断可恢复，详见 boot-sweep.ts 文件头）。从
 * index.ts 内联抽出为独立模块，gateway 单测可做 DB 断言。
 */
await sweepDanglingExecutions()
// 执行轨迹保留清理（90 天默认，DAGENTS_RETENTION_DAYS 可调/关闭）
startRetentionTimer()

// 流程级 cron 调度器（docs/background-workflows.md）：启动即 tick 一次承接重启后
// 的游标（停机期间错过的缺省不补跑；调度声明 catch_up=run_once 则补跑一次，
// 重叠保护 overlap=skip 亦在调度器内），之后每 DAGENTS_SCHEDULER_TICK_MS（默认 30s）。
// DAGENTS_SCHEDULER_DISABLED=1 关闭——只想手动跑流程、或由外部调度器经
// Webhook 触发的部署用它。单网关进程假设（本机模式）。
let stopScheduler: (() => void) | undefined
if (process.env.DAGENTS_SCHEDULER_DISABLED === '1') {
  log.info('scheduler disabled by DAGENTS_SCHEDULER_DISABLED')
} else {
  stopScheduler = startScheduler(
    createScheduler({
      fire: (schedule) =>
        triggerRun({
          flowId: schedule.flow_id,
          source: 'schedule',
          input: schedule.input,
          directoryId: schedule.directory_id,
        }).then((result) => {
          if (!result.ok) {
            // 带上状态码：调度器据 402 把「花费上限已到」与真正的起跑失败分开记
            throw new TriggerRejectedError(
              result.status,
              `${result.error} (HTTP ${result.status})`,
            )
          }
          return result.runId
        }),
      // 起跑失败（运行门 429 / 预检 422 / 流程不存在 404 / 花费上限 402——后者
      // 只在首次撞上时发）：站外事件 schedule.failed_to_start —— 没人盯着时
      // 这是唯一会说出来的通道。
      onFireFailed: (schedule, error) => emitScheduleFailedEvent(schedule, error),
    }),
  )
}

// 应答窗超时的运行期收敛（lib/awaiting-reaper.ts）：挂起超过
// HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS 仍无人应答的 run 收敛为 failed 并通知——
// 此前只有「有人来应答」与「网关重启」两个收敛点，长活网关上会永远停在待输入。
const stopAwaitingReaper = startAwaitingReaper()


/**
 * Graceful shutdown（2026-09-17 补齐）：停机不再是 process.exit(0) 甩手 ——
 * ①停接新请求 ②abort 全部在跑执行（各自的 abort 路径会把终态落库，
 * CLI 子进程 SIGTERM→SIGKILL）③给执行 5s 落库预算 ④通知并关闭 WS 客户端
 * ⑤关 tracing 与连接池。超预算强退：boot sweep 下次启动兜底收敛。
 */
const SHUTDOWN_SETTLE_MS = 5_000
let shuttingDown = false

async function shutdown(signal: string, server: ServerType | undefined): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  stopScheduler?.()
  stopAwaitingReaper()
  log.warn('gateway shutting down', { signal, activeExecutions: executionRegistry.activeCount() })
  // 硬退出看门狗：优雅路径任何一步（连接排空/trace flush/池销毁）挂起
  // 也不能让进程赖着不死 —— tsx watch/编排器的强杀窗口不等人
  // （2026-09-17 e2e 中途网关死亡事故：SIGTERM 后停机链未在窗口内完成
  // 被 tsx force kill，整轮 e2e 断流）。
  const hardExit = setTimeout(() => process.exit(0), 3_000)
  hardExit.unref?.()

  // 停止接受新连接（已有 keep-alive 连接随 server.closeIdleConnections 收敛）
  try {
    server?.close()
    ;(server as unknown as { closeIdleConnections?: () => void })?.closeIdleConnections?.()
  } catch (err) {
    log.warn('http server close failed during shutdown', { error: String(err) })
  }

  // Abort 全部在跑执行，然后给它们一个落库预算（race 超时）
  const handles = executionRegistry.abortAll('gateway shutting down')
  if (handles.length > 0) {
    await Promise.race([
      Promise.allSettled(handles.map((h) => h.done)),
      new Promise((resolve) => setTimeout(resolve, SHUTDOWN_SETTLE_MS)),
    ])
  }

  wsHub.shutdown()
  // trace flush 有界竞赛（≤500ms）：未配置 OTLP 时 NodeSDK.shutdown() 会
  // 永久挂起（2026-09-17 测试工程师实测定位——此前停机恒撞 3s 看门狗，
  // 优雅路径实际从未走完）；配置了收集器也只给半秒冲刷预算，收不完
  // 丢弃 —— 停机确定性优先于遥测完整性。
  await Promise.race([
    tracing.shutdown().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 500)),
  ])
  try {
    await AppDataSource.destroy()
  } catch (err) {
    log.warn('db pool destroy error', { error: String(err) })
  }
  process.exit(0)
}

const server = serve({ fetch: app.fetch, port, hostname })
wsHub.attachToServer(server as unknown as import('node:http').Server)
console.log(`gateway on ${hostname}:${port} (ws: /ws)`)

process.on('SIGTERM', () => void shutdown('SIGTERM', server))
process.on('SIGINT', () => void shutdown('SIGINT', server))

/**
 * 进程级异常兜底（稳定性专项 2026-10-04）：后台定时器（retention /
 * sweeper）、SSE 流、fire-and-forget 链里任何一个漏接的 rejection，在新版
 * Node 默认 throw 语义下都会直接杀死网关——连带全部在跑 run 与 CLI 子进程
 *（agent-invoke 的 collect 兜底注释就是活证据）。此处收口：
 *  - unhandledRejection：记日志 + error-sink，进程继续服务（后台任务的
 *    残余状态由各自信任域兜底：执行有 boot sweep，定时器每轮独立容错）。
 *  - uncaughtException：同步栈已不可信，走受控优雅停机链（abort 执行 →
 *    落库 → 3s 硬退出看门狗），而不是让 Node 默认裸退丢掉终态。
 */
process.on('unhandledRejection', (reason) => {
  log.error('unhandled rejection (process-level guardrail)', {
    reason: reason instanceof Error ? `${reason.message}\n${reason.stack ?? ''}` : String(reason),
  })
  reportErrorToSink(reason, 'gateway')
})
process.on('uncaughtException', (err) => {
  log.error('uncaught exception (process-level guardrail) — graceful shutdown', {
    error: err.message,
    stack: err.stack,
  })
  reportErrorToSink(err, 'gateway')
  void shutdown('uncaughtException', server)
})
