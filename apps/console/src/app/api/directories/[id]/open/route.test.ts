import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { POST } from './route'

/**
 * `/api/directories/[id]/open` 薄代理（2026-12-26 一键打开项目目录）。与
 * api/budget/route.test.ts 同款桩：钉住路径段编码、body 原样透传、上游错误
 * （410 目录已不在磁盘上）原样回、网关不可达 → 502。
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

const ctx = (id: string): { params: Promise<Record<string, string>> } => ({
  params: Promise.resolve({ id }),
})

const call = (id: string, body: unknown): Promise<Response> =>
  POST(
    new NextRequest(`http://localhost/api/directories/${id}/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    ctx(id),
  )

describe('/api/directories/[id]/open 代理', () => {
  it('POST：目录 id 编码后打到 /api/v1/directories/:id/open，body 原样透传', async () => {
    const seen: Array<{ method: string; url: string; body: string }> = []
    await withStub((req, res) => {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        seen.push({ method: req.method ?? '', url: req.url ?? '', body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ success: true, data: { opened: true, opener: 'vscode' } }))
      })
    })
    const res = await call('dir 1', { opener: 'vscode', reveal: 'docs/a.md' })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { opened: boolean } }).data.opened).toBe(true)
    expect(seen).toEqual([
      {
        method: 'POST',
        url: '/api/v1/directories/dir%201/open',
        body: '{"opener":"vscode","reveal":"docs/a.md"}',
      },
    ])
  })

  it('上游 410（目录已不在磁盘上）：状态码与原因原样回', async () => {
    await withStub((req, res) => {
      req.on('data', () => {})
      req.on('end', () => {
        res.writeHead(410, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            success: false,
            error: 'directory missing',
            code: 'directory_missing',
            detail: '目录已不在磁盘上：/tmp/gone',
          }),
        )
      })
    })
    const res = await call('d1', { opener: 'vscode' })
    expect(res.status).toBe(410)
    const body = (await res.json()) as { success: boolean; code: string; detail: string }
    expect(body.success).toBe(false)
    expect(body.code).toBe('directory_missing')
    expect(body.detail).toContain('目录已不在磁盘上')
  })

  it('网关不可达 → 502（信封，不是裸文本）', async () => {
    process.env.GATEWAY_URL = 'http://127.0.0.1:9' // discard 端口：连接即拒
    const res = await call('d1', { opener: 'vscode' })
    expect(res.status).toBe(502)
    expect(((await res.json()) as { success: boolean }).success).toBe(false)
  })
})
