/**
 * `GET /api/v1/run-events/config` 与 `POST /api/v1/run-events/test`——设置页
 * 「站外通知」状态行与「发送测试事件」的数据面。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { app } from '../app.js'

afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.DAGENTS_RUN_WEBHOOK_URL
  delete process.env.DAGENTS_RUN_WEBHOOK_SECRET
})

describe('run-events routes', () => {
  it('GET /config：未配置 / 已配置（只回 host 与是否签名）', async () => {
    expect(
      ((await (await app.request('/api/v1/run-events/config')).json()) as { data: unknown }).data,
    ).toEqual({
      configured: false,
      urlHost: null,
      signed: false,
    })
    process.env.DAGENTS_RUN_WEBHOOK_URL = 'http://127.0.0.1:9999/hook?token=xyz'
    process.env.DAGENTS_RUN_WEBHOOK_SECRET = 'k'
    expect(
      ((await (await app.request('/api/v1/run-events/config')).json()) as { data: unknown }).data,
    ).toEqual({
      configured: true,
      urlHost: '127.0.0.1:9999',
      signed: true,
    })
  })

  it('POST /test：未配置 409；配置后投递成功 200；接收端 4xx → 502', async () => {
    expect((await app.request('/api/v1/run-events/test', { method: 'POST' })).status).toBe(409)

    process.env.DAGENTS_RUN_WEBHOOK_URL = 'https://hooks.example.com/runs'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    )
    const okRes = await app.request('/api/v1/run-events/test', { method: 'POST' })
    expect(okRes.status).toBe(200)
    expect(((await okRes.json()) as { data: unknown }).data).toEqual({ delivered: true })
    const [, init] = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls[0] as [
      string,
      RequestInit,
    ]
    expect((init.headers as Record<string, string>)['x-dagents-event']).toBe('ping')

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 404 })),
    )
    expect((await app.request('/api/v1/run-events/test', { method: 'POST' })).status).toBe(502)
  })
})
