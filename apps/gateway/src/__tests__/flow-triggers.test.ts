/**
 * 后台工作流触发源（2026-11）——调度 CRUD / 原子认领 / Webhook 入口 / 调度器真库
 * 端到端（app.request 直连 + 真 Postgres）。
 *
 * 流程用 start → directReply（零外部依赖、即时完成），触发起跑后轮询 runs 行
 * 断言 source / input / 终态——钉住的是「无人值守的起跑与手动运行走同一入口、
 * 同一套门」这条主线。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { app } from '../app.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import { createScheduler } from '../lib/scheduler.js'
import { webhookBodyToInput, WEBHOOK_MAX_BODY_BYTES } from '../routes/webhooks.js'
import { hashWebhookToken } from '../lib/run-triggers.js'
import {
  claimScheduleDue,
  getSchedule,
  insertSchedule,
  isRunInProgress,
  listSchedules,
  type FlowScheduleRow,
} from '../repositories/flow-triggers.repo.js'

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
      data: { name: 'directReplyAgentflow', label: 'Reply', content: 'trigger probe' },
    },
  ],
  edges: [{ id: 'edge_1_2', source: 'node_1', target: 'node_2' }],
}

const flowId = randomUUID()
const otherFlowId = randomUUID()
const runIds: string[] = []

const json = async (res: Response) =>
  (await res.json()) as Record<string, any> & {
    data?: Record<string, any>
  }
const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body ?? {}),
  })

async function pollRun(
  runId: string,
): Promise<{ status: string; source: string | null; input: unknown }> {
  for (let i = 0; i < 200; i++) {
    const { records } = await runQuery<{ status: string; source: string | null; input: unknown }>(
      `SELECT status, source, input FROM runs WHERE id = $1::uuid`,
      [runId],
    )
    const row = records[0]
    if (row && row.status !== 'running' && row.status !== 'pending') return row
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`run ${runId} did not settle`)
}

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  for (const id of [flowId, otherFlowId]) {
    await runQuery(
      `INSERT INTO flows (id, name, description, flow_data, status)
       VALUES ($1::uuid, 'trigger-probe', 'test', $2::jsonb, 'draft')`,
      [id, JSON.stringify(FLOW_DATA)],
    )
  }
})

afterAll(async () => {
  if (runIds.length) {
    for (const table of ['usage_events', 'run_node_journal', 'run_node_spans', 'run_checkpoints']) {
      await runQuery(`DELETE FROM ${table} WHERE run_id = ANY($1::uuid[])`, [runIds]).catch(
        () => {},
      )
    }
    await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [runIds]).catch(() => {})
  }
  for (const id of [flowId, otherFlowId]) {
    await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [id]).catch(() => {})
  }
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('schedules API', () => {
  let scheduleId = ''

  it('rejects an invalid cron with a readable reason (400), writes nothing', async () => {
    const res = await post(`/api/v1/workflows/${flowId}/schedules`, { cron: 'every tuesday' })
    expect(res.status).toBe(400)
    const body = await json(res)
    expect(body.error).toContain('cron')
    expect(body.code).toBe('invalid_cron')
    // 译文按 reason + params 出（控制台不必反解中文）
    expect(body.reason).toBe('parts_count')
    expect(body.params).toEqual({ count: 2 })
    expect(/[一-鿿]/.test(String(body.detail))).toBe(true)
    expect(await listSchedules(flowId)).toEqual([])
  })

  it('rejects an invalid timezone (400) instead of silently using local time', async () => {
    const res = await post(`/api/v1/workflows/${flowId}/schedules`, {
      cron: '0 9 * * *',
      timezone: 'Mars/Olympus_Mons',
    })
    expect(res.status).toBe(400)
    // 时区的锅别扣在表达式头上（挑刺客户第 3 轮）
    const body = await json(res)
    expect(body.error).toContain('时区')
    expect(body.code).toBe('invalid_timezone')
    expect(body.params).toEqual({ timezone: 'Mars/Olympus_Mons' })
  })

  it('404s for an unknown flow', async () => {
    const res = await post(`/api/v1/workflows/${randomUUID()}/schedules`, { cron: '0 9 * * *' })
    expect(res.status).toBe(404)
  })

  it('creates a schedule with a server-computed next-run cursor (201)', async () => {
    const before = Date.now()
    const res = await post(`/api/v1/workflows/${flowId}/schedules`, {
      name: '每天九点',
      cron: '0 9 * * *',
      timezone: 'Asia/Shanghai',
      input: { input: '每日简报' },
    })
    expect(res.status).toBe(201)
    const body = await json(res)
    const schedule = body.data!.schedule
    scheduleId = schedule.id
    expect(schedule).toMatchObject({
      flowId,
      name: '每天九点',
      cron: '0 9 * * *',
      timezone: 'Asia/Shanghai',
      enabled: true,
      lastStatus: null,
    })
    // 09:00 Asia/Shanghai = 01:00 UTC
    expect(new Date(schedule.nextRunAt).getTime()).toBeGreaterThan(before)
    expect(new Date(schedule.nextRunAt).getUTCHours()).toBe(1)
    // 客户端不能写游标：即便传了也被忽略
    expect(Object.keys(schedule)).not.toContain('next_run_at')
  })

  it('lists the flow’s schedules', async () => {
    const res = await app.request(`/api/v1/workflows/${flowId}/schedules`)
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.data!.schedules.map((s: { id: string }) => s.id)).toEqual([scheduleId])
  })

  it('preview: 5 ascending future runs for a valid expression; an error for an invalid one', async () => {
    const ok = await json(await post('/api/v1/schedules/preview', { cron: '*/10 * * * *' }))
    expect(ok.data!.valid).toBe(true)
    expect(ok.data!.next).toHaveLength(5)
    const times = ok.data!.next.map((iso: string) => new Date(iso).getTime())
    expect([...times].sort((a, b) => a - b)).toEqual(times)

    const bad = await json(await post('/api/v1/schedules/preview', { cron: 'nope' }))
    expect(bad.data!.valid).toBe(false)
    expect(bad.data!.next).toEqual([])
    expect(bad.data!.error).toBeTruthy()
    // 人话 + code（挑刺客户第 3 轮：此前直出 croner 的英文异常）
    expect(bad.data!.code).toBe('invalid_cron')
    expect(/[\u4e00-\u9fff]/.test(String(bad.data!.error))).toBe(true)
    // 坏时区：先报时区，不再被 croner 的异常带偏
    const badTz = await json(
      await post('/api/v1/schedules/preview', { cron: '0 9 * * *', timezone: 'Mars/Olympus' }),
    )
    expect(badTz.data!.code).toBe('invalid_timezone')
    expect(badTz.data!.params).toEqual({ timezone: 'Mars/Olympus' })
    expect(String(badTz.data!.error)).toContain('Asia/Shanghai')
    // 永不触发单独一个 code
    const never = await json(await post('/api/v1/schedules/preview', { cron: '0 0 31 2 *' }))
    expect(never.data!.valid).toBe(false)
    expect(never.data!.code).toBe('never_triggers')
  })

  it('上次没起来（skipped_budget / failed）的调度：运行页水位与首页摘要都带得出来', async () => {
    // 调度器把结果写在 flow_schedules 行上；这里直接写行模拟一次被预算拒绝的 tick
    await runQuery(
      `UPDATE flow_schedules
          SET last_status = 'skipped_budget', last_error = '已达今日花费上限（上限 $0.00，已花 $0.00）',
              last_run_at = NOW()
        WHERE id = $1::uuid`,
      [scheduleId],
    )
    try {
      const stats = await json(await app.request('/api/v1/runs/stats'))
      expect(stats.data!.scheduleIssues).toBeGreaterThanOrEqual(1)

      const summary = await json(
        await app.request('/api/v1/runs/summary', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ flowIds: [flowId] }),
        }),
      )
      const row = (summary.data!.summaries as Array<Record<string, unknown>>).find(
        (r) => r.flowId === flowId,
      )!
      expect(row).toBeTruthy()
      expect(row.scheduleLastStatus).toBe('skipped_budget')
      expect(row.scheduleLastError).toContain('花费上限')
      expect(row.scheduleLastRunAt).toBeTruthy()

      // 下一次正常起跑（last_status 回到 started）→ 三项回到 null，卡片标签恢复
      await runQuery(
        `UPDATE flow_schedules SET last_status = 'started', last_error = NULL WHERE id = $1::uuid`,
        [scheduleId],
      )
      const cleared = await json(
        await app.request('/api/v1/runs/summary', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ flowIds: [flowId] }),
        }),
      )
      const row2 = (cleared.data!.summaries as Array<Record<string, unknown>>).find(
        (r) => r.flowId === flowId,
      )!
      expect(row2.scheduleLastStatus).toBeNull()
    } finally {
      await runQuery(
        `UPDATE flow_schedules SET last_status = NULL, last_error = NULL WHERE id = $1::uuid`,
        [scheduleId],
      )
    }
  })

  it('disable clears the cursor; re-enable recomputes it', async () => {
    const off = await json(
      await app.request(`/api/v1/schedules/${scheduleId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      }),
    )
    expect(off.data!.schedule.enabled).toBe(false)
    expect(off.data!.schedule.nextRunAt).toBeNull()

    const on = await json(
      await app.request(`/api/v1/schedules/${scheduleId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true, cron: '*/15 * * * *' }),
      }),
    )
    expect(on.data!.schedule.enabled).toBe(true)
    expect(on.data!.schedule.cron).toBe('*/15 * * * *')
    expect(on.data!.schedule.nextRunAt).toBeTruthy()
    // 未提供的字段保持原值
    expect(on.data!.schedule.timezone).toBe('Asia/Shanghai')
  })

  it('an invalid patch is rejected and leaves the row untouched', async () => {
    const res = await app.request(`/api/v1/schedules/${scheduleId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cron: '61 * * * *' }),
    })
    expect(res.status).toBe(400)
    expect((await getSchedule(scheduleId))!.cron).toBe('*/15 * * * *')
  })

  it('404s for an unknown schedule on patch and delete', async () => {
    const ghost = randomUUID()
    expect(
      (
        await app.request(`/api/v1/schedules/${ghost}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ enabled: false }),
        })
      ).status,
    ).toBe(404)
    expect((await app.request(`/api/v1/schedules/${ghost}`, { method: 'DELETE' })).status).toBe(404)
  })

  it('交付策略（案例盈利轮 R4）：缺省 skip / skip，可声明、可改、读面同款，非法值 400 不落库', async () => {
    const created = await json(
      await post(`/api/v1/workflows/${flowId}/schedules`, { cron: '0 9 * * *' }),
    )
    expect(created.data!.schedule).toMatchObject({ catchUp: 'skip', overlap: 'skip' })
    const id: string = created.data!.schedule.id

    const patched = await json(
      await app.request(`/api/v1/schedules/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ catchUp: 'run_once', overlap: 'allow' }),
      }),
    )
    expect(patched.data!.schedule).toMatchObject({ catchUp: 'run_once', overlap: 'allow' })
    expect(await getSchedule(id)).toMatchObject({ catch_up: 'run_once', overlap: 'allow' })
    const listed = await json(await app.request(`/api/v1/workflows/${flowId}/schedules`))
    expect(listed.data!.schedules).toEqual(
      expect.arrayContaining([expect.objectContaining({ id, catchUp: 'run_once' })]),
    )

    const bad = await app.request(`/api/v1/schedules/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ catchUp: 'always' }),
    })
    expect(bad.status).toBe(400)
    expect((await getSchedule(id))!.catch_up).toBe('run_once')

    const explicit = await json(
      await post(`/api/v1/workflows/${flowId}/schedules`, {
        cron: '0 9 * * *',
        catchUp: 'run_once',
      }),
    )
    expect(explicit.data!.schedule.catchUp).toBe('run_once')

    for (const sid of [id, explicit.data!.schedule.id]) {
      expect((await app.request(`/api/v1/schedules/${sid}`, { method: 'DELETE' })).status).toBe(200)
    }
  })

  it('deletes the schedule', async () => {
    const res = await app.request(`/api/v1/schedules/${scheduleId}`, { method: 'DELETE' })
    expect(res.status).toBe(200)
    expect(await listSchedules(flowId)).toEqual([])
  })
})

