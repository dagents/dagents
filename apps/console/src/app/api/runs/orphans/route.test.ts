import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { GET, DELETE } from './route'

/**
 * `/api/runs/orphans` 薄代理（2026-12-26 产品走查）：运行页「清除已删除流程
 * 留下的运行记录」——GET 读条数、DELETE 清除。静态段 `/api/runs/orphans`
 * 必须先于 `/api/runs/[runId]` 匹配（否则「清除」会变成删除 id 为
 * "orphans" 的那条运行），所以钉住两条上游路径各自成立。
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

describe('/api/runs/orphans 代理', () => {
  it('GET：读条数，打到 /api/v1/runs/orphans/count', async () => {
    const seen: string[] = []
    await withStub((req, res) => {
      seen.push(`${req.method} ${req.url}`)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ success: true, data: { count: 3 } }))
    })
    const res = await GET(new NextRequest('http://localhost/api/runs/orphans'), routeCtx)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual({ count: 3 })
    expect(seen).toEqual(['GET /api/v1/runs/orphans/count'])
  })

  it('DELETE：清除，打到 /api/v1/runs/orphans，删了几条原样回', async () => {
    const seen: string[] = []
    await withStub((req, res) => {
      seen.push(`${req.method} ${req.url}`)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ success: true, data: { deleted: 2 } }))
    })
    const res = await DELETE(
      new NextRequest('http://localhost/api/runs/orphans', { method: 'DELETE' }),
      routeCtx,
    )
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual({ deleted: 2 })
    expect(seen).toEqual(['DELETE /api/v1/runs/orphans'])
  })

  it('网关不可达 → 502（信封，不是裸文本）', async () => {
    process.env.GATEWAY_URL = 'http://127.0.0.1:9' // discard 端口：连接即拒
    const res = await GET(new NextRequest('http://localhost/api/runs/orphans'), routeCtx)
    expect(res.status).toBe(502)
    expect(((await res.json()) as { success: boolean }).success).toBe(false)
  })
})
