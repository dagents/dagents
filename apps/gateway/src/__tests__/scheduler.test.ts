/**
 * scheduler —— DB 游标驱动的 cron 调度器（依赖全注入，不触 DB / 不起跑真 run）。
 *
 * 钉住的行为：到期即起跑并把游标推到下一次；停机期间错过的缺省不补跑
 * （catch_up=run_once 的调度恢复后补跑一次，7 天内）；上一轮仍在进行则跳过
 * （overlap=skip，缺省）；起跑被运行门拒绝/异常如实记 failed；认领落空
 * （别人先改了游标）不动作；tick 不重入；起跑被花费上限拦下（入口 402）
 * 记 skipped_budget 而非 failed，站外通知只在这条调度首次撞上时发一次。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createScheduler, TriggerRejectedError } from '../lib/scheduler.js'
import type { FlowScheduleRow } from '../repositories/flow-triggers.repo.js'

const NOW = new Date('2026-11-29T10:05:20Z')
/** NOW 之前 20 秒到期——正常迟到（tick 间隔内）。 */
const CURSOR = new Date('2026-11-29T10:05:00Z')
const NEXT = new Date('2026-11-29T10:10:00Z')

function schedule(over: Partial<FlowScheduleRow> = {}): FlowScheduleRow {
  return {
    id: '00000000-0000-4000-8000-00000000a001',
    flow_id: '00000000-0000-4000-8000-00000000f001',
    name: '每 5 分钟',
    cron: '*/5 * * * *',
    timezone: '',
    input: null,
    directory_id: null,
    enabled: true,
    next_run_at: CURSOR,
    last_run_at: null,
    last_run_id: null,
    last_status: null,
    last_error: null,
    catch_up: 'skip',
    overlap: 'skip',
    created_at: CURSOR,
    updated_at: CURSOR,
    ...over,
  }
}

function harness(
  opts: {
    due?: FlowScheduleRow[]
    claim?: FlowScheduleRow | null
    fire?: (s: FlowScheduleRow) => Promise<string>
    now?: Date
    graceMs?: number
    isRunActive?: boolean
    catchUpMaxLateMs?: number
  } = {},
) {
  const listDue = vi.fn(async () => opts.due ?? [])
  const claim = vi.fn(async () => (opts.claim === undefined ? schedule() : opts.claim))
  const record = vi.fn(async () => {})
  const isRunActive = vi.fn(async () => opts.isRunActive ?? false)
  // nextRun 是同步推算（croner 纯计算），与生产实现同签名
  const nextRun = vi.fn((): Date | null => NEXT)
  const fire = vi.fn(opts.fire ?? (async () => 'run-1'))
  const scheduler = createScheduler({
    now: () => opts.now ?? NOW,
    listDue,
    claim,
    record,
    nextRun,
    fire,
    isRunActive,
    missedGraceMs: opts.graceMs ?? 65_000,
    ...(opts.catchUpMaxLateMs !== undefined ? { catchUpMaxLateMs: opts.catchUpMaxLateMs } : {}),
  })
  return { scheduler, listDue, claim, record, nextRun, fire, isRunActive }
}

/** 带 onFireFailed 挂点的最小 harness（案例盈利轮 R3：起跑失败的站外通知）。 */
function harnessWithNotify(fire: (s: FlowScheduleRow) => Promise<string>) {
  const onFireFailed = vi.fn()
  const record = vi.fn(async () => {})
  const scheduler = createScheduler({
    now: () => NOW,
    listDue: async () => [schedule()],
    claim: async () => schedule(),
    record,
    nextRun: () => NEXT,
    fire,
    isRunActive: async () => false,
    onFireFailed,
    missedGraceMs: 65_000,
  })
  return { scheduler, onFireFailed, record }
}

