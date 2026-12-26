import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { GET } from './route'

/**
 * `/api/directories/openers` 薄代理（2026-12-26 一键打开项目目录）：这台机器上
 * 能用的打开器。与 api/budget/route.test.ts 同款桩：GATEWAY_URL 指向桩 HTTP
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

describe('/api/directories/openers 代理', () => {
  it('GET：网关的打开器清单原样透传，打到 /api/v1/directories/openers', async () => {
    const seen: string[] = []
    const data = {
      deployment: 'native',
      platform: 'darwin',
      openers: [
        { id: 'vscode', kind: 'ide', label: 'Visual Studio Code' },
        { id: 'files', kind: 'files', label: 'Files' },
      ],
    }
    await withStub((req, res) => {
      seen.push(`${req.method} ${req.url}`)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ success: true, data }))
    })
    const res = await GET(new NextRequest('http://localhost/api/directories/openers'), routeCtx)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual(data)
    expect(seen).toEqual(['GET /api/v1/directories/openers'])
  })

  it('网关不可达 → 502（信封，不是裸文本）', async () => {
    process.env.GATEWAY_URL = 'http://127.0.0.1:9' // discard 端口：连接即拒
    const res = await GET(new NextRequest('http://localhost/api/directories/openers'), routeCtx)
    expect(res.status).toBe(502)
    expect(((await res.json()) as { success: boolean }).success).toBe(false)
  })
})
