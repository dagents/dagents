import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DELETE, GET } from './route'
import { GET as getResult } from './result/route'

/**
 * `/api/runs/[runId]` 薄代理（2026-12-26 产品走查）：运行页删除一条运行记录
 * 与行内看产出。与 api/budget/route.test.ts 同款桩：GATEWAY_URL 指向桩 HTTP
 * 服务，钉住「路径段按 runId 拼、状态码与信封原样透传、网关不可达 → 502」。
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
const reply = (res: import('node:http').ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

describe('/api/runs/[runId] 代理', () => {
  it('DELETE：打到 /api/v1/runs/:id，成功信封原样回', async () => {
    const seen: string[] = []
    await withStub((req, res) => {
      seen.push(`${req.method} ${req.url}`)
      reply(res, 200, { success: true, data: { runId: 'run-9', deleted: true } })
    })
    const res = await DELETE(
      new NextRequest('http://localhost/api/runs/run-9', { method: 'DELETE' }),
      ctx('run-9'),
    )
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual({
      runId: 'run-9',
      deleted: true,
    })
    expect(seen).toEqual(['DELETE /api/v1/runs/run-9'])
  })

  it('DELETE：在途的 409 原样透传（前端据此提示先取消）', async () => {
    await withStub((_req, res) =>
      reply(res, 409, {
        success: false,
        error: '运行仍在进行（或正在等待输入）——先取消，收尾后再删除',
      }),
    )
    const res = await DELETE(
      new NextRequest('http://localhost/api/runs/run-live', { method: 'DELETE' }),
      ctx('run-live'),
    )
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toContain('先取消')
  })

  it('GET result：打到 /api/v1/runs/:id/result，终稿与产出清单原样透传', async () => {
    const seen: string[] = []
    const data = {
      runId: 'run-9',
      flowId: 'flow-1',
      flowName: 'Alpha',
      status: 'completed',
      final: { text: '终稿正文', truncated: false, chars: 4 },
      finalNote: null,
      deliverables: [{ nodeId: 'draft', text: { text: '节点产出', truncated: false, chars: 4 } }],
      deliverablesTruncated: false,
    }
    await withStub((req, res) => {
      seen.push(`${req.method} ${req.url}`)
      reply(res, 200, { success: true, data })
    })
    const res = await getResult(
      new NextRequest('http://localhost/api/runs/run-9/result'),
      ctx('run-9'),
    )
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual(data)
    expect(seen).toEqual(['GET /api/v1/runs/run-9/result'])
  })

  it('GET：打到 /api/v1/runs/:id（运行现场页的元信息），行原样透传；404 透传', async () => {
    const seen: string[] = []
    const data = { runId: 'run-9', flowId: 'flow-1', flowName: 'Alpha', status: 'completed' }
    await withStub((req, res) => {
      seen.push(`${req.method} ${req.url}`)
      reply(res, 200, { success: true, data })
    })
    const res = await GET(new NextRequest('http://localhost/api/runs/run-9'), ctx('run-9'))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual(data)
    expect(seen).toEqual(['GET /api/v1/runs/run-9'])

    await withStub((_req, res) => reply(res, 404, { success: false, error: 'run not found' }))
    const missing = await GET(new NextRequest('http://localhost/api/runs/run-404'), ctx('run-404'))
    expect(missing.status).toBe(404)
    expect(((await missing.json()) as { success: boolean }).success).toBe(false)
  })

  it('网关不可达 → 502（信封，不是裸文本）', async () => {
    process.env.GATEWAY_URL = 'http://127.0.0.1:9' // discard 端口：连接即拒
    const res = await getResult(
      new NextRequest('http://localhost/api/runs/run-9/result'),
      ctx('run-9'),
    )
    expect(res.status).toBe(502)
    expect(((await res.json()) as { success: boolean }).success).toBe(false)
  })
})