describe('scheduler.tick', () => {
  it('到期的启用调度：推进游标 → 起跑 → 记 started', async () => {
    const h = harness({ due: [schedule()] })
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 1, catchUp: 0, skipped: 0, failed: 0 })
    expect(h.claim).toHaveBeenCalledWith(schedule().id, CURSOR, NEXT)
    expect(h.fire).toHaveBeenCalledWith(schedule(), { catchUp: false, scheduledFor: CURSOR })
    expect(h.record).toHaveBeenCalledWith(schedule().id, { status: 'started', runId: 'run-1' })
  })

  it('先推进游标再起跑——起跑失败也不会在下一个 tick 把同一时刻再触发', async () => {
    const order: string[] = []
    const h = harness({ due: [schedule()] })
    h.claim.mockImplementation(async () => {
      order.push('claim')
      return schedule()
    })
    h.fire.mockImplementation(async () => {
      order.push('fire')
      throw new Error('run gate full (429)')
    })
    await h.scheduler.tick()
    expect(order).toEqual(['claim', 'fire'])
    expect(h.record).toHaveBeenCalledWith(schedule().id, {
      status: 'failed',
      error: 'run gate full (429)',
    })
  })

  it('停机期间错过的（迟到超过宽限）只推进游标、记 skipped，不补跑', async () => {
    // 游标是两小时前——网关停机期间错过的触发
    const stale = schedule({ next_run_at: new Date('2026-11-29T08:05:00Z') })
    const h = harness({ due: [stale] })
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 0, catchUp: 0, skipped: 1, failed: 0 })
    expect(h.fire).not.toHaveBeenCalled()
    expect(h.claim).toHaveBeenCalledWith(stale.id, stale.next_run_at, NEXT)
    expect(h.record).toHaveBeenCalledWith(stale.id, {
      status: 'skipped',
      error: expect.stringContaining('停机期间错过'),
    })
  })

  it('迟到但仍在宽限内（tick 间隔的正常抖动）照常起跑', async () => {
    const h = harness({ due: [schedule()], graceMs: 65_000 }) // 迟到 20s
    expect((await h.scheduler.tick()).fired).toBe(1)
  })

  it('认领落空（另一个实例已认领 / 用户刚改了 cron）→ 不起跑不记录', async () => {
    const h = harness({ due: [schedule()], claim: null })
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 0, catchUp: 0, skipped: 0, failed: 0 })
    expect(h.fire).not.toHaveBeenCalled()
    expect(h.record).not.toHaveBeenCalled()
  })

  it('停用的调度不会被读到（listDue 的职责）；cursor 为空的行直接跳过', async () => {
    const h = harness({ due: [schedule({ next_run_at: null })] })
    expect((await h.scheduler.tick()).fired).toBe(0)
    expect(h.claim).not.toHaveBeenCalled()
  })

  it('永不触发的表达式：游标推进为 null（该调度就此静默，不报错）', async () => {
    const h = harness({ due: [schedule()] })
    h.nextRun.mockImplementation(() => null)
    await h.scheduler.tick()
    expect(h.claim).toHaveBeenCalledWith(schedule().id, CURSOR, null)
    expect(h.fire).toHaveBeenCalledTimes(1)
  })

  it('多条到期调度按到期顺序逐条处理，单条失败不影响其余', async () => {
    const a = schedule({ id: '00000000-0000-4000-8000-00000000a001' })
    const b = schedule({ id: '00000000-0000-4000-8000-00000000a002' })
    const h = harness({
      due: [a, b],
      fire: async (s) => {
        if (s.id === a.id) throw new Error('boom')
        return 'run-b'
      },
    })
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 1, catchUp: 0, skipped: 0, failed: 1 })
    expect(h.record).toHaveBeenNthCalledWith(1, a.id, { status: 'failed', error: 'boom' })
    expect(h.record).toHaveBeenNthCalledWith(2, b.id, { status: 'started', runId: 'run-b' })
  })

  it('tick 不重入：上一轮未结束时再次 tick 直接返回零计数', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const h = harness({
      due: [schedule()],
      fire: async () => {
        await gate
        return 'run-1'
      },
    })
    const first = h.scheduler.tick()
    const second = await h.scheduler.tick()
    expect(second).toEqual({ fired: 0, catchUp: 0, skipped: 0, failed: 0 })
    expect(h.listDue).toHaveBeenCalledTimes(1)
    release()
    expect((await first).fired).toBe(1)
  })
})

describe('scheduler.tick — 起跑失败的通知挂点（案例盈利轮 R3）', () => {
  it('起跑被拒：记 failed 的同时经 onFireFailed 报出（调度 + 错误文案）', async () => {
    const h = harnessWithNotify(async () => {
      throw new Error('concurrent run cap reached (HTTP 429)')
    })
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 0, catchUp: 0, skipped: 0, failed: 1 })
    expect(h.onFireFailed).toHaveBeenCalledTimes(1)
    expect(h.onFireFailed).toHaveBeenCalledWith(schedule(), 'concurrent run cap reached (HTTP 429)')
  })

  it('起跑成功不报；挂点自身抛错不拖累 tick', async () => {
    const ok = harnessWithNotify(async () => 'run-1')
    expect(await ok.scheduler.tick()).toEqual({ fired: 1, catchUp: 0, skipped: 0, failed: 0 })
    expect(ok.onFireFailed).not.toHaveBeenCalled()

    const crashing = harnessWithNotify(async () => {
      throw new Error('boom')
    })
    crashing.onFireFailed.mockImplementation(() => {
      throw new Error('notifier down')
    })
    expect(await crashing.scheduler.tick()).toEqual({ fired: 0, catchUp: 0, skipped: 0, failed: 1 })
    expect(crashing.record).toHaveBeenCalledWith(schedule().id, { status: 'failed', error: 'boom' })
  })
})

