/**
 * lib/directories.ts 的一键打开部分（2026-12-26）：边界归一、打开器清单的模块级
 * 缓存、POST 体、失败原因（网关给的 detail 一句人话 + 机器可读 code）、菜单项
 * 文案按网关所在机器的平台叫文件管理器的名字。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  DirectoryOpenError,
  fetchDirectoryOpeners,
  normalizeDirectoryOpeners,
  openDirectory,
  openerMenuItemLabel,
  resetDirectoryOpenersCacheForTests,
} from '@/lib/directories'

const t = (key: string, params?: Record<string, string | number>): string =>
  params ? key.replace(/\{(\w+)\}/g, (_m, k: string) => String(params[k])) : key

let originalFetch: typeof globalThis.fetch
let calls: Array<{ url: string; method: string; body: unknown }>

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const OPENERS = {
  deployment: 'native',
  platform: 'darwin',
  openers: [
    { id: 'vscode', kind: 'ide', label: 'Visual Studio Code' },
    { id: 'files', kind: 'files', label: 'Files' },
  ],
}

beforeEach(() => {
  resetDirectoryOpenersCacheForTests()
  calls = []
  originalFetch = globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

function stubFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : null,
    })
    return handler(url, init)
  }) as typeof globalThis.fetch
}

describe('normalizeDirectoryOpeners', () => {
  it('合法清单原样保留；形状不对的项丢掉；deployment / platform 缺席取本机', () => {
    expect(normalizeDirectoryOpeners(OPENERS)).toEqual(OPENERS)
    expect(
      normalizeDirectoryOpeners({
        deployment: 'docker',
        platform: 'win32',
        openers: [
          { id: 'zed', kind: 'ide' },
          { id: 'x', kind: 'terminal' },
          { kind: 'ide' },
          null,
          'junk',
        ],
      }),
    ).toEqual({
      deployment: 'docker',
      platform: 'win32',
      openers: [{ id: 'zed', kind: 'ide', label: 'zed' }],
    })
    expect(normalizeDirectoryOpeners(null)).toEqual({
      deployment: 'native',
      platform: '',
      openers: [],
    })
  })
})

describe('fetchDirectoryOpeners', () => {
  it('模块级缓存：一分钟内多个组件挂载只探一次；钩子可清', async () => {
    stubFetch(() => json(200, { success: true, data: OPENERS }))
    expect(await fetchDirectoryOpeners()).toEqual(OPENERS)
    await fetchDirectoryOpeners()
    await fetchDirectoryOpeners()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('/api/directories/openers')
    resetDirectoryOpenersCacheForTests()
    await fetchDirectoryOpeners()
    expect(calls).toHaveLength(2)
  })

  it('读失败就抛出去（调用方决定渲染不渲染）；失败不进缓存', async () => {
    stubFetch(() => json(502, { success: false, error: 'gateway unavailable' }))
    await expect(fetchDirectoryOpeners()).rejects.toThrow('directory openers failed (502)')
    stubFetch(() => json(200, { success: true, data: OPENERS }))
    expect(await fetchDirectoryOpeners()).toEqual(OPENERS)
  })
})

describe('openDirectory', () => {
  it('POST 打开器 id；目录 id 做 URL 编码；reveal 只在给了时带上', async () => {
    stubFetch(() => json(200, { success: true, data: { opened: true } }))
    await openDirectory('d 1', { opener: 'vscode' })
    await openDirectory('d1', { opener: 'files', reveal: 'docs/a.md' })
    expect(calls).toEqual([
      { url: '/api/directories/d%201/open', method: 'POST', body: { opener: 'vscode' } },
      {
        url: '/api/directories/d1/open',
        method: 'POST',
        body: { opener: 'files', reveal: 'docs/a.md' },
      },
    ])
  })

  it('失败：网关的 detail 是给用户看的一句，code 单独带出；没有 detail 退回 error，再没有退回状态码', async () => {
    let reply = json(410, {
      success: false,
      error: 'directory missing',
      code: 'directory_missing',
      detail: '目录已不在磁盘上：/tmp/gone',
    })
    stubFetch(() => reply)
    const err = await openDirectory('d1', { opener: 'vscode' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DirectoryOpenError)
    expect((err as DirectoryOpenError).message).toBe('目录已不在磁盘上：/tmp/gone')
    expect(err as DirectoryOpenError).toMatchObject({ status: 410, code: 'directory_missing' })

    reply = json(502, { success: false, error: 'gateway unavailable' })
    await expect(openDirectory('d1', { opener: 'vscode' })).rejects.toMatchObject({
      message: 'gateway unavailable',
      code: null,
    })
    reply = new Response('<html>bad gateway</html>', { status: 502 })
    await expect(openDirectory('d1', { opener: 'vscode' })).rejects.toMatchObject({
      message: 'HTTP 502',
    })
  })
})

describe('openerMenuItemLabel', () => {
  it('IDE 是「用 X 打开」；文件管理器按网关所在机器的平台叫名字', () => {
    expect(openerMenuItemLabel({ kind: 'ide', label: 'Cursor' }, 'win32', t)).toBe('用 Cursor 打开')
    expect(openerMenuItemLabel({ kind: 'files', label: 'Files' }, 'darwin', t)).toBe('在访达中打开')
    expect(openerMenuItemLabel({ kind: 'files', label: 'Files' }, 'win32', t)).toBe(
      '在资源管理器中打开',
    )
    expect(openerMenuItemLabel({ kind: 'files', label: 'Files' }, 'linux', t)).toBe(
      '在文件管理器中打开',
    )
  })
})