describe('flow deletion（路由挂载护栏）', () => {
  it('DELETE /api/v1/workflows/:id 删的是工作流（不是被调度路由抢匹配成「删调度」），并级联其调度与钩子', async () => {
    const doomed = randomUUID()
    await runQuery(
      `INSERT INTO flows (id, name, description, flow_data, status)
       VALUES ($1::uuid, 'trigger-doomed', 'test', $2::jsonb, 'draft')`,
      [doomed, JSON.stringify(FLOW_DATA)],
    )
    const schedule = await post(`/api/v1/workflows/${doomed}/schedules`, { cron: '0 9 * * *' })
    expect(schedule.status).toBe(201)
    const scheduleId = ((await json(schedule)).data!.schedule as { id: string }).id
    const hook = await app.request(`/api/v1/workflows/${doomed}/webhook`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect(hook.status).toBe(200)

    const del = await app.request(`/api/v1/workflows/${doomed}`, { method: 'DELETE' })
    expect(del.status).toBe(200)
    expect((await json(del)).data?.deleted).toBe(true)
    expect(await getSchedule(scheduleId)).toBeNull()
    expect(
      (await runQuery(`SELECT id FROM flow_webhooks WHERE flow_id = $1::uuid`, [doomed])).records,
    ).toEqual([])
  })

  it('PATCH /api/v1/schedules/:id 改的是调度，不与任何 workflows 路由冲突', async () => {
    const res = await app.request(`/api/v1/schedules/${randomUUID()}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    })
    expect(res.status).toBe(404) // schedule not found（而不是落进 workflows 的 404 之外的分支）
    expect((await json(res)).error).toBe('schedule not found')
  })
})

describe('claimScheduleDue（原子认领）', () => {
  it('advances the cursor once; the same expected cursor cannot be claimed again', async () => {
    const due = new Date(Date.now() - 10_000)
    const next = new Date(Date.now() + 60_000)
    const row = await insertSchedule({
      flowId,
      name: 'claim',
      cron: '* * * * *',
      timezone: '',
      inputJson: 'null',
      directoryId: null,
      enabled: true,
      nextRunAt: due,
      catchUp: 'skip',
      overlap: 'skip',
    })
    const first = await claimScheduleDue(row.id, due, next)
    expect(first?.next_run_at?.getTime()).toBe(next.getTime())
    expect(await claimScheduleDue(row.id, due, next)).toBeNull()
    // 改 cron 后游标被重算，旧预期自然落空
    await runQuery(`UPDATE flow_schedules SET next_run_at = $2 WHERE id = $1::uuid`, [row.id, due])
    expect(await claimScheduleDue(row.id, next, next)).toBeNull()
    expect((await getSchedule(row.id))!.next_run_at!.getTime()).toBe(due.getTime())
    await runQuery(`DELETE FROM flow_schedules WHERE id = $1::uuid`, [row.id])
  })
})

describe('webhooks', () => {
  let token = ''

  it('maps the request body to the run input predictably', () => {
    expect(webhookBodyToInput('hello world')).toBe('hello world')
    expect(webhookBodyToInput('{"input":"from-input"}')).toBe('from-input')
    expect(webhookBodyToInput('{"input":{"nested":true}}')).toBe('{"input":{"nested":true}}')
    expect(webhookBodyToInput('[1,2,3]')).toBe('[1,2,3]')
    expect(webhookBodyToInput('   ')).toBe('')
  })

  it('PUT mints a token once; GET never returns it; the store holds only its hash', async () => {
    const put = await json(
      await app.request(`/api/v1/workflows/${flowId}/webhook`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      }),
    )
    token = put.data!.webhook.token
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(put.data!.webhook.path).toBe(`/api/v1/hooks/${token}`)
    expect(put.data!.webhook.enabled).toBe(true)

    const { records } = await runQuery<{ token_hash: string }>(
      `SELECT token_hash FROM flow_webhooks WHERE flow_id = $1::uuid`,
      [flowId],
    )
    expect(records[0]!.token_hash).toBe(hashWebhookToken(token))

    const get = await json(await app.request(`/api/v1/workflows/${flowId}/webhook`))
    expect(get.data!.webhook.enabled).toBe(true)
    expect(get.data!.webhook).not.toHaveProperty('token')
    expect(get.data!.webhook).not.toHaveProperty('path')
  })

  it('POST /hooks/:token starts an async run labelled source=webhook with the body as input', async () => {
    const res = await app.request(`/api/v1/hooks/${token}`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'webhook-payload-plain',
    })
    expect(res.status).toBe(202)
    const body = await json(res)
    expect(body.data!.runId).toBeTruthy()
    runIds.push(body.data!.runId)
    const run = await pollRun(body.data!.runId)
    expect(run.status).toBe('completed')
    expect(run.source).toBe('webhook')
    expect(run.input).toBe('webhook-payload-plain')
  })

  it('a JSON body with a string `input` field supplies the run input', async () => {
    const res = await app.request(`/api/v1/hooks/${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: 'from-json', extra: 'ignored' }),
    })
    expect(res.status).toBe(202)
    const runId = (await json(res)).data!.runId
    runIds.push(runId)
    expect((await pollRun(runId)).input).toBe('from-json')
  })

  it('a run-source header without the in-process secret is ignored (source stays canvas)', async () => {
    const res = await post(
      `/api/v1/workflows/${flowId}/run?async=1`,
      { input: 'spoof' },
      {
        'x-dagents-run-source': 'schedule',
      },
    )
    expect(res.status).toBe(200)
    const runId = (await json(res)).data!.runId
    runIds.push(runId)
    expect((await pollRun(runId)).source).toBe('canvas')
  })

  it('unknown / malformed tokens → 404; disabled → 409; oversized body → 413', async () => {
    const fire = (t: string, body = 'x'): Promise<Response> =>
      Promise.resolve(
        app.request(`/api/v1/hooks/${t}`, {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body,
        }),
      )
    expect((await fire(randomUUID().replace(/-/g, 'a').slice(0, 43))).status).toBe(404)
    expect((await fire('too-short')).status).toBe(404)

    await app.request(`/api/v1/workflows/${flowId}/webhook`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    })
    expect((await fire(token)).status).toBe(409)
    await app.request(`/api/v1/workflows/${flowId}/webhook`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })

    const tooBig = await fire(token, 'x'.repeat(WEBHOOK_MAX_BODY_BYTES + 1))
    expect(tooBig.status).toBe(413)
    expect(((await tooBig.json()) as { code?: string }).code).toBe('payload_too_large')
    // 按字节不按 UTF-16 码元：30000 个汉字 = 90000 字节（码元数在上限内，此前能起跑）
    const cjk = await fire(token, '汉'.repeat(30_000))
    expect(cjk.status).toBe(413)
    expect(((await cjk.json()) as { code?: string }).code).toBe('payload_too_large')
  })

  it('rotating invalidates the old token', async () => {
    const rotated = await json(
      await app.request(`/api/v1/workflows/${flowId}/webhook`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true, rotate: true }),
      }),
    )
    const nextToken = rotated.data!.webhook.token
    expect(nextToken).not.toBe(token)
    expect(
      (
        await app.request(`/api/v1/hooks/${token}`, {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: 'x',
        })
      ).status,
    ).toBe(404)
    token = nextToken
  })

  it('DELETE removes the hook; further triggers 404; PUT on an unknown flow 404s', async () => {
    expect(
      (await app.request(`/api/v1/workflows/${flowId}/webhook`, { method: 'DELETE' })).status,
    ).toBe(200)
    expect(
      (
        await app.request(`/api/v1/hooks/${token}`, {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: 'x',
        })
      ).status,
    ).toBe(404)
    expect(
      (await json(await app.request(`/api/v1/workflows/${flowId}/webhook`))).data!.webhook,
    ).toBeNull()
    expect(
      (
        await app.request(`/api/v1/workflows/${randomUUID()}/webhook`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ enabled: true }),
        })
      ).status,
    ).toBe(404)
  })
})