/** 游标是两小时前——电脑休眠 / 网关停机期间错过的触发。 */
const STALE_AT = new Date('2026-11-29T08:05:00Z')

describe('scheduler.tick — 补跑（案例盈利轮 R4：电脑会休眠）', () => {
  it('catch_up=run_once：恢复后补跑一次，记 catch_up，fire 带 catchUp 与原定时刻', async () => {
    const stale = schedule({ next_run_at: STALE_AT, catch_up: 'run_once' })
    const h = harness({ due: [stale] })
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 1, catchUp: 1, skipped: 0, failed: 0 })
    expect(h.fire).toHaveBeenCalledWith(stale, { catchUp: true, scheduledFor: STALE_AT })
    expect(h.record).toHaveBeenCalledWith(stale.id, {
      status: 'catch_up',
      runId: 'run-1',
      error: expect.stringContaining('迟到 120 分钟'),
    })
  })

  it('补跑至多一次：游标同样推到「从现在算的下一次」，不是原定时刻的下一次', async () => {
    const stale = schedule({ next_run_at: STALE_AT, catch_up: 'run_once' })
    const h = harness({ due: [stale] })
    await h.scheduler.tick()
    expect(h.claim).toHaveBeenCalledWith(stale.id, STALE_AT, NEXT)
  })

  it('缺省策略（skip）：同样的迟到照旧不补跑', async () => {
    const h = harness({ due: [schedule({ next_run_at: STALE_AT })] })
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 0, catchUp: 0, skipped: 1, failed: 0 })
    expect(h.fire).not.toHaveBeenCalled()
  })

  it('迟到超过上限（缺省 7 天）：声明了 run_once 也按错过处理', async () => {
    const wayLate = schedule({
      next_run_at: new Date('2026-11-20T08:05:00Z'),
      catch_up: 'run_once',
    })
    const h = harness({ due: [wayLate] })
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 0, catchUp: 0, skipped: 1, failed: 0 })
    expect(h.fire).not.toHaveBeenCalled()
    expect(h.record).toHaveBeenCalledWith(wayLate.id, {
      status: 'skipped',
      error: expect.stringContaining('停机期间错过'),
    })
  })

  it('上限可注入：迟到 2 小时，上限 1 小时 → 不补', async () => {
    const h = harness({
      due: [schedule({ next_run_at: STALE_AT, catch_up: 'run_once' })],
      catchUpMaxLateMs: 3_600_000,
    })
    expect((await h.scheduler.tick()).skipped).toBe(1)
    expect(h.fire).not.toHaveBeenCalled()
  })

  it('补跑被运行门拒绝：记 failed 并经 onFireFailed 报出', async () => {
    const h = harness({
      due: [schedule({ next_run_at: STALE_AT, catch_up: 'run_once' })],
      fire: async () => {
        throw new Error('concurrent run cap reached (HTTP 429)')
      },
    })
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 0, catchUp: 0, skipped: 0, failed: 1 })
    expect(h.record).toHaveBeenCalledWith(
      schedule().id,
      expect.objectContaining({ status: 'failed', error: 'concurrent run cap reached (HTTP 429)' }),
    )
  })
})

