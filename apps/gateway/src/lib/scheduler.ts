/**
 * scheduler.ts —— 流程级 cron 调度器（后台工作流的定时触发，2026-11）。
 *
 * 模型：DB 游标驱动，不用进程内定时器排程。
 *   tick（默认 30s）→ 读到期的启用调度（next_run_at ≤ now）→ 对每条：
 *   ① 按 cron 推算下一次时刻；② `UPDATE … WHERE next_run_at = $expected`
 *   原子把游标推过去（认领）；③ 起跑（fire，注入）并记录结果。
 *
 * 为什么是游标不是定时器：
 *   - 重启：游标在 DB 里，重启后 tick 接着读；停机期间错过的触发**不补跑**
 *     （迟到超过 missedGrace 的到期游标只推进、记 skipped）——补跑会在启动
 *     瞬间堆出一串过时运行。
 *   - 多实例：认领的 WHERE 条件让同一条到期只被一个 ticker 拿到。
 *   - 改 cron / 停用：改的是行，认领落空即自然放弃旧游标。
 *
 * 单进程取舍：tick 之间用 `ticking` 闸防重入；起跑走 fire（缺省是进程内
 * app.request 到运行入口，见 run-trigger-fire.ts），运行门（并发闸 / 拓扑
 * 预检 / 权限预检）照常生效——429/422 如实记到 last_error，不重试不排队
 * （下一个 cron 时刻自然再来）。
 */
import { createLogger } from '@dagents/shared'
import { declareCounter } from './metrics.js'
import { nextCronRun } from './cron-schedule.js'
import {
  claimScheduleDue,
  listDueSchedules,
  recordScheduleFire,
  type FlowScheduleRow,
} from '../repositories/flow-triggers.repo.js'

const log = createLogger({ svc: 'gateway:scheduler' })

export const schedulerFiresTotal = declareCounter(
  'dagents_scheduler_fires_total',
  'Scheduled run triggers by outcome (started / skipped / failed)',
  ['outcome'],
)

/** 迟到超过这个时长的到期游标 = 停机期间错过。缺省 = 2 个 tick + 5s。 */
const DEFAULT_MISSED_GRACE_MS = 65_000
const DEFAULT_TICK_MS = 30_000

export interface SchedulerDeps {
  now?: () => Date
  listDue?: typeof listDueSchedules
  claim?: typeof claimScheduleDue
  record?: typeof recordScheduleFire
  nextRun?: (cron: string, from: Date, timezone: string) => Date | null
  /** 起跑一次，返回 runId；失败抛错（错误文案落 last_error）。 */
  fire: (schedule: FlowScheduleRow) => Promise<string>
  /** 起跑失败的通知挂点（运行门 429 / 预检 422 / 流程不存在 404）——没有
   *  run 可挂，站外事件 `schedule.failed_to_start` 在这里发出。 */
  onFireFailed?: (schedule: FlowScheduleRow, error: string) => void
  missedGraceMs?: number
}

export interface TickResult {
  /** 实际起跑数。 */
  fired: number
  /** 停机期间错过、只推进游标的数。 */
  skipped: number
  /** 起跑被运行门拒绝或异常的数。 */
  failed: number
}

export function schedulerTickMs(): number {
  const raw = Number(process.env.DAGENTS_SCHEDULER_TICK_MS)
  return Number.isFinite(raw) && raw >= 1_000 ? Math.trunc(raw) : DEFAULT_TICK_MS
}

export function createScheduler(deps: SchedulerDeps): { tick: () => Promise<TickResult> } {
  const now = deps.now ?? ((): Date => new Date())
  const listDue = deps.listDue ?? listDueSchedules
  const claim = deps.claim ?? claimScheduleDue
  const record = deps.record ?? recordScheduleFire
  const nextRun = deps.nextRun ?? nextCronRun
  const graceMs = deps.missedGraceMs ?? DEFAULT_MISSED_GRACE_MS
  let ticking = false

  async function tick(): Promise<TickResult> {
    if (ticking) return { fired: 0, skipped: 0, failed: 0 }
    ticking = true
    const result: TickResult = { fired: 0, skipped: 0, failed: 0 }
    try {
      const at = now()
      const due = await listDue(at)
      for (const schedule of due) {
        const cursor = schedule.next_run_at
        if (!cursor) continue
        // 先推游标再起跑：起跑失败也不会在下个 tick 把同一时刻再触发一次。
        const next = nextRun(schedule.cron, at, schedule.timezone)
        const claimed = await claim(schedule.id, cursor, next)
        if (!claimed) continue

        if (at.getTime() - cursor.getTime() > graceMs) {
          await record(schedule.id, {
            status: 'skipped',
            error: `停机期间错过（原定 ${cursor.toISOString()}），不补跑`,
          })
          result.skipped += 1
          schedulerFiresTotal.inc(1, { outcome: 'skipped' })
          continue
        }

        try {
          const runId = await deps.fire(schedule)
          await record(schedule.id, { status: 'started', runId })
          result.fired += 1
          schedulerFiresTotal.inc(1, { outcome: 'started' })
          log.info('scheduled run started', {
            scheduleId: schedule.id,
            flowId: schedule.flow_id,
            runId,
          })
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err)
          await record(schedule.id, { status: 'failed', error })
          result.failed += 1
          // 没起来的定时触发对无人值守的交付是一次静默漏发——经站外出口说出去
          try {
            deps.onFireFailed?.(schedule, error)
          } catch (notifyErr) {
            log.warn('notify scheduled fire failure crashed', { error: String(notifyErr) })
          }
          schedulerFiresTotal.inc(1, { outcome: 'failed' })
          log.warn('scheduled run failed to start', {
            scheduleId: schedule.id,
            flowId: schedule.flow_id,
            error,
          })
        }
      }
      return result
    } finally {
      ticking = false
    }
  }

  return { tick }
}

/**
 * 进程内 ticker：启动即 tick 一次（承接重启后的游标），之后每 tickMs 一次。
 * 定时器 unref——不阻止进程退出；停机时 stop()。
 */
export function startScheduler(
  scheduler: { tick: () => Promise<TickResult> },
  tickMs = schedulerTickMs(),
): () => void {
  const runTick = (): void => {
    void scheduler
      .tick()
      .catch((err) => log.error('scheduler tick crashed', { error: String(err) }))
  }
  runTick()
  const timer = setInterval(runTick, tickMs)
  timer.unref?.()
  return () => clearInterval(timer)
}
