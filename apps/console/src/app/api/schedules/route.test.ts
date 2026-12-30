import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET as listSchedules, POST as createSchedule } from '../workflows/[id]/schedules/route'
import { POST as previewCron } from './preview/route'
import { PATCH as patchSchedule, DELETE as deleteSchedule } from './[id]/route'
import {
  GET as getWebhook,
  PUT as putWebhook,
  DELETE as deleteWebhook,
} from '../workflows/[id]/webhook/route'

/**
 * Integration tests for the schedule / webhook proxies（2026-11 后台工作流触发源）.
 * Mirrors `api/agents/route.test.ts`: `GATEWAY_URL` is repointed at a recording
 * stub per test. These routes are pure pass-throughs, so what matters is:
 *   - the upstream path (dynamic segments land where the gateway mounts them:
 *     `/api/v1/workflows/:id/{schedules,webhook}` for the flow-scoped surface,
 *     `/api/v1/schedules/{preview,:id}` for the id-scoped surface)
 *   - method + body pass through byte-for-byte
 *   - status codes pass through (201 create, 400 validation, 404 unknown)
 *   - path segments are encoded (a hostile `id` cannot rewrite the upstream path)
 *   - gateway down → clean 502
 */

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

interface Seen {
  method: string
  url: string
  body: string
}

let stub: Server | null = null

async function withRecorder(
  responses: Record<string, { status: number; body: string }>,
): Promise<Seen[]> {
  const seen: Seen[] = []
  stub = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8')
    })
    req.on('end', () => {
      const key = `${req.method} ${req.url ?? ''}`
      seen.push({ method: req.method ?? '', url: req.url ?? '', body })
      const hit = responses[key]
      res.setHeader('content-type', 'application/json')
      res.writeHead(hit?.status ?? 404)
      res.end(hit?.body ?? JSON.stringify({ success: false, error: 'stub miss' }))
    })
  })
  await new Promise<void>((resolve) => stub!.listen(0, '127.0.0.1', resolve))
  const addr = stub.address() as AddressInfo
  process.env.GATEWAY_URL = `http://127.0.0.1:${addr.port}`
  return seen
}

afterEach(async () => {
  if (stub) {
    await new Promise<void>((r) => stub!.close(() => r()))
    stub = null
  }
  delete process.env.GATEWAY_URL
})

const FLOW = '11111111-2222-4333-8444-555555555555'
const SCHED = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const flowCtx = { params: Promise.resolve({ id: FLOW }) }
const schedCtx = { params: Promise.resolve({ id: SCHED }) }
const emptyCtx = { params: Promise.resolve({} as Record<string, string>) }

