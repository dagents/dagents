/**
 * `/api/v1/workflows/runs/:runId/cancel` — user-initiated execution
 * cancellation (execution-cancellation spec D5).
 *
 * The endpoint only triggers the registry's abort; the execution site owns the
 * aftermath (kill child → settle → persist + run-updated WS broadcast).
 * 409 = no live execution for that key (already finished / never started).
 *
 * dispatch/daemon 远程任务取消（spec §7 → 2026-09-06）：run 取消时级联取消
 * 名下非终态 dispatch 任务（queued/claimed 直接落终态，running 打
 * cancel_requested 由 daemon 轮询 abort）。
 */
import { Hono } from 'hono'
import { executionRegistry } from '../execution-registry.js'
import { cancelDispatchTask } from './dispatch/service.js'
import { listDispatchTaskIdsForRunCascade } from '../repositories/runs.repo.js'
import { ok, fail, UUID_RE } from '../lib/http.js'

/** Mounted at /api/v1/workflows — POST /runs/:runId/cancel */
export const runCancelRoutes = new Hono()

runCancelRoutes.post('/runs/:runId/cancel', async (c) => {
  const runId = c.req.param('runId')
  if (!UUID_RE.test(runId)) {
    return fail(c, 400, 'invalid run id', { runId })
  }
  const result = await executionRegistry.cancelRun(runId)
  const cancelledTasks = await cascadeRunDispatchTasks(runId)
  if (!result.found && cancelledTasks.length === 0) {
    return fail(c, 409, 'no active execution for this run', { runId })
  }
  return ok(c, {
    runId,
    status: 'cancelled',
    settled: result.settled,
    kind: result.kind,
    cancelledDispatchTasks: cancelledTasks,
  })
})

/** run 取消的 dispatch 级联（幂等，失败不阻断取消主流程）。 */
async function cascadeRunDispatchTasks(runId: string): Promise<string[]> {
  try {
    const taskIds = await listDispatchTaskIdsForRunCascade(runId)
    const out: string[] = []
    for (const taskId of taskIds) {
      const res = await cancelDispatchTask(taskId)
      if (res.outcome !== 'missing') out.push(taskId)
    }
    return out
  } catch {
    return []
  }
}
