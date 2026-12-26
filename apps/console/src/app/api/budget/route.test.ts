import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { GET, PUT } from './route'

/**
 * `/api/budget` 薄代理（2026-12-26 产品走查）：设置页「用量与成本」的花费上限
 * 读与存。与 api/run-events/route.test.ts 同款桩：GATEWAY_URL 指向桩 HTTP
 * 服务，钉住透传与「网关不可达 → 502」。
 */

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

afterEach(async () => {
  if (stub) {
    await new Promise<void>((r) => stub!.close(() => r()))
    stub = null
  }
  delete process.env.GATEWAY_URL
})

const routeCtx = { params: Promise.resolve({} as Record<string, string>) }

describe('/api/budget 代理', () => {
  it('GET：网关的预算状态原样透传，打到 /api/v1/budget', async () => {
    const seen: string[] = []
    const data = {
      limits: { dailyUsd: 5, monthlyUsd: null },
      todayUsd: 5.32,
      monthUsd: 40.2,
      exceeded: {
        window: 'day',
        limitUsd: 5,
        spentUsd: 5.32,
        resetsAt: '2026-12-27T00:00:00.000Z',
      },
      unpricedEvents: 0,
      resetsAt: { day: '2026-12-27T00:00:00.000Z', month: '2027-01-01T00:00:00.000Z' },
    }
    await withStub((req, res) => {
      seen.push(`${req.method} ${req.url}`)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ success: true, data }))
    })
    const res = await GET(new NextRequest('http://localhost/api/budget'), routeCtx)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual(data)
    expect(seen).toEqual(['GET /api/v1/budget'])
  })

  it('PUT：请求体原样转到网关，400 的原因原样回', async () => {
    const seen: Array<{ method: string; url: string; body: string }> = []
    await withStub((req, res) => {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        seen.push({ method: req.method ?? '', url: req.url ?? '', body })
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            success: false,
            error: '上限须是 0 到 1000000 之间的美元金额（留空 = 不限）',
          }),
        )
      })
    })
    const res = await PUT(
      new NextRequest('http://localhost/api/budget', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dailyUsd: -1 }),
      }),
      routeCtx,
    )
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toContain('留空 = 不限')
    expect(seen).toEqual([{ method: 'PUT', url: '/api/v1/budget', body: '{"dailyUsd":-1}' }])
  })

  it('网关不可达 → 502（信封，不是裸文本）', async () => {
    process.env.GATEWAY_URL = 'http://127.0.0.1:9' // discard 端口：连接即拒
    const res = await GET(new NextRequest('http://localhost/api/budget'), routeCtx)
    expect(res.status).toBe(502)
    expect(((await res.json()) as { success: boolean }).success).toBe(false)
  })
})
