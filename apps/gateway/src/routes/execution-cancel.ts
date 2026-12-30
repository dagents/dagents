/**
 * `/api/v1/workflows/runs/:runId/cancel` — user-initiated execution
 * cancellation (execution-cancellation spec D5).
 *
 * The endpoint only triggers the registry's abort; the execution site owns the
 * aftermath (kill child → settle → persist + run-updated WS broadcast).
 * 409 = no live execution for that key (already finished / never started).
 *
 * 悬空的挂起运行（2026-12-28，挑刺客户循环里自己撞见的）：挂起等输入的运行
 * **刻意**熬过网关重启（boot sweep 不动 awaiting_input——应答走 checkpoint 续跑，
 * 不需要活句柄），但取消 / 删除都只认「本进程有句柄」：重启后取消回 409
 * 「no active execution」、删除回「仍在进行」，只能等 24h 应答窗超时被 reaper
 * 收敛。这里补上出口：库里是 awaiting_input 而本进程没有句柄 → 用户要它停就
 * 直接收敛为 stopped(user)（checkpoint 转 resumable，想续跑会重新问），
 * 并发完成通知 + 站外事件——与 reaper 的收敛同一条尾巴。
 */
import { Hono } from 'hono'
import { createLogger } from '@dagents/shared'
import { executionRegistry } from '../execution-registry.js'
import { ok, fail, UUID_RE } from '../lib/http.js'
import { getRunRowStatus } from '../repositories/runs.repo.js'
import { stopDetachedAwaitingRun } from '../repositories/run-checkpoints.repo.js'
import { notifyRunFinished } from '../lib/run-notify.js'
import { emitRunEvent } from '../lib/run-events-webhook.js'
import { recordAudit } from '../audit.js'

const log = createLogger({ svc: 'gateway:run-cancel' })

/** Mounted at /api/v1/workflows — POST /runs/:runId/cancel */
export const runCancelRoutes = new Hono()

runCancelRoutes.post('/runs/:runId/cancel', async (c) => {
  const runId = c.req.param('runId')
  if (!UUID_RE.test(runId)) {
    return fail(c, 400, 'invalid run id', { runId })
  }
  const result = await executionRegistry.cancelRun(runId)
  if (!result.found) {
    // 本进程没有句柄：挂起等输入的运行可能在重启前就挂起了（库里仍是
    // awaiting_input）——按用户的意图直接收尾；其余（终态 / 别人的 run）照旧 409。
    const row = await getRunRowStatus(runId).catch(() => null)
    if (row?.status !== 'awaiting_input') {
      return fail(c, 409, 'no active execution for this run', {
        runId,
        code: 'no_active_execution',
      })
    }
    const stopped = await stopDetachedAwaitingRun(runId).catch((err) => {
      log.error('stop detached awaiting run failed', { runId, error: String(err) })
      return false
    })
    if (!stopped) {
      // 状态在两次读写之间变了（有人刚应答 / 已收敛）——如实回 409
      return fail(c, 409, 'no active execution for this run', {
        runId,
        code: 'no_active_execution',
      })
    }
    log.info('detached awaiting run stopped by user', { runId, flowId: row.pipeline_id })
    notifyRunFinished({ runId, flowId: row.pipeline_id, status: 'stopped' })
    emitRunEvent(runId, 'run.finished')
    // 「谁停了这次运行」要查得到（无人值守的运行被人为停下是安全事件）
    await recordAudit(c, {
      action: 'run.cancel',
      target: { type: 'run', id: runId },
      detail: { flowId: row.pipeline_id, kind: 'detached-awaiting' },
    })
    return ok(c, {
      runId,
      status: 'cancelled',
      settled: true,
      kind: 'detached-awaiting',
    })
  }
  await recordAudit(c, {
    action: 'run.cancel',
    target: { type: 'run', id: runId },
    detail: { kind: result.kind },
  })
  return ok(c, {
    runId,
    status: 'cancelled',
    settled: result.settled,
    kind: result.kind,
  })
})
