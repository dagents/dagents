import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { GET } from './route'

/**
 * `/api/runs/[runId]/files/content?path=` 薄代理（2026-12-26）：查询串原样转给
 * 网关、上游的 404 / 415 原样回、网关不可达 → 502。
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

describe('/api/runs/[runId]/files/content 代理', () => {
  it('GET：查询串（已编码的 path）原样转给 /api/v1/runs/:runId/files/content', async () => {
    const seen: string[] = []
    const data = { path: 'docs/a b.md', kind: 'markdown', size: 3, truncated: false, text: '# a' }
    await withStub((req, res) => {
      seen.push(`${req.method} ${req.url}`)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ success: true, data }))
    })
    const res = await GET(
      new NextRequest('http://localhost/api/runs/r1/files/content?path=docs%2Fa%20b.md'),
      ctx('r1'),
    )
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual(data)
    expect(seen).toEqual(['GET /api/v1/runs/r1/files/content?path=docs%2Fa%20b.md'])
  })

  it('上游 415（这类文件不提供预览）：状态码与原因原样回', async () => {
    await withStub((req, res) => {
      req.on('data', () => {})
      req.on('end', () => {
        res.writeHead(415, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            success: false,
            error: '这类文件不提供预览：.env',
            code: 'not_previewable',
          }),
        )
      })
    })
    const res = await GET(
      new NextRequest('http://localhost/api/runs/r1/files/content?path=.env'),
      ctx('r1'),
    )
    expect(res.status).toBe(415)
    const body = (await res.json()) as { success: boolean; code: string }
    expect(body.success).toBe(false)
    expect(body.code).toBe('not_previewable')
  })

  it('网关不可达 → 502（信封，不是裸文本）', async () => {
    process.env.GATEWAY_URL = 'http://127.0.0.1:9' // discard 端口：连接即拒
    const res = await GET(
      new NextRequest('http://localhost/api/runs/r1/files/content?path=a.md'),
      ctx('r1'),
    )
    expect(res.status).toBe(502)
    expect(((await res.json()) as { success: boolean }).success).toBe(false)
  })
})