describe('scheduler.tick — 重叠保护（案例盈利轮 R4：上一轮没跑完）', () => {
  const PREV = '11111111-1111-4111-8111-111111111111'
  const active = (over: Partial<FlowScheduleRow> = {}) => schedule({ last_run_id: PREV, ...over })

  it('上一轮仍在进行：游标照常推进，本次不起跑，记 skipped 并点名上一轮', async () => {
    const h = harness({ due: [active()], isRunActive: true })
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 0, catchUp: 0, skipped: 1, failed: 0 })
    expect(h.fire).not.toHaveBeenCalled()
    expect(h.claim).toHaveBeenCalledWith(active().id, CURSOR, NEXT)
    expect(h.record).toHaveBeenCalledWith(active().id, {
      status: 'skipped_overlap',
      error: expect.stringContaining(`${PREV.slice(0, 8)} 仍在进行`),
    })
  })

  it('上一轮已结束：照常起跑', async () => {
    const h = harness({ due: [active()], isRunActive: false })
    expect((await h.scheduler.tick()).fired).toBe(1)
  })

  it('overlap=allow：不查上一轮，照常并行（需要并行的调度显式声明）', async () => {
    const h = harness({ due: [active({ overlap: 'allow' })], isRunActive: true })
    expect((await h.scheduler.tick()).fired).toBe(1)
    expect(h.isRunActive).not.toHaveBeenCalled()
  })

  it('从没起跑过的调度（last_run_id 为空）不查运行状态', async () => {
    const h = harness({ due: [schedule()], isRunActive: true })
    expect((await h.scheduler.tick()).fired).toBe(1)
    expect(h.isRunActive).not.toHaveBeenCalled()
  })

  it('补跑同样受重叠保护：上一轮（例如挂在等待输入）没完，不叠一轮', async () => {
    const h = harness({
      due: [active({ next_run_at: STALE_AT, catch_up: 'run_once' })],
      isRunActive: true,
    })
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 0, catchUp: 0, skipped: 1, failed: 0 })
    expect(h.fire).not.toHaveBeenCalled()
  })
})

describe('scheduler.tick — 花费上限（2026-12-26：入口 402 → skipped_budget）', () => {
  function harnessWithBudget(fire: () => Promise<string>) {
    const record = vi.fn(async () => {})
    const onFireFailed = vi.fn()
    const scheduler = createScheduler({
      now: () => NOW,
      listDue: async () => [due],
      claim: async () => due,
      record,
      nextRun: (): Date | null => NEXT,
      fire,
      isRunActive: async () => false,
      missedGraceMs: 65_000,
      onFireFailed,
    })
    return { record, onFireFailed, scheduler }
  }
  let due: FlowScheduleRow
  beforeEach(() => {
    due = schedule()
  })
  const overBudget = (): Promise<string> =>
    Promise.reject(
      new TriggerRejectedError(402, '已达今日花费上限（上限 $5.00，已花 $5.32）(HTTP 402)'),
    )

  it('首次撞上：记 skipped_budget（带入口文案）、计入 skipped、不发 failed；站外通知发一次', async () => {
    const h = harnessWithBudget(overBudget)
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 0, catchUp: 0, skipped: 1, failed: 0 })
    expect(h.record).toHaveBeenCalledWith(due.id, {
      status: 'skipped_budget',
      error: expect.stringContaining('今日花费上限'),
    })
    expect(h.onFireFailed).toHaveBeenCalledTimes(1)
    expect(h.onFireFailed).toHaveBeenCalledWith(due, expect.stringContaining('HTTP 402'))
  })

  it('上次已经是 skipped_budget：仍记 skipped_budget，但不再发站外通知（每个 tick 都会撞，逐次发等于刷屏）', async () => {
    due = schedule({ last_status: 'skipped_budget' })
    const h = harnessWithBudget(overBudget)
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 0, catchUp: 0, skipped: 1, failed: 0 })
    expect(h.record).toHaveBeenCalledWith(due.id, {
      status: 'skipped_budget',
      error: expect.any(String),
    })
    expect(h.onFireFailed).not.toHaveBeenCalled()
  })

  it('游标照常推进（claim 已发生）——窗口重置后的下一个时刻自然恢复', async () => {
    const claim = vi.fn(async () => due)
    const scheduler = createScheduler({
      now: () => NOW,
      listDue: async () => [due],
      claim,
      record: async () => {},
      nextRun: (): Date | null => NEXT,
      fire: overBudget,
      isRunActive: async () => false,
      missedGraceMs: 65_000,
    })
    await scheduler.tick()
    expect(claim).toHaveBeenCalledWith(due.id, CURSOR, NEXT)
  })

  it('别的拒绝码（429 并发闸）仍记 failed 并通知', async () => {
    const h = harnessWithBudget(() =>
      Promise.reject(new TriggerRejectedError(429, '并发运行已达上限（8）(HTTP 429)')),
    )
    const result = await h.scheduler.tick()
    expect(result).toEqual({ fired: 0, catchUp: 0, skipped: 0, failed: 1 })
    expect(h.record).toHaveBeenCalledWith(due.id, {
      status: 'failed',
      error: expect.stringContaining('HTTP 429'),
    })
    expect(h.onFireFailed).toHaveBeenCalledTimes(1)
  })
})
