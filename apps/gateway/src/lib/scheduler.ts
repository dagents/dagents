/**
 * scheduler.ts —— 流程级 cron 调度器（后台工作流的定时触发，2026-11）。
 *
 * 模型：DB 游标驱动，不用进程内定时器排程。
 *   tick（默认 30s）→ 读到期的启用调度（next_run_at ≤ now）→ 对每条：
 *   ① 按 cron 推算下一次时刻；② `UPDATE … WHERE next_run_at = $expected`
 *   原子把游标推过去（认领）；③ 起跑（fire，注入）并记录结果。
 *
 * 为什么是游标不是定时器：
 *   - 重启：游标在 DB 里，重启后 tick 接着读。停机期间错过的触发缺省**不补跑**
 *     （迟到超过 missedGrace 的到期游标只推进、记 skipped）；调度声明
 *     `catch_up=run_once` 时在恢复后补跑**一次**（7 天内；游标从「现在」
 *     推进，中间错过的若干时刻合并成这一次，不会堆出一串过时运行）。
 *   - 重叠保护（`overlap=skip`，缺省）：上一轮运行仍在进行（含等待输入）
 *     则本次只推进游标、记 skipped_overlap——周期交付里并行重复交付只是双倍烧钱。
 *   - 多实例：认领的 WHERE 条件让同一条到期只被一个 ticker 拿到。
 *   - 改 cron / 停用：改的是行，认领落空即自然放弃旧游标。
 *   - 花费上限（2026-12-26，lib/run-budget.ts）：起跑被入口以 402 拒绝时记
 *     skipped_budget——没起跑但不是故障，窗口重置后自然恢复；站外通知只在
 *     这条调度首次撞上上限时发一次（此后每个 tick 都会撞，逐次发等于刷屏）。
 *
 * 单进程取舍：tick 之间用 `ticking` 闸防重入；起跑走 fire（缺省是进程内
 * app.request 到运行入口，见 run-trigger-fire.ts），运行门（并发闸 / 花费
 * 上限 / 拓扑预检 / 权限预检）照常生效——429/422 如实记到 last_error，
 * 不重试不排队（下一个 cron 时刻自然再来）。
 */
import { createLogger } from '@dagents/shared'
import { declareCounter } from './metrics.js'
import { nextCronRun } from './cron-schedule.js'
import {
  claimScheduleDue,
  isRunInProgress,
  listDueSchedules,
  recordScheduleFire,
  type FlowScheduleRow,
} from '../repositories/flow-triggers.repo.js'

const log = createLogger({ svc: 'gateway:scheduler' })

export const schedulerFiresTotal = declareCounter(
  'dagents_scheduler_fires_total',
  'Scheduled run triggers by outcome (started / catch_up / skipped / failed)',
  ['outcome'],
)

/** 迟到超过这个时长的到期游标 = 停机期间错过。缺省 = 2 个 tick + 5s。 */
const DEFAULT_MISSED_GRACE_MS = 65_000
const DEFAULT_TICK_MS = 30_000
/**
 * 补跑的最大迟到时长（案例盈利轮 R4）：电脑休眠 / 网关停机错过的那次，在恢复
 * 后 7 天内还值得补跑一次；再久远的「补跑」对按周期交付已经没有意义（流程
 * 算的本来就是当下的状态），按错过处理。
 */
export const CATCH_UP_MAX_LATE_MS = 7 * 24 * 3_600_000

export interface SchedulerDeps {
  now?: () => Date
  listDue?: typeof listDueSchedules
  claim?: typeof claimScheduleDue
  record?: typeof recordScheduleFire
  nextRun?: (cron: string, from: Date, timezone: string) => Date | null
  /** 起跑一次，返回 runId；失败抛错（错误文案落 last_error）。`meta.catchUp`
   *  标记这次是补跑（scheduledFor = 原定触发时刻）。 */
  fire: (schedule: FlowScheduleRow, meta: FireMeta) => Promise<string>
  /** 一个 run 是否仍在进行（重叠保护的判据）；缺省查 runs 表。 */
  isRunActive?: (runId: string) => Promise<boolean>
  /** 补跑的最大迟到时长；缺省 7 天。 */
  catchUpMaxLateMs?: number
  /** 起跑失败的通知挂点（运行门 429 / 预检 422 / 流程不存在 404）——没有
   *  run 可挂，站外事件 `schedule.failed_to_start` 在这里发出。 */
  onFireFailed?: (schedule: FlowScheduleRow, error: string) => void
  missedGraceMs?: number
}

/**
 * 起跑被运行入口拒绝（非 2xx）。`status` 是入口回的状态码：402 = 花费上限
 * 已到（lib/run-budget.ts）——那是刹车不是故障，调度器单独记 skipped_budget。
 */
export class TriggerRejectedError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'TriggerRejectedError'
  }
}

export interface FireMeta {
  catchUp: boolean
  /** 原定触发时刻（准点触发时 = 游标本身）。 */
  scheduledFor: Date
}

