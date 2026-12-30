/**
 * 站外 run 事件出口（案例盈利轮 R3「值守」）：无人值守的 run 此前只有进程内
 * WS 帧一个出口——没人看着就是静默的。本套钉住：
 *   1. 投递内核：成功 / 5xx 重试一次 / 4xx 不重试 / 网络错误重试后放弃；
 *   2. 签名头 = HMAC-SHA256(原始请求体)；
 *   3. 载荷从库里读终值（状态 / 成本 / 错误 / 产出预览）；
 *   4. 不该发的不发：未配置、试运行、被取代的旧 run。
 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest'
import { createHmac, randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import {
  buildPingEvent,
  buildRunEvent,
  buildScheduleFailedEvent,
  deliverRunEvent,
  emitRunEvent,
  emitScheduleFailedEvent,
  runEventsWebhookStatus,
  saveRunEventsWebhookConfig,
  sendRunEventPing,
} from '../lib/run-events-webhook.js'
import { deleteSetting, SETTING_KEYS } from '../repositories/app-settings.repo.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'

const URL_ENV = 'https://hooks.example.com/runs'
const noSleep = async (): Promise<void> => {}

function fetchStub(...statuses: Array<number | 'network'>): ReturnType<typeof vi.fn> {
  const fn = vi.fn()
  for (const s of statuses) {
    fn.mockImplementationOnce(async () => {
      if (s === 'network') throw new Error('ECONNREFUSED')
      return new Response('{}', { status: s })
    })
  }
  return fn
}

const flushUntil = async (cond: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10))
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub(200))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  delete process.env.DAGENTS_RUN_WEBHOOK_URL
  delete process.env.DAGENTS_RUN_WEBHOOK_SECRET
  // 用例中途失败也不把库内出口留给后面的用例（配置是数据库优先）
  await deleteSetting(SETTING_KEYS.runEventsWebhook).catch(() => {})
})

describe('deliverRunEvent — 投递语义', () => {
  it('2xx = 送达；头里带事件名与投递 id', async () => {
    const fetchMock = fetchStub(200)
    const payload = buildPingEvent()
    expect(
      await deliverRunEvent({ url: URL_ENV }, payload, fetchMock as typeof fetch, noSleep),
    ).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const headers = init.headers as Record<string, string>
    expect(headers['x-dagents-event']).toBe('ping')
    expect(headers['x-dagents-delivery']).toBe(payload.deliveryId)
    expect(headers['x-dagents-signature']).toBeUndefined()
    expect(JSON.parse(String(init.body))).toMatchObject({
      event: 'ping',
      deliveryId: payload.deliveryId,
    })
  })

  it('5xx / 网络错误重试一次后成功', async () => {
    expect(
      await deliverRunEvent(
        { url: URL_ENV },
        buildPingEvent(),
        fetchStub(500, 200) as typeof fetch,
        noSleep,
      ),
    ).toBe(true)
    expect(
      await deliverRunEvent(
        { url: URL_ENV },
        buildPingEvent(),
        fetchStub('network', 200) as typeof fetch,
        noSleep,
      ),
    ).toBe(true)
  })

  it('4xx = 接收端拒绝，不重试', async () => {
    const fetchMock = fetchStub(404, 200)
    expect(
      await deliverRunEvent({ url: URL_ENV }, buildPingEvent(), fetchMock as typeof fetch, noSleep),
    ).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('两次都失败 → false', async () => {
    expect(
      await deliverRunEvent(
        { url: URL_ENV },
        buildPingEvent(),
        fetchStub(503, 'network') as typeof fetch,
        noSleep,
      ),
    ).toBe(false)
  })

  it('设了密钥 → X-Dagents-Signature = sha256=HMAC(原始请求体)', async () => {
    const fetchMock = fetchStub(200)
    const payload = buildPingEvent()
    await deliverRunEvent(
      { url: URL_ENV, secret: 's3cret' },
      payload,
      fetchMock as typeof fetch,
      noSleep,
    )
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = String(init.body)
    const expected = `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`
    expect((init.headers as Record<string, string>)['x-dagents-signature']).toBe(expected)
  })
})

describe('runEventsWebhookStatus / 配置来源（数据库优先，环境变量兜底）', () => {
  const unconfigured = { configured: false, urlHost: null, signed: false, source: null }

  it('未配置 → configured=false；非法 URL 与非 http(s) 协议同样视为未配置', async () => {
    expect(await runEventsWebhookStatus()).toEqual(unconfigured)
    process.env.DAGENTS_RUN_WEBHOOK_URL = 'not a url'
    expect((await runEventsWebhookStatus()).configured).toBe(false)
    process.env.DAGENTS_RUN_WEBHOOK_URL = 'file:///etc/passwd'
    expect((await runEventsWebhookStatus()).configured).toBe(false)
  })

  it('环境变量配置：只透出 host 与是否签名（完整 URL 不回给浏览器），来源 env', async () => {
    process.env.DAGENTS_RUN_WEBHOOK_URL = 'https://hooks.example.com/t/secret-path-token'
    process.env.DAGENTS_RUN_WEBHOOK_SECRET = 'k'
    expect(await runEventsWebhookStatus()).toEqual({
      configured: true,
      urlHost: 'hooks.example.com',
      signed: true,
      source: 'env',
    })
  })

  it('设置页保存的配置优先于环境变量；清除后回落环境变量（2026-12-26）', async () => {
    process.env.DAGENTS_RUN_WEBHOOK_URL = 'https://env.example.com/hook'
    const saved = await saveRunEventsWebhookConfig({
      url: 'https://db.example.com/t/token',
      secret: 'signing-key',
    })
    expect(saved).toEqual({
      configured: true,
      urlHost: 'db.example.com',
      signed: true,
      source: 'db',
    })

    await saveRunEventsWebhookConfig({ url: '' })
    expect(await runEventsWebhookStatus()).toEqual({
      configured: true,
      urlHost: 'env.example.com',
      signed: false,
      source: 'env',
    })
  })

  it('未配置时发射是 no-op（不发请求）', async () => {
    const fetchMock = fetchStub(200)
    emitRunEvent(pricedRunId, 'run.finished')
    emitScheduleFailedEvent({ id: 's1', flow_id: 'f1', cron: '* * * * *' }, 'boom')
    await new Promise((r) => setTimeout(r, 150))
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('buildScheduleFailedEvent / ping', () => {
  it('定时触发没起来：带调度 id / 流程 id / cron / 错误', () => {
    const payload = buildScheduleFailedEvent(
      { id: 'sched-1', flow_id: 'flow-1', cron: '0 8 * * 1' },
      'concurrent run cap reached (HTTP 429)',
    )
    expect(payload.event).toBe('schedule.failed_to_start')
    expect(payload.schedule).toEqual({
      scheduleId: 'sched-1',
      flowId: 'flow-1',
      cron: '0 8 * * 1',
      error: 'concurrent run cap reached (HTTP 429)',
    })
    expect(payload.deliveryId).toBeTruthy()
  })

  it('emitScheduleFailedEvent 配置后投递 schedule.failed_to_start', async () => {
    process.env.DAGENTS_RUN_WEBHOOK_URL = URL_ENV
    const fetchMock = fetchStub(200)
    vi.stubGlobal('fetch', fetchMock)
    emitScheduleFailedEvent({ id: 'sched-1', flow_id: 'flow-1', cron: '0 8 * * 1' }, 'boom')
    await flushUntil(() => fetchMock.mock.calls.length > 0)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(URL_ENV)
    expect((init.headers as Record<string, string>)['x-dagents-event']).toBe(
      'schedule.failed_to_start',
    )
  })

  it('sendRunEventPing：未配置 false；配置后 true', async () => {
    expect(await sendRunEventPing(fetchStub(200) as typeof fetch)).toBe(false)
    process.env.DAGENTS_RUN_WEBHOOK_URL = URL_ENV
    expect(await sendRunEventPing(fetchStub(200) as typeof fetch)).toBe(true)
  })
})

// ── 载荷从库里读终值（打真库） ────────────────────────────────────────────────
const flowId = randomUUID()
const pricedRunId = randomUUID()
const failedRunId = randomUUID()
const trialRunId = randomUUID()
const supersededRunId = randomUUID()
const runs = [pricedRunId, failedRunId, trialRunId, supersededRunId]

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  // 配置是数据库优先：先清掉设置页保存的出口，本套的用例才能由环境变量驱动
  await deleteSetting(SETTING_KEYS.runEventsWebhook)
  await runQuery(
    `INSERT INTO flows (id, name, description, flow_data, status)
     VALUES ($1::uuid, 'gw-run-events', '', '{"nodes":[],"edges":[]}'::jsonb, 'draft')`,
    [flowId],
  )
  const seed = (
    id: string,
    status: string,
    source: string,
    stopReason: string | null,
    output: string | null,
  ) =>
    runQuery(
      `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at, finished_at, duration_ms, cost, source, stop_reason)
       VALUES ($1::uuid, $2, $3::uuid, $4, '{}'::jsonb, $5::jsonb, NOW() - '1 minute'::interval, NOW(), 60000, 0.146227, $6, $7)`,
      [id, `re-${id.slice(0, 8)}`, flowId, status, output, source, stopReason],
    )
  await seed(
    pricedRunId,
    'completed',
    'schedule',
    null,
    '{"content":"✅ 本周稿件已定稿。要点一……"}',
  )
  await seed(failedRunId, 'failed', 'webhook', 'model', null)
  await seed(trialRunId, 'completed', 'trial', null, null)
  await seed(supersededRunId, 'stopped', 'canvas', 'superseded', null)
  await runQuery(
    `INSERT INTO usage_events (id, source, run_id, flow_id, model, usage, cost, priced)
     VALUES ($1::uuid, 'workflow_run', $2::uuid, $3, 'claude-opus-5',
             '{"inputTokens":18681,"outputTokens":1990}'::jsonb, 0.146227, true)`,
    [randomUUID(), pricedRunId, flowId],
  )
  await runQuery(
    `INSERT INTO run_node_spans (run_id, flow_id, node_id, node_label, node_type, status, started_at, duration_ms, error)
     VALUES ($1::uuid, $2::uuid, 'node_2', '调研', 'llmAgentflow', 'failed', NOW(), 1200, 'CLI agent 未完成（timeout）')`,
    [failedRunId, flowId],
  )
})

afterAll(async () => {
  await deleteSetting(SETTING_KEYS.runEventsWebhook).catch(() => {})
  await runQuery(`DELETE FROM usage_events WHERE run_id = ANY($1::uuid[])`, [runs]).catch(() => {})
  await runQuery(`DELETE FROM run_node_spans WHERE run_id = ANY($1::uuid[])`, [runs]).catch(
    () => {},
  )
  await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [runs]).catch(() => {})
  await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [flowId]).catch(() => {})
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('buildRunEvent — 载荷是落库后的终值', () => {
  it('已计价的 run：状态 / 来源 / 成本 / token / 流程名 / 产出预览', async () => {
    const payload = (await buildRunEvent(pricedRunId, 'run.finished'))!
    expect(payload.event).toBe('run.finished')
    expect(payload.run).toMatchObject({
      runId: pricedRunId,
      flowId,
      flowName: 'gw-run-events',
      status: 'completed',
      source: 'schedule',
      durationMs: 60000,
      cost: 0.146227,
      priced: true,
      tokens: 20671,
      stopReason: null,
      error: null,
    })
    expect(payload.run!.outputPreview).toContain('本周稿件已定稿')
  })

  it('失败的 run：带首个失败节点的错误与中止来源', async () => {
    const payload = (await buildRunEvent(failedRunId, 'run.finished'))!
    expect(payload.run).toMatchObject({
      status: 'failed',
      stopReason: 'model',
      cost: null,
      priced: null,
      error: 'CLI agent 未完成（timeout）',
    })
  })

  it('试运行 / 被取代的旧 run / 不存在的 run → null（不该发）', async () => {
    expect(await buildRunEvent(trialRunId, 'run.finished')).toBeNull()
    expect(await buildRunEvent(supersededRunId, 'run.finished')).toBeNull()
    expect(await buildRunEvent(randomUUID(), 'run.finished')).toBeNull()
  })
})

describe('emitRunEvent — fire-and-forget 外壳', () => {
  it('配置后投一条 run.finished：载荷带账单 + 签名', async () => {
    process.env.DAGENTS_RUN_WEBHOOK_URL = URL_ENV
    process.env.DAGENTS_RUN_WEBHOOK_SECRET = 'k'
    const fetchMock = fetchStub(200)
    vi.stubGlobal('fetch', fetchMock)
    emitRunEvent(pricedRunId, 'run.finished')
    await flushUntil(() => fetchMock.mock.calls.length > 0)
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect((init.headers as Record<string, string>)['x-dagents-event']).toBe('run.finished')
    const body = JSON.parse(String(init.body)) as { run: { cost: number } }
    expect(body.run.cost).toBeCloseTo(0.146227)
    // 带签名（设了密钥）
    expect((init.headers as Record<string, string>)['x-dagents-signature']).toMatch(
      /^sha256=[0-9a-f]{64}$/,
    )
  })

  it('试运行不投递', async () => {
    process.env.DAGENTS_RUN_WEBHOOK_URL = URL_ENV
    const fetchMock = fetchStub(200)
    vi.stubGlobal('fetch', fetchMock)
    emitRunEvent(trialRunId, 'run.finished')
    await new Promise((r) => setTimeout(r, 150))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('设置页保存的出口优先：环境变量指向别处时，事件发往库里保存的地址', async () => {
    process.env.DAGENTS_RUN_WEBHOOK_URL = 'https://env.example.com/hook'
    await saveRunEventsWebhookConfig({ url: 'https://db.example.com/hook', secret: 'db-key' })
    const fetchMock = fetchStub(200)
    vi.stubGlobal('fetch', fetchMock)
    emitRunEvent(pricedRunId, 'run.finished')
    await flushUntil(() => fetchMock.mock.calls.length > 0)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://db.example.com/hook')
    const body = String(init.body)
    const expected = `sha256=${createHmac('sha256', 'db-key').update(body).digest('hex')}`
    expect((init.headers as Record<string, string>)['x-dagents-signature']).toBe(expected)
  })
})
