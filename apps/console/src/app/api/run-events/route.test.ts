import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { GET, PUT } from './config/route'
import { POST } from './test/route'

/**
 * `/api/run-events/*` 薄代理（案例盈利轮 R3）：设置页「站外通知」状态行与
 * 「发送测试事件」的数据面；PUT 是设置页保存入口（2026-12-26）。与
 * api/agents/route.test.ts 同款桩：GATEWAY_URL 指向桩 HTTP 服务，钉住透传与
 * 「网关不可达 → 502」。
 */

let stub: Server | null = null

async function withStub(
  handler: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void,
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

describe('/api/run-events 代理', () => {
  it('GET /config：网关 200 信封原样透传（POST 不被接）', async () => {
    const seen: string[] = []
    await withStub((req, res) => {
      seen.push(`${req.method} ${req.url}`)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ success: true, data: { configured: true, urlHost: 'hooks.example.com', signed: true } }))
    })
    const res = await GET(new NextRequest('http://localhost/api/run-events/config'), routeCtx)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual({
      configured: true,
      urlHost: 'hooks.example.com',
      signed: true,
    })
    expect(seen).toEqual(['GET /api/v1/run-events/config'])
  })

  it('PUT /config：请求体原样转到网关，400 的原因原样回', async () => {
    const seen: Array<{ method: string; url: string; body: string }> = []
    await withStub((req, res) => {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        seen.push({ method: req.method ?? '', url: req.url ?? '', body })
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ success: false, error: '地址必须以 http:// 或 https:// 开头' }))
      })
    })
    const res = await PUT(
      new NextRequest('http://localhost/api/run-events/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'file:///etc/passwd', secret: 'k' }),
      }),
      routeCtx,
    )
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toContain('http://')
    expect(seen).toEqual([
      {
        method: 'PUT',
        url: '/api/v1/run-events/config',
        body: JSON.stringify({ url: 'file:///etc/passwd', secret: 'k' }),
      },
    ])
  })

  it('POST /test：以 POST 打到网关的 /api/v1/run-events/test，409/502 原样回', async () => {
    await withStub((req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(404)
        res.end()
        return
      }
      res.writeHead(409, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ success: false, error: '未配置 DAGENTS_RUN_WEBHOOK_URL' }))
    })
    const res = await POST(new NextRequest('http://localhost/api/run-events/test', { method: 'POST' }), routeCtx)
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toContain('DAGENTS_RUN_WEBHOOK_URL')
  })

  it('网关不可达 → 502（不出内部连接串）', async () => {
    process.env.GATEWAY_URL = 'http://127.0.0.1:1'
    const res = await GET(new NextRequest('http://localhost/api/run-events/config'), routeCtx)
    expect(res.status).toBe(502)
    expect(((await res.json()) as { error: string }).error).toBe('gateway unavailable')
  })
})