describe('scheduler against the real repository', () => {
  async function seedDue(
    nextRunAt: Date,
    enabled = true,
    policy: { catchUp?: 'skip' | 'run_once'; overlap?: 'skip' | 'allow' } = {},
  ): Promise<FlowScheduleRow> {
    return insertSchedule({
      flowId: otherFlowId,
      name: 'due',
      cron: '* * * * *',
      timezone: '',
      inputJson: 'null',
      directoryId: null,
      enabled,
      nextRunAt,
      catchUp: policy.catchUp ?? 'skip',
      overlap: policy.overlap ?? 'skip',
    })
  }
  const future = (): Date => new Date(Date.now() + 3_600_000)

  it('a due schedule within the grace window fires and its cursor moves forward', async () => {
    const row = await seedDue(new Date(Date.now() - 5_000))
    const fired: string[] = []
    // last_run_id 是 UUID 列——假 runId 也得是真 UUID
    const fakeRunId = randomUUID()
    const scheduler = createScheduler({
      fire: async (s) => (fired.push(s.id), fakeRunId),
      nextRun: () => future(),
    })
    expect(await scheduler.tick()).toMatchObject({ fired: 1, skipped: 0, failed: 0 })
    expect(fired).toEqual([row.id])
    const after = (await getSchedule(row.id))!
    expect(after.last_status).toBe('started')
    expect(after.last_run_id).toBe(fakeRunId)
    expect(after.next_run_at!.getTime()).toBeGreaterThan(Date.now())
  })

  it('a cursor that came due while the gateway was down is skipped, not backfilled', async () => {
    const row = await seedDue(new Date(Date.now() - 2 * 3_600_000))
    const fire = async (): Promise<string> => {
      throw new Error('must not fire')
    }
    const scheduler = createScheduler({ fire, nextRun: () => future() })
    expect(await scheduler.tick()).toMatchObject({ fired: 0, skipped: 1, failed: 0 })
    const after = (await getSchedule(row.id))!
    expect(after.last_status).toBe('skipped')
    expect(after.last_error).toContain('停机期间错过')
    expect(after.next_run_at!.getTime()).toBeGreaterThan(Date.now())
  })

  it('a disabled schedule is never picked up; a rejected start is recorded as failed', async () => {
    const disabled = await seedDue(new Date(Date.now() - 5_000), false)
    const failing = await seedDue(new Date(Date.now() - 5_000))
    const firedIds: string[] = []
    const scheduler = createScheduler({
      fire: async (s) => {
        firedIds.push(s.id)
        throw new Error('run gate full')
      },
      nextRun: () => future(),
    })
    expect(await scheduler.tick()).toMatchObject({ fired: 0, failed: 1 })
    expect(firedIds).toEqual([failing.id])
    expect((await getSchedule(disabled.id))!.last_status).toBeNull()
    expect((await getSchedule(failing.id))!.last_error).toBe('run gate full')
  })

  it('catch_up=run_once：停机期间错过的触发在恢复后补跑一次，记 catch_up', async () => {
    const row = await seedDue(new Date(Date.now() - 2 * 3_600_000), true, { catchUp: 'run_once' })
    const fakeRunId = randomUUID()
    const metas: Array<{ catchUp: boolean; scheduledFor: Date }> = []
    const scheduler = createScheduler({
      fire: async (_s, meta) => {
        metas.push(meta)
        return fakeRunId
      },
      nextRun: () => future(),
    })
    expect(await scheduler.tick()).toMatchObject({ fired: 1, catchUp: 1, skipped: 0, failed: 0 })
    expect(metas).toHaveLength(1)
    expect(metas[0]!.catchUp).toBe(true)
    const after = (await getSchedule(row.id))!
    expect(after.last_status).toBe('catch_up')
    expect(after.last_error).toContain('补跑')
    expect(after.last_run_id).toBe(fakeRunId)
    expect(after.next_run_at!.getTime()).toBeGreaterThan(Date.now())
  })

  it('重叠保护：上一轮 run 仍在进行则跳过并记 skipped_overlap（游标照常推进、保留 last_run_id），结束后放行', async () => {
    const prevRun = randomUUID()
    runIds.push(prevRun)
    await runQuery(
      `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at, duration_ms, cost, source)
       VALUES ($1::uuid, $2, $3::uuid, 'running', '{}'::jsonb, NULL, NOW(), 0, 0, 'schedule')`,
      [prevRun, 'overlap-probe', otherFlowId],
    )
    expect(await isRunInProgress(prevRun)).toBe(true)

    const row = await seedDue(new Date(Date.now() - 5_000))
    await runQuery(`UPDATE flow_schedules SET last_run_id = $2::uuid WHERE id = $1::uuid`, [
      row.id,
      prevRun,
    ])
    const scheduler = createScheduler({
      fire: async () => {
        throw new Error('must not fire while the previous run is in progress')
      },
      nextRun: () => future(),
    })
    expect(await scheduler.tick()).toMatchObject({ fired: 0, skipped: 1, failed: 0 })
    const after = (await getSchedule(row.id))!
    expect(after.last_status).toBe('skipped_overlap')
    expect(after.last_error).toContain('仍在进行')
    // 没起跑的触发保留上一次真正起跑的 run id；游标已推进，不会反复重试
    expect(after.last_run_id).toBe(prevRun)
    expect(after.next_run_at!.getTime()).toBeGreaterThan(Date.now())

    // 上一轮结束（含等待输入超时收敛为 failed）→ 下一次到点放行
    await runQuery(`UPDATE runs SET status = 'completed' WHERE id = $1::uuid`, [prevRun])
    expect(await isRunInProgress(prevRun)).toBe(false)
    await runQuery(`UPDATE flow_schedules SET next_run_at = $2 WHERE id = $1::uuid`, [
      row.id,
      new Date(Date.now() - 5_000),
    ])
    const fired: string[] = []
    const nextRunId = randomUUID()
    const resumed = createScheduler({
      fire: async (s) => {
        fired.push(s.id)
        return nextRunId
      },
      nextRun: () => future(),
    })
    expect(await resumed.tick()).toMatchObject({ fired: 1, skipped: 0 })
    expect(fired).toEqual([row.id])
    expect((await getSchedule(row.id))!.last_run_id).toBe(nextRunId)
  })

  it('等待输入也算「仍在进行」：挂着等人应答的 run 不会叠出新一轮', async () => {
    const runId = randomUUID()
    runIds.push(runId)
    await runQuery(
      `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at, duration_ms, cost, source)
       VALUES ($1::uuid, $2, $3::uuid, 'awaiting_input', '{}'::jsonb, NULL, NOW(), 0, 0, 'schedule')`,
      [runId, 'awaiting-probe', otherFlowId],
    )
    expect(await isRunInProgress(runId)).toBe(true)
  })
})
