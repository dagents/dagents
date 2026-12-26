import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { GET } from './route'

/**
 * `/api/runs/[runId]/files` 薄代理（2026-12-26 运行期间改动的文件）：路径段编码、
 * 上游的「前提不满足」原样回、网关不可达 → 502。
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

const ctx = (runId: string) => ({ params: Promise.resolve({ runId }) })

describe('/api/runs/[runId]/files 代理', () => {
  it('GET：打到 /api/v1/runs/:runId/files，runId 编码；前提不满足的信封原样透传', async () => {
    const seen: string[] = []
    const data = { runId: 'r1', available: false, reason: 'directory_missing', detail: '/tmp/gone' }
    await withStub((req, res) => {
      seen.push(`${req.method} ${req.url}`)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ success: true, data }))
    })
    const res = await GET(new NextRequest('http://localhost/api/runs/run 1/files'), ctx('run 1'))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual(data)
    expect(seen).toEqual(['GET /api/v1/runs/run%201/files'])
  })

  it('网关不可达 → 502（信封，不是裸文本）', async () => {
    process.env.GATEWAY_URL = 'http://127.0.0.1:9' // discard 端口：连接即拒
    const res = await GET(new NextRequest('http://localhost/api/runs/r1/files'), ctx('r1'))
    expect(res.status).toBe(502)
    expect(((await res.json()) as { success: boolean }).success).toBe(false)
  })
})
