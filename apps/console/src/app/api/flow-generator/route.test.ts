import { describe, it, expect, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { POST } from './route'

/**
 * `/api/flow-generator`（一句话生成）的失败信封透传（2026-12-31 产品经理走查
 * 第 3 轮 P1）。对话框的人话层按网关的 `stage` 分叉（llm = 模型没答上来 →
 * 「去设置」；validation = 把需求说具体），此前 BFF 的非 2xx 分支只回 error——
 * stage 在这一跳被丢掉，对话框永远落 default（没有任何提示与按钮）。单测当时
 * 直接喂带 stage 的 body，所以全绿；这里钉住的是 BFF 这一跳。
 *
 * 桩与 api/workflows/[id]/revise/route.test.ts 同款：GATEWAY_URL 指向桩 HTTP 服务。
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

const call = (body: string) =>
  POST(new NextRequest('http://localhost/api/flow-generator', { method: 'POST', body }))

const json =
  (status: number, payload: unknown) =>
  (_req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): void => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(payload))
  }

describe('/api/flow-generator 失败信封', () => {
  it('502 + stage: llm（没模型 / 模型没答上来）→ stage 原样带回', async () => {
    await withStub(
      json(502, {
        success: false,
        error: '工作流生成失败: Error: CLI 生成失败：claude spawn failed: spawn claude ENOENT',
        stage: 'llm',
        engine: null,
      }),
    )
    const res = await call(JSON.stringify({ question: '写一份周报' }))
    expect(res.status).toBe(502)
    const body = (await res.json()) as { success: boolean; error: string; stage?: string }
    expect(body.success).toBe(false)
    expect(body.error).toContain('claude spawn failed')
    expect(body.stage).toBe('llm')
  })

  it('422 + stage: validation + validationErrors → 都带回（422 的 stage 缺省也补成 validation）', async () => {
    await withStub(
      json(422, {
        success: false,
        error: '没过校验',
        stage: 'validation',
        validationErrors: ['[a] 缺 start', 42],
      }),
    )
    const res = await call(JSON.stringify({ question: '写一份周报' }))
    expect(res.status).toBe(422)
    const body = (await res.json()) as {
      stage?: string
      validationErrors?: string[]
      error: string
    }
    expect(body.stage).toBe('validation')
    // 只保留字符串条目
    expect(body.validationErrors).toEqual(['[a] 缺 start'])
    expect(body.error).toContain('生成的流程未通过校验')

    // 旧网关的 422 不带 stage
    await withStub(json(422, { success: false, error: '没过校验' }))
    const legacy = await call(JSON.stringify({ question: '写一份周报' }))
    expect(((await legacy.json()) as { stage?: string }).stage).toBe('validation')
  })

  it('502 + stage: too_large → 原样带回；网关不可达 → 502 不带 stage', async () => {
    await withStub(json(502, { success: false, error: 'too large', stage: 'too_large' }))
    const res = await call(JSON.stringify({ question: '写一份周报' }))
    expect(((await res.json()) as { stage?: string }).stage).toBe('too_large')

    if (stub) {
      await new Promise<void>((r) => stub!.close(() => r()))
      stub = null
    }
    // 没有桩在听：连接被拒 → 502
    const down = await call(JSON.stringify({ question: '写一份周报' }))
    expect(down.status).toBe(502)
    expect(((await down.json()) as { stage?: string }).stage).toBeUndefined()
  })
})
