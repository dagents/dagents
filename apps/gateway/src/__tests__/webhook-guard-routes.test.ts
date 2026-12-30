/**
 * 入站 Webhook 的起跑前护栏（案例盈利轮 R6）——真库 + app.request 直连：
 *   1. 幂等：带同一投递标识的重复 POST 返回同一个 runId（replayed: true），只起跑一次；
 *      通用 Idempotency-Key 与 GitHub 的 delivery 头同款；没有标识的请求各起各的；
 *   2. 回放不计限流额度；超限 429 + Retry-After；
 *   3. 起跑被运行门拒绝不留幂等痕迹——发送方的下一次重试是真正的重试。
 * 流程用 start → directReply（零外部依赖、即时完成）。
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { app } from '../app.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import { resetWebhookGuard } from '../lib/webhook-guard.js'

const FLOW_DATA = {
  nodes: [
    {
      id: 'node_1',
      type: 'customNode',
      position: { x: 0, y: 300 },
      data: { name: 'startAgentflow', label: 'Start' },
    },
    {
      id: 'node_2',
      type: 'customNode',
      position: { x: 250, y: 300 },
      data: { name: 'directReplyAgentflow', label: 'Reply', content: 'guard probe' },
    },
  ],
  edges: [{ id: 'edge_1_2', source: 'node_1', target: 'node_2' }],
}
/** 环图：保存面放行（草稿），运行门 422。 */
const RING_DATA = {
  ...FLOW_DATA,
  edges: [
    { id: 'edge_1_2', source: 'node_1', target: 'node_2' },
    { id: 'edge_2_1', source: 'node_2', target: 'node_1' },
  ],
}

const flowId = randomUUID()
let token = ''
const JSON_HEADERS = { 'content-type': 'application/json' }

const post = (headers: Record<string, string> = {}, body = '{"input":"本期选题"}') =>
  app.request(`/api/v1/hooks/${token}`, {
    method: 'POST',
    headers: { ...JSON_HEADERS, ...headers },
    body,
  })
type Accepted = { data: { runId: string; replayed?: boolean } }
const accepted = async (res: Response): Promise<Accepted> => (await res.json()) as Accepted

/** 该流程经 Webhook 起跑的 run 行数（run 行在起跑时即落库，轮询到稳定值）。 */
async function webhookRunCount(): Promise<number> {
  let last = 0
  for (let i = 0; i < 20; i++) {
    const { records } = await runQuery<{ n: string }>(
      `SELECT count(*) AS n FROM runs WHERE pipeline_id = $1 AND source = 'webhook'`,
      [flowId],
    )
    const n = Number(records[0]?.n ?? 0)
    if (n > 0 && n === last) return n
    last = n
    await new Promise((r) => setTimeout(r, 25))
  }
  return last
}
const setFlowData = (flowData: unknown): Promise<Response> =>
  Promise.resolve(
    app.request(`/api/v1/workflows/${flowId}`, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify({ flowData }),
    }),
  )

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  await runQuery(
    `INSERT INTO flows (id, name, description, flow_data, status)
     VALUES ($1::uuid, 'gw-webhook-guard', '', $2::jsonb, 'draft')`,
    [flowId, JSON.stringify(FLOW_DATA)],
  )
  const res = await app.request(`/api/v1/workflows/${flowId}/webhook`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ enabled: true }),
  })
  token = ((await res.json()) as { data: { webhook: { token: string } } }).data.webhook.token
})

beforeEach(() => {
  // 每个用例从干净的幂等表 / 限流窗口开始；限流阈值按用例需要再调
  resetWebhookGuard({ perMinute: 1000 })
})

afterAll(async () => {
  await runQuery(`DELETE FROM flow_webhooks WHERE flow_id = $1::uuid`, [flowId]).catch(() => {})
  await runQuery(
    `DELETE FROM run_node_spans WHERE run_id IN (SELECT id FROM runs WHERE pipeline_id = $1)`,
    [flowId],
  ).catch(() => {})
  await runQuery(`DELETE FROM runs WHERE pipeline_id = $1`, [flowId]).catch(() => {})
  await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [flowId]).catch(() => {})
  resetWebhookGuard()
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('幂等：同一投递只起跑一次', () => {
  it('同一 Idempotency-Key 重复 POST → 同一个 runId，第二次带 replayed: true，只落一条 run', async () => {
    const key = `evt-${randomUUID()}`
    const first = await post({ 'idempotency-key': key })
    expect(first.status).toBe(202)
    const a = await accepted(first)
    expect(a.data.runId).toBeTruthy()
    expect(a.data.replayed).toBeUndefined()

    const again = await post({ 'idempotency-key': key })
    expect(again.status).toBe(202)
    expect((await accepted(again)).data).toEqual({ runId: a.data.runId, replayed: true })
    expect(await webhookRunCount()).toBe(1)
  })

  it('不同的键各起各的；没有键的请求每次都起跑', async () => {
    const key = `evt-${randomUUID()}`
    const a = await accepted(await post({ 'idempotency-key': key }))
    const c = await accepted(await post({ 'idempotency-key': `${key}-other` }))
    const plain1 = await accepted(await post())
    const plain2 = await accepted(await post())
    expect(new Set([a.data.runId, c.data.runId, plain1.data.runId, plain2.data.runId]).size).toBe(4)
  })

  it('GitHub 的 X-GitHub-Delivery 同款；Idempotency-Key 在场时以它为准', async () => {
    const delivery = randomUUID()
    const a = await accepted(await post({ 'x-github-delivery': delivery }))
    const b = await accepted(await post({ 'x-github-delivery': delivery }))
    expect(b.data).toEqual({ runId: a.data.runId, replayed: true })
    const c = await accepted(
      await post({ 'idempotency-key': 'k-1', 'x-github-delivery': delivery }),
    )
    expect(c.data.runId).not.toBe(a.data.runId)
  })
})

describe('限流：每个钩子每分钟至多 N 次起跑', () => {
  it('超限 → 429 + Retry-After；回放不占额度', async () => {
    resetWebhookGuard({ perMinute: 1 })
    const first = await post({ 'idempotency-key': 'rate-1' })
    expect(first.status).toBe(202)
    // 回放：不占额度，照常 202
    const replay = await post({ 'idempotency-key': 'rate-1' })
    expect(replay.status).toBe(202)
    // 新的一次起跑：超限
    const blocked = await post({ 'idempotency-key': 'rate-2' })
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    const blockedBody = (await blocked.json()) as { error: string; code?: string }
    expect(blockedBody.error).toContain('频繁')
    // 机器可读码（挑刺客户第 3 轮：402 有 code、429 没有，契约不对称）
    expect(blockedBody.code).toBe('rate_limited')
  })
})

describe('起跑失败不留幂等痕迹', () => {
  it('运行门 422 之后，修好流程再用同一个键：是一次真正的起跑，不是回放失败', async () => {
    expect((await setFlowData(RING_DATA)).status).toBe(200)
    const key = `retry-${randomUUID()}`
    expect((await post({ 'idempotency-key': key })).status).toBe(422)

    expect((await setFlowData(FLOW_DATA)).status).toBe(200)
    const ok = await post({ 'idempotency-key': key })
    expect(ok.status).toBe(202)
    expect((await accepted(ok)).data.replayed).toBeUndefined()
  })
})