const jsonReq = (url: string, method: string, body?: unknown): NextRequest =>
  new NextRequest(url, {
    method,
    ...(body !== undefined
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })

describe('/api/workflows/:id/schedules', () => {
  it('GET lists on the flow-scoped surface', async () => {
    const body = JSON.stringify({ success: true, data: { schedules: [] } })
    const seen = await withRecorder({
      [`GET /api/v1/workflows/${FLOW}/schedules`]: { status: 200, body },
    })
    const res = await listSchedules(
      jsonReq(`http://localhost/api/workflows/${FLOW}/schedules`, 'GET'),
      flowCtx,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(JSON.parse(body))
    expect(seen[0]!.url).toBe(`/api/v1/workflows/${FLOW}/schedules`)
  })

  it('POST passes the body through byte-for-byte and keeps the 201', async () => {
    const created = JSON.stringify({
      success: true,
      data: { schedule: { id: SCHED, flowId: FLOW, cron: '0 9 * * *', enabled: true } },
    })
    const seen = await withRecorder({
      [`POST /api/v1/workflows/${FLOW}/schedules`]: { status: 201, body: created },
    })
    const payload = {
      cron: '0 9 * * *',
      timezone: 'Asia/Shanghai',
      input: '每日简报',
      enabled: true,
    }
    const res = await createSchedule(
      jsonReq(`http://localhost/api/workflows/${FLOW}/schedules`, 'POST', payload),
      flowCtx,
    )
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual(JSON.parse(created))
    expect(seen[0]!.method).toBe('POST')
    expect(JSON.parse(seen[0]!.body)).toEqual(payload)
  })

  it('a gateway validation failure (400 error + detail) passes through untouched', async () => {
    const err = JSON.stringify({
      success: false,
      error: 'cron 表达式非法',
      detail: 'Unexpected character',
    })
    await withRecorder({ [`POST /api/v1/workflows/${FLOW}/schedules`]: { status: 400, body: err } })
    const res = await createSchedule(
      jsonReq(`http://localhost/api/workflows/${FLOW}/schedules`, 'POST', {
        cron: 'every tuesday',
      }),
      flowCtx,
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual(JSON.parse(err))
  })

  it('encodes the dynamic segment (a hostile id cannot rewrite the upstream path)', async () => {
    const seen = await withRecorder({})
    await listSchedules(
      jsonReq('http://localhost/api/workflows/x%2F..%2Fsecrets/schedules', 'GET'),
      { params: Promise.resolve({ id: 'x/../secrets' }) },
    )
    expect(seen[0]!.url).toBe('/api/v1/workflows/x%2F..%2Fsecrets/schedules')
  })

  it('gateway down → 502', async () => {
    process.env.GATEWAY_URL = 'http://127.0.0.1:1'
    const res = await listSchedules(
      jsonReq(`http://localhost/api/workflows/${FLOW}/schedules`, 'GET'),
      flowCtx,
    )
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ success: false, error: 'gateway unavailable' })
  })
})

describe('/api/schedules/preview', () => {
  it('POST lands on the static preview segment (not the [id] surface) with the cron body', async () => {
    const ok = JSON.stringify({
      success: true,
      data: { valid: true, next: ['2026-12-01T01:00:00.000Z'], error: null },
    })
    const seen = await withRecorder({ 'POST /api/v1/schedules/preview': { status: 200, body: ok } })
    const res = await previewCron(
      jsonReq('http://localhost/api/schedules/preview', 'POST', {
        cron: '0 9 * * *',
        timezone: '',
      }),
      emptyCtx,
    )
    expect(res.status).toBe(200)
    expect(seen[0]!.url).toBe('/api/v1/schedules/preview')
    expect(JSON.parse(seen[0]!.body)).toEqual({ cron: '0 9 * * *', timezone: '' })
    expect(await res.json()).toEqual(JSON.parse(ok))
  })
})

describe('/api/schedules/:id', () => {
  it('PATCH forwards the partial body (enabled toggle)', async () => {
    const patched = JSON.stringify({
      success: true,
      data: { schedule: { id: SCHED, enabled: false, nextRunAt: null } },
    })
    const seen = await withRecorder({
      [`PATCH /api/v1/schedules/${SCHED}`]: { status: 200, body: patched },
    })
    const res = await patchSchedule(
      jsonReq(`http://localhost/api/schedules/${SCHED}`, 'PATCH', { enabled: false }),
      schedCtx,
    )
    expect(res.status).toBe(200)
    expect(seen[0]!.method).toBe('PATCH')
    expect(seen[0]!.url).toBe(`/api/v1/schedules/${SCHED}`)
    expect(JSON.parse(seen[0]!.body)).toEqual({ enabled: false })
  })

  it('DELETE forwards and keeps a 404 for an unknown schedule', async () => {
    const seen = await withRecorder({
      [`DELETE /api/v1/schedules/${SCHED}`]: {
        status: 200,
        body: JSON.stringify({ success: true, data: { id: SCHED, deleted: true } }),
      },
    })
    const ok = await deleteSchedule(
      jsonReq(`http://localhost/api/schedules/${SCHED}`, 'DELETE'),
      schedCtx,
    )
    expect(ok.status).toBe(200)
    expect(seen[0]!.url).toBe(`/api/v1/schedules/${SCHED}`)

    const ghost = '00000000-0000-4000-8000-000000000000'
    await withRecorder({
      [`DELETE /api/v1/schedules/${ghost}`]: {
        status: 404,
        body: JSON.stringify({ success: false, error: 'schedule not found' }),
      },
    })
    const missing = await deleteSchedule(
      jsonReq(`http://localhost/api/schedules/${ghost}`, 'DELETE'),
      { params: Promise.resolve({ id: ghost }) },
    )
    expect(missing.status).toBe(404)
  })
})

describe('/api/workflows/:id/webhook', () => {
  it('GET returns the webhook (or null) untouched — a plain GET never carries the token', async () => {
    const body = JSON.stringify({
      success: true,
      data: { webhook: { flowId: FLOW, enabled: true, lastTriggeredAt: null } },
    })
    const seen = await withRecorder({
      [`GET /api/v1/workflows/${FLOW}/webhook`]: { status: 200, body },
    })
    const res = await getWebhook(
      jsonReq(`http://localhost/api/workflows/${FLOW}/webhook`, 'GET'),
      flowCtx,
    )
    expect(res.status).toBe(200)
    expect(seen[0]!.url).toBe(`/api/v1/workflows/${FLOW}/webhook`)
    expect(await res.json()).toEqual(JSON.parse(body))
  })

  it('PUT passes the body through and returns the one-time token/path from the gateway', async () => {
    const minted = JSON.stringify({
      success: true,
      data: {
        webhook: {
          flowId: FLOW,
          enabled: true,
          token: 't'.repeat(43),
          path: `/api/v1/hooks/${'t'.repeat(43)}`,
        },
      },
    })
    const seen = await withRecorder({
      [`PUT /api/v1/workflows/${FLOW}/webhook`]: { status: 200, body: minted },
    })
    const res = await putWebhook(
      jsonReq(`http://localhost/api/workflows/${FLOW}/webhook`, 'PUT', {
        enabled: true,
        rotate: true,
      }),
      flowCtx,
    )
    expect(res.status).toBe(200)
    expect(seen[0]!.method).toBe('PUT')
    expect(JSON.parse(seen[0]!.body)).toEqual({ enabled: true, rotate: true })
    expect((await res.json()).data.webhook.path).toBe(`/api/v1/hooks/${'t'.repeat(43)}`)
  })

  it('DELETE forwards; 404 when nothing is configured', async () => {
    const seen = await withRecorder({
      [`DELETE /api/v1/workflows/${FLOW}/webhook`]: {
        status: 404,
        body: JSON.stringify({ success: false, error: 'webhook not configured' }),
      },
    })
    const res = await deleteWebhook(
      jsonReq(`http://localhost/api/workflows/${FLOW}/webhook`, 'DELETE'),
      flowCtx,
    )
    expect(res.status).toBe(404)
    expect(seen[0]!.method).toBe('DELETE')
    expect(seen[0]!.url).toBe(`/api/v1/workflows/${FLOW}/webhook`)
  })
})
