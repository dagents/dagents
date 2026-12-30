import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { POST } from './route'

/**
 * `/api/workflows/[id]/revise` 薄代理（对结果提意见，2026-12-26）。与
 * api/runs/[runId]/route.test.ts 同款桩：GATEWAY_URL 指向桩 HTTP 服务，钉住
 * 「路径段按 id 拼、请求体原样转、状态码与信封透传、网关不可达 → 502」。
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

const ID = '11111111-1111-4111-8111-111111111111'
const call = (id: string, body: string) =>
  POST(new NextRequest(`http://localhost/api/workflows/${id}/revise`, { method: 'POST', body }), {
    params: Promise.resolve({ id }),
  })

describe('/api/workflows/[id]/revise 代理', () => {
  it('打到 /api/v1/workflows/:id/revise，意见原样转、信封原样回', async () => {
    const seen: Array<{ method?: string; url?: string; body: string }> = []
    const data = { status: 'revised', changes: ['改了撰写'], changedNodeIds: ['writer'] }
    await withStub((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ success: true, data }))
      })
    })
    const res = await call(ID, JSON.stringify({ feedback: '短一点', basedOnRunId: 'run-1' }))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual(data)
    expect(seen[0]).toMatchObject({ method: 'POST', url: `/api/v1/workflows/${ID}/revise` })
    expect(JSON.parse(seen[0]!.body)).toEqual({ feedback: '短一点', basedOnRunId: 'run-1' })
  })

  it('网关的 422（校验不过）与 502（模型失败）原样透传——前端据此归类', async () => {
    await withStub((_req, res) => {
      res.writeHead(422, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          success: false,
          error: '没过校验',
          stage: 'validation',
          validationErrors: ['[a]'],
        }),
      )
    })
    const bad = await call(ID, '{"feedback":"x"}')
    expect(bad.status).toBe(422)
    expect(((await bad.json()) as { stage: string }).stage).toBe('validation')
  })

  it('id 不合法 → 400，不出网；网关不可达 → 502', async () => {
    const invalid = await call('not-a-uuid', '{"feedback":"x"}')
    expect(invalid.status).toBe(400)
    process.env.GATEWAY_URL = 'http://127.0.0.1:9'
    const down = await call(ID, '{"feedback":"x"}')
    expect(down.status).toBe(502)
    expect(((await down.json()) as { success: boolean }).success).toBe(false)
  })
})