export interface TickResult {
  /** 实际起跑数。 */
  fired: number
  /** 其中补跑的数（策略 catch_up=run_once 的调度在恢复后补的那一次）。 */
  catchUp: number
  /** 到期但没起跑、只推进游标的数（停机期间错过 / 重叠保护）。 */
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
  const isRunActive = deps.isRunActive ?? isRunInProgress
  const catchUpMaxLateMs = deps.catchUpMaxLateMs ?? CATCH_UP_MAX_LATE_MS
  let ticking = false

  async function tick(): Promise<TickResult> {
    if (ticking) return { fired: 0, catchUp: 0, skipped: 0, failed: 0 }
    ticking = true
    const result: TickResult = { fired: 0, catchUp: 0, skipped: 0, failed: 0 }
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

        // 重叠保护（案例盈利轮 R4）：上一轮还在跑（含等待输入）就不叠一轮——
        // 周期交付里并行重复交付没有意义，只会双倍烧钱并堆到撞全局并发闸。
        // 准点触发与补跑一视同仁；last_run_id 始终指向最近一次真正起跑的 run。
        if (schedule.overlap !== 'allow' && schedule.last_run_id) {
          const active = await isRunActive(schedule.last_run_id)
          if (active) {
            // 与「停机期间错过」的 skipped 分开记：对交付者是两种不同的处置——
            // 前者去看上一轮为什么没完，后者去开补跑。
            await record(schedule.id, {
              status: 'skipped_overlap',
              error: `上一轮运行 ${schedule.last_run_id.slice(0, 8)} 仍在进行，本次跳过`,
            })
            result.skipped += 1
            schedulerFiresTotal.inc(1, { outcome: 'skipped' })
            log.info('scheduled run skipped: previous run still in progress', {
              scheduleId: schedule.id,
              flowId: schedule.flow_id,
              previousRunId: schedule.last_run_id,
            })
            continue
          }
        }

        const lateMs = at.getTime() - cursor.getTime()
        // 错过的触发（迟到超过宽限窗 = 电脑休眠 / 网关停机期间）：策略决定补不补。
        // 补跑至多一次——游标已在认领时推到「从现在算的下一次」，中间错过的
        // 若干个时刻合并成这一次，不会在恢复瞬间堆出一串过时运行。
        const catchUp = lateMs > graceMs
        if (catchUp && !(schedule.catch_up === 'run_once' && lateMs <= catchUpMaxLateMs)) {
          await record(schedule.id, {
            status: 'skipped',
            error: `停机期间错过（原定 ${cursor.toISOString()}），不补跑`,
          })
          result.skipped += 1
          schedulerFiresTotal.inc(1, { outcome: 'skipped' })
          continue
        }

        try {
          const runId = await deps.fire(schedule, { catchUp, scheduledFor: cursor })
          if (catchUp) {
            const lateMinutes = Math.round(lateMs / 60_000)
            await record(schedule.id, {
              status: 'catch_up',
              runId,
              error: `补跑：原定 ${cursor.toISOString()}，迟到 ${lateMinutes} 分钟`,
            })
            result.catchUp += 1
            log.warn('scheduled run started late (catch-up)', {
              scheduleId: schedule.id,
              flowId: schedule.flow_id,
              runId,
              lateMinutes,
              scheduledFor: cursor.toISOString(),
            })
          } else {
            await record(schedule.id, { status: 'started', runId })
            log.info('scheduled run started', {
              scheduleId: schedule.id,
              flowId: schedule.flow_id,
              runId,
            })
          }
          result.fired += 1
          schedulerFiresTotal.inc(1, { outcome: catchUp ? 'catch_up' : 'started' })
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err)
          // 花费上限已到（入口 402）：没起跑，但不是故障——与「上一轮仍在进行」
          // 同类，记 skipped_budget；游标已推进，窗口重置后的下一个时刻自然恢复。
          if (err instanceof TriggerRejectedError && err.status === 402) {
            await record(schedule.id, { status: 'skipped_budget', error })
            result.skipped += 1
            schedulerFiresTotal.inc(1, { outcome: 'skipped' })
            // 站外通知只在这条调度首次撞上上限时发：此后每个 tick 都会被拒，
            // 逐次发等于刷屏。判据用行里的上次状态——跨重启也成立。
            if (schedule.last_status !== 'skipped_budget') {
              try {
                deps.onFireFailed?.(schedule, error)
              } catch (notifyErr) {
                log.warn('notify budget skip crashed', { error: String(notifyErr) })
              }
            }
            log.warn('scheduled run skipped: spend budget reached', {
              scheduleId: schedule.id,
              flowId: schedule.flow_id,
              error,
            })
            continue
          }
          await record(schedule.id, { status: 'failed', error })
          result.failed += 1
          schedulerFiresTotal.inc(1, { outcome: 'failed' })
          // 没起来的定时触发对无人值守的交付是一次静默漏发——经站外出口说出去
          try {
            deps.onFireFailed?.(schedule, error)
          } catch (notifyErr) {
            log.warn('notify scheduled fire failure crashed', { error: String(notifyErr) })
          }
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
