import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from './route'
import { GET as getStats } from './stats/route'

/**
 * Integration tests for the `/api/runs` + `/api/runs/stats` proxies（2026-11 全局
 * 运行页）. Mirrors `api/agents/route.test.ts`: `GATEWAY_URL` is repointed at a
 * stub HTTP server (or a dead port) per test. Coverage:
 *  - gateway unreachable → 502 (sanitized envelope, not an unhandled 500)
 *  - every list query param (`limit` / `offset` / `status` / `source` / `flowId`)
 *    reaches the gateway verbatim — the runs page's filters depend on it
 *  - the list envelope passes through unchanged (`data` is an array, pagination
 *    beacons sit beside it)
 *  - upstream non-2xx passes through with status + body
 *  - `/stats` forwards to `/api/v1/runs/stats` (not swallowed by `/api/v1/runs`)
 */

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

interface Seen {
  method: string
  url: string
  body: string
  runId: string
}

let stub: Server | null = null

async function withStub(
  handler: (
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
  ) => void,
): Promise<void> {
  stub = createServer(handler)
  await new Promise<void>((resolve) => stub!.listen(0, '127.0.0.1', resolve))
  const addr = stub.address() as AddressInfo
  process.env.GATEWAY_URL = `http://127.0.0.1:${addr.port}`
}

/** 起一个记录式桩：按 (method, path) 回放状态码与响应体。 */
async function withRecorder(
  responses: Record<string, { status: number; body: string }>,
): Promise<Seen[]> {
  const seen: Seen[] = []
  await withStub((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8')
    })
    req.on('end', () => {
      const url = req.url ?? ''
      const rid = req.headers['x-run-id']
      seen.push({
        method: req.method ?? '',
        url,
        body,
        runId: Array.isArray(rid) ? (rid[0] ?? '') : (rid ?? ''),
      })
      const hit = responses[`${req.method} ${url}`]
      res.setHeader('content-type', 'application/json')
      res.writeHead(hit?.status ?? 404)
      res.end(hit?.body ?? JSON.stringify({ success: false, error: 'stub miss' }))
    })
  })
  return seen
}

afterEach(async () => {
  if (stub) {
    await new Promise<void>((r) => stub!.close(() => r()))
    stub = null
  }
  delete process.env.GATEWAY_URL
})

const routeCtx = { params: Promise.resolve({} as Record<string, string>) }

const listEnvelope = JSON.stringify({
  success: true,
  data: [{ runId: 'r1', flowId: 'f1', status: 'running', source: 'schedule' }],
  offset: 50,
  hasMore: true,
})

describe('GET /api/runs', () => {
  it('returns 502 when the gateway is unreachable (this endpoint is polled — no raw 500)', async () => {
    process.env.GATEWAY_URL = 'http://127.0.0.1:1'
    const res = await GET(new NextRequest('http://localhost/api/runs'), routeCtx)
    expect(res.status).toBe(502)
    const json = await res.json()
    expect(json).toEqual({ success: false, error: 'gateway unavailable' })
  })

  it('forwards every list filter verbatim (limit / offset / status / source / flowId)', async () => {
    const seen = await withRecorder({
      'GET /api/v1/runs?limit=50&offset=50&status=pending%2Crunning&source=all&flowId=f1': {
        status: 200,
        body: listEnvelope,
      },
    })
    const res = await GET(
      new NextRequest(
        'http://localhost/api/runs?limit=50&offset=50&status=pending%2Crunning&source=all&flowId=f1',
      ),
      routeCtx,
    )
    expect(res.status).toBe(200)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.method).toBe('GET')
    expect(seen[0]!.url).toBe(
      '/api/v1/runs?limit=50&offset=50&status=pending%2Crunning&source=all&flowId=f1',
    )
    expect(res.headers.get('content-type')).toBe('application/json')
  })

  it('passes the list envelope through unchanged (data is an array; offset/hasMore are siblings)', async () => {
    await withRecorder({
      'GET /api/v1/runs': { status: 200, body: listEnvelope },
    })
    const res = await GET(new NextRequest('http://localhost/api/runs'), routeCtx)
    expect(await res.json()).toEqual(JSON.parse(listEnvelope))
  })

  it('threads x-run-id through (caller-supplied or generated)', async () => {
    const seen = await withRecorder({ 'GET /api/v1/runs': { status: 200, body: listEnvelope } })
    await GET(
      new NextRequest('http://localhost/api/runs', { headers: { 'x-run-id': 'run-runs-1' } }),
      routeCtx,
    )
    await GET(new NextRequest('http://localhost/api/runs'), routeCtx)
    expect(seen[0]!.runId).toBe('run-runs-1')
    expect(seen[1]!.runId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  })

  it('forwards an upstream non-2xx as-is (status + body)', async () => {
    await withRecorder({
      'GET /api/v1/runs': {
        status: 500,
        body: JSON.stringify({ success: false, error: '运行历史查询失败' }),
      },
    })
    const res = await GET(new NextRequest('http://localhost/api/runs'), routeCtx)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ success: false, error: '运行历史查询失败' })
  })
})

describe('GET /api/runs/stats', () => {
  it('forwards to /api/v1/runs/stats and returns the activity watermark untouched', async () => {
    const seen = await withRecorder({
      'GET /api/v1/runs/stats': {
        status: 200,
        body: JSON.stringify({ success: true, data: { active: 2, awaiting: 1 } }),
      },
    })
    const res = await getStats(new NextRequest('http://localhost/api/runs/stats'), routeCtx)
    expect(res.status).toBe(200)
    expect(seen[0]!.url).toBe('/api/v1/runs/stats')
    expect(await res.json()).toEqual({ success: true, data: { active: 2, awaiting: 1 } })
  })

  it('returns 502 when the gateway is unreachable', async () => {
    process.env.GATEWAY_URL = 'http://127.0.0.1:1'
    const res = await getStats(new NextRequest('http://localhost/api/runs/stats'), routeCtx)
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ success: false, error: 'gateway unavailable' })
  })
})
