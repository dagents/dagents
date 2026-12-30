/**
 * run-events 路由——设置页「站外通知」的数据面。
 *
 *   GET  /config：未配置 / 环境变量 / 设置页保存（只回 host、是否签名、来源）
 *   PUT  /config：保存 / 校验 / 清除（2026-12-26——此前出口只能改网关 .env）
 *   POST /test  ：未配置 409；投递成功 200；接收端 4xx → 502
 *
 * 打真库 dagents_gw_test（保存走 app_settings），自清。
 */
import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest'
import { AppDataSource } from '@dagents/db'
import { app } from '../app.js'
import { deleteSetting, SETTING_KEYS } from '../repositories/app-settings.repo.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'

interface ConfigState {
  configured: boolean
  urlHost: string | null
  signed: boolean
  source: string | null
}

const getConfig = async (): Promise<ConfigState> =>
  ((await (await app.request('/api/v1/run-events/config')).json()) as { data: ConfigState }).data

const putConfig = (body: unknown) =>
  app.request('/api/v1/run-events/config', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

function cleanEnv(): void {
  delete process.env.DAGENTS_RUN_WEBHOOK_URL
  delete process.env.DAGENTS_RUN_WEBHOOK_SECRET
}

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  await deleteSetting(SETTING_KEYS.runEventsWebhook)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  cleanEnv()
  await deleteSetting(SETTING_KEYS.runEventsWebhook)
})

afterAll(async () => {
  await deleteSetting(SETTING_KEYS.runEventsWebhook)
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('GET /config', () => {
  it('未配置', async () => {
    expect(await getConfig()).toEqual({
      configured: false,
      urlHost: null,
      signed: false,
      source: null,
    })
  })

  it('环境变量配置：只回 host 与是否签名，来源标 env', async () => {
    process.env.DAGENTS_RUN_WEBHOOK_URL = 'http://127.0.0.1:9999/hook?token=xyz'
    process.env.DAGENTS_RUN_WEBHOOK_SECRET = 'k'
    expect(await getConfig()).toEqual({
      configured: true,
      urlHost: '127.0.0.1:9999',
      signed: true,
      source: 'env',
    })
  })
})

describe('PUT /config', () => {
  it('保存后：来源 db、只回 host；响应里没有完整地址与密钥', async () => {
    const res = await putConfig({
      url: 'https://hooks.example.com/t/secret-path-token',
      secret: 's3cret',
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain('secret-path-token')
    expect(text).not.toContain('s3cret')
    expect(JSON.parse(text).data).toEqual({
      configured: true,
      urlHost: 'hooks.example.com',
      signed: true,
      source: 'db',
    })
    expect(await getConfig()).toEqual({
      configured: true,
      urlHost: 'hooks.example.com',
      signed: true,
      source: 'db',
    })
  })

  it('数据库里的配置优先于环境变量', async () => {
    process.env.DAGENTS_RUN_WEBHOOK_URL = 'https://env.example.com/hook'
    await putConfig({ url: 'https://db.example.com/hook' })
    expect(await getConfig()).toMatchObject({ urlHost: 'db.example.com', source: 'db' })
  })

  it('省略 secret = 保持现有签名密钥；空串 = 不再签名', async () => {
    await putConfig({ url: 'https://hooks.example.com/a', secret: 'k1' })
    await putConfig({ url: 'https://hooks.example.com/b' })
    expect(await getConfig()).toMatchObject({ urlHost: 'hooks.example.com', signed: true })
    await putConfig({ url: 'https://hooks.example.com/b', secret: '' })
    expect(await getConfig()).toMatchObject({ signed: false })
  })

  it('非法地址 400 并说明原因；原配置不变', async () => {
    await putConfig({ url: 'https://hooks.example.com/keep' })
    for (const bad of ['not a url', 'file:///etc/passwd', 'ftp://x.example.com']) {
      const res = await putConfig({ url: bad })
      expect(res.status, bad).toBe(400)
      expect(((await res.json()) as { error: string }).error).toBeTruthy()
    }
    expect(await getConfig()).toMatchObject({ urlHost: 'hooks.example.com', source: 'db' })
  })

  it('空地址 = 清除保存的配置，此后回落环境变量', async () => {
    process.env.DAGENTS_RUN_WEBHOOK_URL = 'https://env.example.com/hook'
    await putConfig({ url: 'https://db.example.com/hook' })
    expect((await getConfig()).source).toBe('db')

    expect((await putConfig({ url: '' })).status).toBe(200)
    expect(await getConfig()).toEqual({
      configured: true,
      urlHost: 'env.example.com',
      signed: false,
      source: 'env',
    })
  })

  it('请求体不是 JSON / 字段类型不对 → 400', async () => {
    const raw = await app.request('/api/v1/run-events/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    })
    expect(raw.status).toBe(400)
    expect((await putConfig({ url: 42 })).status).toBe(400)
  })
})

describe('POST /test', () => {
  it('未配置 409；配置后投递成功 200；接收端 4xx → 502', async () => {
    expect((await app.request('/api/v1/run-events/test', { method: 'POST' })).status).toBe(409)

    await putConfig({ url: 'https://hooks.example.com/runs' })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    )
    const okRes = await app.request('/api/v1/run-events/test', { method: 'POST' })
    expect(okRes.status).toBe(200)
    expect(((await okRes.json()) as { data: unknown }).data).toEqual({ delivered: true })
    const [url, init] = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls[0] as [
      string,
      RequestInit,
    ]
    expect(url).toBe('https://hooks.example.com/runs')
    expect((init.headers as Record<string, string>)['x-dagents-event']).toBe('ping')

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 404 })),
    )
    expect((await app.request('/api/v1/run-events/test', { method: 'POST' })).status).toBe(502)
  })
})
