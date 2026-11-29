/**
 * `/api/v1/workflows/runs/:runId/cancel` — user-initiated execution
 * cancellation (execution-cancellation spec D5).
 *
 * The endpoint only triggers the registry's abort; the execution site owns the
 * aftermath (kill child → settle → persist + run-updated WS broadcast).
 * 409 = no live execution for that key (already finished / never started).
 */
import { Hono } from 'hono'
import { executionRegistry } from '../execution-registry.js'
import { ok, fail, UUID_RE } from '../lib/http.js'

/** Mounted at /api/v1/workflows — POST /runs/:runId/cancel */
export const runCancelRoutes = new Hono()

runCancelRoutes.post('/runs/:runId/cancel', async (c) => {
  const runId = c.req.param('runId')
  if (!UUID_RE.test(runId)) {
    return fail(c, 400, 'invalid run id', { runId })
  }
  const result = await executionRegistry.cancelRun(runId)
  if (!result.found) {
    return fail(c, 409, 'no active execution for this run', { runId })
  }
  return ok(c, {
    runId,
    status: 'cancelled',
    settled: result.settled,
    kind: result.kind,
  })
})
