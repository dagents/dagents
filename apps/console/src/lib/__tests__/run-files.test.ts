/**
 * lib/run-files.ts（2026-12-26「运行期间改动的文件」）：清单的边界归一、不可用
 * 原因的词表、正文读取的成功与失败（网关给的一句人话 + 机器码 + 状态码）、
 * 类型角标、「复制路径」拼出来的绝对路径。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  RunFileContentError,
  fetchRunFileContent,
  fetchRunFiles,
  normalizeRunFiles,
  runFileAbsolutePath,
  runFileKindBadge,
} from '@/lib/run-files'

let originalFetch: typeof globalThis.fetch
let calls: Array<{ url: string; method: string }>

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function stubFetch(handler: (url: string, init?: RequestInit) => Response): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, method: init?.method ?? 'GET' })
    return handler(url, init)
  }) as typeof globalThis.fetch
}

const RUN = '11111111-1111-4111-8111-111111111111'

const LIST = {
  runId: RUN,
  available: true,
  window: { from: '2026-12-26T10:00:00.000Z', to: '2026-12-26T10:03:00.000Z' },
  files: [
    {
      path: 'docs/requirements.md',
      kind: 'markdown',
      size: 420,
      modifiedAt: '2026-12-26T10:01:00.000Z',
    },
    { path: 'src/app.ts', kind: 'text', size: 96, modifiedAt: '2026-12-26T10:02:00.000Z' },
  ],
  truncated: false,
}

beforeEach(() => {
  calls = []
  originalFetch = globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('normalizeRunFiles', () => {
  it('可用的清单原样保留', () => {
    expect(normalizeRunFiles(LIST, RUN)).toEqual(LIST)
  })

  it('不可用：原因只在词表里认；directory_missing 带登记的路径；别的原因 detail 为 null', () => {
    expect(
      normalizeRunFiles(
        { available: false, reason: 'directory_missing', detail: '/tmp/gone' },
        RUN,
      ),
    ).toEqual({ available: false, runId: RUN, reason: 'directory_missing', detail: '/tmp/gone' })
    expect(normalizeRunFiles({ available: false, reason: 'no_directory' }, RUN)).toEqual({
      available: false,
      runId: RUN,
      reason: 'no_directory',
      detail: null,
    })
    // 词表外的原因不编：退回「没有目录」（页面据此整节不出）
    expect(normalizeRunFiles({ available: false, reason: 'whatever' }, RUN)).toMatchObject({
      reason: 'no_directory',
    })
    expect(normalizeRunFiles(null, RUN)).toMatchObject({ available: false, reason: 'no_directory' })
  })

  it('形状不对的文件项丢掉；类型不认识的算 other；窗口缺了就是 null', () => {
    const out = normalizeRunFiles(
      {
        available: true,
        files: [
          { path: 'a.md', kind: 'weird', size: -3, modifiedAt: 'x' },
          { path: '', kind: 'markdown' },
          null,
          'junk',
          { kind: 'text' },
        ],
        truncated: 'yes',
      },
      RUN,
    )
    expect(out).toEqual({
      available: true,
      runId: RUN,
      window: null,
      files: [{ path: 'a.md', kind: 'other', size: 0, modifiedAt: 'x' }],
      truncated: false,
    })
  })
})

describe('fetchRunFiles', () => {
  it('GET /api/runs/:id/files，runId 做 URL 编码', async () => {
    stubFetch(() => json(200, { success: true, data: LIST }))
    expect(await fetchRunFiles(RUN)).toEqual(LIST)
    expect(calls).toEqual([{ url: `/api/runs/${RUN}/files`, method: 'GET' }])
    await fetchRunFiles('run 1')
    expect(calls[1]!.url).toBe('/api/runs/run%201/files')
  })

  it('网关不可达：抛出来（组件据此整节不渲染）', async () => {
    stubFetch(() => json(502, { success: false, error: 'gateway unavailable' }))
    await expect(fetchRunFiles(RUN)).rejects.toMatchObject({ status: 502 })
  })
})

describe('fetchRunFileContent', () => {
  it('GET …/files/content?path=：路径做 URL 编码（含 / 与空格）', async () => {
    stubFetch(() =>
      json(200, {
        success: true,
        data: {
          path: 'docs/my plan.md',
          kind: 'markdown',
          size: 12,
          modifiedAt: null,
          truncated: false,
          text: '# hi',
        },
      }),
    )
    const file = await fetchRunFileContent(RUN, 'docs/my plan.md')
    expect(file).toEqual({
      path: 'docs/my plan.md',
      kind: 'markdown',
      size: 12,
      modifiedAt: null,
      truncated: false,
      text: '# hi',
    })
    expect(calls[0]!.url).toBe(
      `/api/runs/${RUN}/files/content?path=${encodeURIComponent('docs/my plan.md')}`,
    )
  })

  it('失败：网关的那句人话作 message，code 与状态码单独带出；非 JSON 退回状态码', async () => {
    stubFetch(() =>
      json(404, {
        success: false,
        error: '文件不是这次运行期间改动的：README.md',
        code: 'not_in_window',
      }),
    )
    const err = await fetchRunFileContent(RUN, 'README.md').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RunFileContentError)
    expect(err).toMatchObject({
      message: '文件不是这次运行期间改动的：README.md',
      code: 'not_in_window',
      status: 404,
    })

    stubFetch(() => new Response('<html>bad gateway</html>', { status: 502 }))
    await expect(fetchRunFileContent(RUN, 'a.md')).rejects.toMatchObject({
      message: 'HTTP 502',
      code: null,
    })
  })
})

describe('runFileKindBadge 与 runFileAbsolutePath', () => {
  it('角标：md / 扩展名大写；没有扩展名的文本 TXT、其余 FILE', () => {
    expect(runFileKindBadge('docs/需求.md', 'markdown')).toBe('MD')
    expect(runFileKindBadge('src/app.ts', 'text')).toBe('TS')
    expect(runFileKindBadge('assets/logo.png', 'other')).toBe('PNG')
    expect(runFileKindBadge('Makefile', 'text')).toBe('TXT')
    expect(runFileKindBadge('bin/app', 'other')).toBe('FILE')
  })

  it('复制路径：目录路径拼相对路径；目录未知就只给相对路径', () => {
    expect(runFileAbsolutePath('/Users/me/proj', 'docs/a.md')).toBe('/Users/me/proj/docs/a.md')
    expect(runFileAbsolutePath('/Users/me/proj/', 'docs/a.md')).toBe('/Users/me/proj/docs/a.md')
    expect(runFileAbsolutePath(null, 'docs/a.md')).toBe('docs/a.md')
  })
})
