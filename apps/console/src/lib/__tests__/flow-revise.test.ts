/**
 * lib/flow-revise 单测（2026-12-26，对结果提意见）：URL 与请求体契约、信封解包、
 * 错误归类（validation / too_large / engine / gateway）。
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { reviseFlow, ReviseError } from '@/lib/flow-revise'

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function stub(reply: () => Response): Array<{ url: string; method: string; body: any }> {
  const calls: Array<{ url: string; method: string; body: any }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : null,
      })
      return reply()
    }),
  )
  return calls
}

afterEach(() => vi.unstubAllGlobals())

describe('reviseFlow', () => {
  it('POST /api/workflows/:id/revise，意见去空白、带上反馈针对的运行', async () => {
    const calls = stub(() =>
      json(200, {
        success: true,
        data: { status: 'revised', changes: ['改了撰写'], changedNodeIds: ['writer'] },
      }),
    )
    const out = await reviseFlow('flow 1', { feedback: '  短一点  ', basedOnRunId: 'run-9' })
    expect(out).toEqual({ status: 'revised', changes: ['改了撰写'], changedNodeIds: ['writer'] })
    expect(calls[0]!.url).toBe('/api/workflows/flow%201/revise')
    expect(calls[0]!.method).toBe('POST')
    expect(calls[0]!.body).toEqual({ feedback: '短一点', basedOnRunId: 'run-9' })
  })

  it('unchanged 原样透出；缺省字段补空数组', async () => {
    stub(() =>
      json(200, { success: true, data: { status: 'unchanged', changes: ['流程无需修改'] } }),
    )
    expect(await reviseFlow('f', { feedback: 'x' })).toEqual({
      status: 'unchanged',
      changes: ['流程无需修改'],
      changedNodeIds: [],
    })
  })

  it('错误归类：422 校验 / 422 太大 / 502 模型 / 其余网关；都带原因', async () => {
    stub(() =>
      json(422, {
        success: false,
        error: '没过校验',
        stage: 'validation',
        validationErrors: ['[a] x'],
      }),
    )
    await expect(reviseFlow('f', { feedback: 'x' })).rejects.toMatchObject({
      kind: 'validation',
      reason: '没过校验',
      validationErrors: ['[a] x'],
      status: 422,
    })
    stub(() => json(422, { success: false, error: '流程太大', stage: 'too_large' }))
    await expect(reviseFlow('f', { feedback: 'x' })).rejects.toMatchObject({
      kind: 'too_large',
      reason: '流程太大',
    })
    stub(() => json(502, { success: false, error: '按意见修改失败: boom', stage: 'llm' }))
    await expect(reviseFlow('f', { feedback: 'x' })).rejects.toMatchObject({
      kind: 'engine',
      reason: '按意见修改失败: boom',
    })
    stub(() => json(422, { success: false, error: '这次运行不属于该流程' }))
    const err = await reviseFlow('f', { feedback: 'x', basedOnRunId: 'r' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ReviseError)
    expect(err).toMatchObject({ kind: 'gateway', reason: '这次运行不属于该流程' })
    stub(() => json(500, { success: false }))
    await expect(reviseFlow('f', { feedback: 'x' })).rejects.toMatchObject({
      kind: 'gateway',
      reason: 'HTTP 500',
    })
  })

  it('网关不可达 → gateway 类错误；调用方主动中止则原样抛出', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    await expect(reviseFlow('f', { feedback: 'x' })).rejects.toMatchObject({
      kind: 'gateway',
      status: 0,
    })
    const controller = new AbortController()
    controller.abort()
    // 桩不看 signal、照样抛网络错——但调用方已经主动中止，就不该再包装成给用户看的网关错误
    const err = await reviseFlow('f', { feedback: 'x' }, controller.signal).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(TypeError)
    expect(err).not.toBeInstanceOf(ReviseError)
  })
})
