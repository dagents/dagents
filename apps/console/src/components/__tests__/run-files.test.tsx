/**
 * RunFiles —— 运行现场页的「运行期间改动的文件」（2026-12-26）。
 *
 * 钉住：清单读不到 / 没有可扫的目录时整节不渲染；目录已不在磁盘上如实写路径；
 * 没有变动是空态一句；行 = 角标 + 路径 + 大小；点开才取正文、md 按渲染读、
 * 文本原样，取过即缓存；other 类只列路径；复制路径给绝对路径；读不到时原因
 * 写在行内可重试；「在文件管理器中显示」只传目录 id 与相对路径。
 * fetch 按 URL 打桩并记录调用。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { resetDirectoryOpenersCacheForTests } from '@/lib/directories'
import { RunFiles } from '@/components/run-files'

const RUN = '11111111-1111-4111-8111-111111111111'
const DIR = 'dir-1'

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const MD = '# 需求文档\n\n## 背景\n做一个待办清单。'
const LIST = {
  runId: RUN,
  available: true,
  window: { from: '2026-12-26T10:00:00.000Z', to: '2026-12-26T10:03:00.000Z' },
  files: [
    {
      path: 'docs/requirements.md',
      kind: 'markdown',
      size: 2048,
      modifiedAt: '2026-12-26T10:01:00.000Z',
    },
    { path: 'src/app.ts', kind: 'text', size: 96, modifiedAt: '2026-12-26T10:02:00.000Z' },
    { path: 'assets/logo.png', kind: 'other', size: 51200, modifiedAt: '2026-12-26T10:02:30.000Z' },
  ],
  truncated: false,
}

let originalFetch: typeof globalThis.fetch
let calls: Array<{ url: string; method: string; body: unknown }>
let listStatus = 200
let listBody: unknown = LIST
let contentReplies: Record<string, Response>
let writeText: ReturnType<typeof vi.fn>

beforeEach(() => {
  resetDirectoryOpenersCacheForTests()
  originalFetch = globalThis.fetch
  calls = []
  listStatus = 200
  listBody = LIST
  contentReplies = {
    'docs/requirements.md': json(200, {
      success: true,
      data: {
        path: 'docs/requirements.md',
        kind: 'markdown',
        size: 60,
        modifiedAt: null,
        truncated: false,
        text: MD,
      },
    }),
    'src/app.ts': json(200, {
      success: true,
      data: {
        path: 'src/app.ts',
        kind: 'text',
        size: 96,
        modifiedAt: null,
        truncated: true,
        text: 'export const a = 1\n',
      },
    }),
  }
  writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null })
    if (url === `/api/runs/${RUN}/files`) {
      // listBody 是信封里的 data；非 200 一律当作网关不可达
      return listStatus === 200
        ? json(200, { success: true, data: listBody })
        : json(listStatus, { success: false, error: 'gateway unavailable' })
    }
    if (url === '/api/directories/openers')
      return json(404, { success: false, error: 'not stubbed' })
    if (url === `/api/directories/${DIR}/open`) {
      return json(200, { success: true, data: { opened: true } })
    }
    const m = url.match(/\/files\/content\?path=(.+)$/)
    if (m && m[1]) {
      const reply = contentReplies[decodeURIComponent(m[1])]
      return reply ?? json(500, { success: false, error: 'not stubbed' })
    }
    return json(404, { success: false, error: `not stubbed: ${method} ${url}` })
  }) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

const contentCalls = () => calls.filter((c) => c.url.includes('/files/content'))
const mount = (directoryPath: string | null = '/Users/me/proj') => (
  <RunFiles runId={RUN} directoryId={DIR} directoryPath={directoryPath} />
)

describe('RunFiles', () => {
  it('清单读不到、或前提里没有可扫的目录（没登记 / 登记已注销）：整节不渲染', async () => {
    listStatus = 502
    const failed = render(mount())
    await vi.waitFor(() => expect(calls.filter((c) => c.url.endsWith('/files'))).toHaveLength(1))
    expect(screen.queryByTestId('run-files')).toBeNull()
    failed.unmount()

    for (const reason of ['no_directory', 'directory_unregistered']) {
      listStatus = 200
      listBody = { runId: RUN, available: false, reason }
      const gone = render(mount())
      await vi.waitFor(() => expect(screen.queryByTestId('run-files')).toBeNull())
      gone.unmount()
    }
    expect(screen.queryByTestId('run-files')).toBeNull()
  })

  it('目录已不在磁盘上：标题下面如实写登记的路径', async () => {
    listStatus = 200
    listBody = { runId: RUN, available: false, reason: 'directory_missing', detail: '/tmp/gone' }
    render(mount())
    const section = await screen.findByTestId('run-files')
    expect(section).toHaveTextContent('运行期间改动的文件')
    expect(section).toHaveTextContent('项目目录已不在磁盘上：/tmp/gone')
    expect(screen.queryAllByTestId('run-file-row')).toHaveLength(0)
  })

  it('没有文件变动：只有标题与一句空态', async () => {
    listStatus = 200
    listBody = { ...LIST, files: [] }
    render(mount())
    const section = await screen.findByTestId('run-files')
    expect(section).toHaveTextContent('运行期间项目目录里没有文件变动')
    expect(screen.queryAllByTestId('run-file-row')).toHaveLength(0)
  })

  it('列出改动的文件：条数、角标、路径、大小；没点开之前不取正文；other 类只列路径', async () => {
    render(mount())
    await screen.findByTestId('run-files')
    expect(screen.getByText('3')).toBeInTheDocument()
    const rows = screen.getAllByTestId('run-file-row')
    expect(rows.map((r) => r.textContent)).toEqual([
      'MDdocs/requirements.md',
      'TSsrc/app.ts',
      'PNGassets/logo.png',
    ])
    expect(screen.getByText('2 KB')).toBeInTheDocument()
    expect(screen.getByText('50 KB')).toBeInTheDocument()
    expect(contentCalls()).toHaveLength(0)
    // 图片那行不是按钮：点了也不会去取正文
    rows[2]!.click()
    expect(contentCalls()).toHaveLength(0)
    expect(screen.queryByTestId('run-file-preview')).toBeNull()
  })

  it('点开 md 行：取正文、按 Markdown 渲染（标题成形）、请求里路径编码；收起再点开不重复取', async () => {
    const user = userEvent.setup()
    render(mount())
    await screen.findByTestId('run-files')
    await user.click(screen.getByTitle('docs/requirements.md'))
    const preview = await screen.findByTestId('run-file-preview')
    const rendered = await within(preview).findByTestId('run-file-rendered')
    expect(rendered.querySelector('h1')).toHaveTextContent('需求文档')
    expect(rendered.querySelector('h2')).toHaveTextContent('背景')
    expect(contentCalls()).toHaveLength(1)
    expect(contentCalls()[0]!.url).toBe(
      `/api/runs/${RUN}/files/content?path=${encodeURIComponent('docs/requirements.md')}`,
    )
    // 全屏查看器拿得到同一份正文
    expect(
      within(preview).getByRole('button', { name: '查看全文：docs/requirements.md' }),
    ).toBeInTheDocument()

    await user.click(screen.getByTitle('docs/requirements.md'))
    expect(screen.queryByTestId('run-file-preview')).toBeNull()
    await user.click(screen.getByTitle('docs/requirements.md'))
    await screen.findByTestId('run-file-rendered')
    expect(contentCalls()).toHaveLength(1)
  })

  it('点开文本行：原样 <pre>；正文被截断时如实说', async () => {
    const user = userEvent.setup()
    render(mount())
    await screen.findByTestId('run-files')
    await user.click(screen.getByTitle('src/app.ts'))
    const preview = await screen.findByTestId('run-file-preview')
    expect(preview.querySelector('pre')?.textContent).toBe('export const a = 1\n')
    expect(within(preview).queryByTestId('run-file-rendered')).toBeNull()
    expect(preview).toHaveTextContent('文件较大，只显示前面的部分')
  })

  it('复制路径：写进剪贴板的是目录路径拼出来的绝对路径；目录未知时只给相对路径', async () => {
    // userEvent.setup() 会给 jsdom 装一个剪贴板替身——在它之后覆盖，才看得到写了什么
    const user = userEvent.setup()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const first = render(mount())
    await screen.findByTestId('run-files')
    await user.click(screen.getAllByTestId('run-file-copy')[0]!)
    expect(writeText).toHaveBeenLastCalledWith('/Users/me/proj/docs/requirements.md')
    expect(screen.getAllByTestId('run-file-copy')[0]).toHaveAttribute('aria-label', '已复制路径')
    first.unmount()

    render(mount(null))
    await screen.findByTestId('run-files')
    await user.click(screen.getAllByTestId('run-file-copy')[1]!)
    expect(writeText).toHaveBeenLastCalledWith('src/app.ts')
  })

  it('正文读不到：原因写在行内，「再试一次」重取', async () => {
    const user = userEvent.setup()
    contentReplies['src/app.ts'] = json(404, {
      success: false,
      error: '文件不是这次运行期间改动的：src/app.ts',
      code: 'not_in_window',
    })
    render(mount())
    await screen.findByTestId('run-files')
    await user.click(screen.getByTitle('src/app.ts'))
    const preview = await screen.findByTestId('run-file-preview')
    expect(await within(preview).findByRole('alert')).toHaveTextContent(
      '读取失败：文件不是这次运行期间改动的：src/app.ts',
    )
    contentReplies['src/app.ts'] = json(200, {
      success: true,
      data: {
        path: 'src/app.ts',
        kind: 'text',
        size: 96,
        modifiedAt: null,
        truncated: false,
        text: 'ok',
      },
    })
    await user.click(within(preview).getByRole('button', { name: '再试一次' }))
    await waitFor(() => expect(within(preview).queryByRole('alert')).toBeNull())
    expect(preview.querySelector('pre')?.textContent).toBe('ok')
    expect(contentCalls()).toHaveLength(2)
  })

  it('「在文件管理器中显示」：有文件管理器这个打开器才出，点了只传目录 id 与相对路径', async () => {
    const user = userEvent.setup()
    const openersPayload = {
      success: true,
      data: {
        deployment: 'native',
        platform: 'darwin',
        openers: [{ id: 'files', kind: 'files', label: 'Finder' }],
      },
    }
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/directories/openers') {
        calls.push({ url, method: 'GET', body: null })
        return json(200, openersPayload) // 每次一个新的 Response：body 只能读一次
      }
      return realFetch(input, init)
    }) as typeof globalThis.fetch
    render(mount())
    await screen.findByTestId('run-files')
    const reveals = await screen.findAllByRole('button', { name: '显示这个文件' })
    expect(reveals).toHaveLength(3)
    await user.click(reveals[1]!)
    await waitFor(() =>
      expect(calls.find((c) => c.url === `/api/directories/${DIR}/open`)).toMatchObject({
        method: 'POST',
        body: { opener: 'files', reveal: 'src/app.ts' },
      }),
    )
  })

  it('清单超限：如实说只列出了前多少个', async () => {
    listStatus = 200
    listBody = { ...LIST, truncated: true }
    render(mount())
    const section = await screen.findByTestId('run-files')
    expect(section).toHaveTextContent('改动较多，只列出前 3 个')
  })
})
