/**
 * DirectorySelect（项目目录下拉 + 「添加目录」，2026-12-29 用户反馈「项目目录不能放在
 * 设置中，用户使用路径太长了」）单测。
 *
 * 钉住：
 *   §1 下拉：清单各项「名称 — 路径」；emptyOption / missingOption 按调用方文案渲染；选择回调
 *   §2 添加（本机）：点「添加目录」→ /api/directories/pick → 拿到路径才 POST；成功后 onAdded(新目录)
 *   §3 取消（path = null）→ 不 POST、不开弹窗、onAdded 不叫
 *   §4 网关说没有选择框程序（unavailable）→ 自动转「输入目录路径」弹窗并带解释；填路径 → POST → onAdded
 *   §5 Docker（/api/cli-runtimes deployment = docker）→ 不去拉选择框，直接弹手动输入（容器内路径的说明）
 *   §6 选到的路径已经登记过 → 不 POST，onAdded(已登记的那条)
 *   §7 选择框接口出错（502）→ 转手动输入弹窗，原因当解释
 *   §8 手动输入：相对路径当场拦下；已登记的路径直接选中并收起
 *
 * fetch 经 `globalThis.fetch` 桩掉（与 directories-tab.test 同款），套件无需网关。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DirectorySelect } from '@/components/directory-select'

interface DirDTO {
  id: string
  path: string
  name: string
  settings: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

const DIRS: DirDTO[] = [
  {
    id: 'dir-alpha',
    path: '/Users/dev/alpha',
    name: 'Alpha 项目',
    settings: {},
    createdAt: '2026-11-01T08:00:00Z',
    updatedAt: '2026-11-01T08:00:00Z',
  },
  {
    id: 'dir-beta',
    path: '/Users/dev/beta',
    // 名称就是路径 → 下拉里只显示路径
    name: '/Users/dev/beta',
    settings: {},
    createdAt: '2026-11-02T08:00:00Z',
    updatedAt: '2026-11-02T08:00:00Z',
  },
]

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface Call {
  method: string
  path: string
  body: unknown
}

let originalFetch: typeof globalThis.fetch
const calls: Call[] = []
/** /api/directories/pick 的回包；null = 接口本身出错（502）。 */
let pickReply: { path: string | null; unavailable?: boolean } | null
let deployment: 'native' | 'docker' = 'native'

beforeEach(() => {
  calls.length = 0
  pickReply = { path: '/Users/dev/gamma' }
  deployment = 'native'
  originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString(), 'http://localhost')
    const method = init?.method ?? 'GET'
    const path = url.pathname
    calls.push({ method, path, body: init?.body ? JSON.parse(init.body.toString()) : null })
    if (path === '/api/directories/pick' && method === 'GET') {
      return pickReply
        ? jsonResponse({ success: true, data: pickReply })
        : jsonResponse({ success: false, error: 'gateway unavailable' }, 502)
    }
    if (path === '/api/cli-runtimes' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: { deployment, runtimes: [{ kind: 'claude', available: false, path: null }] },
      })
    }
    if (path === '/api/directories' && method === 'POST') {
      const body = init?.body ? (JSON.parse(init.body.toString()) as { path: string }) : null
      const created: DirDTO = {
        id: 'dir-gamma',
        path: body?.path ?? '',
        name: 'gamma',
        settings: {},
        createdAt: '2026-11-03T08:00:00Z',
        updatedAt: '2026-11-03T08:00:00Z',
      }
      return jsonResponse({ success: true, data: { directory: created } })
    }
    return jsonResponse({ success: false, error: 'not found' }, 404)
  }) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

function setup(extra: Partial<Parameters<typeof DirectorySelect>[0]> = {}) {
  const onChange = vi.fn()
  const onAdded = vi.fn()
  render(
    <DirectorySelect
      ariaLabel="项目目录"
      directories={DIRS}
      value="dir-alpha"
      onChange={onChange}
      onAdded={onAdded}
      emptyOption="（无目录 — Agent 在网关目录运行）"
      missingOption="（已删除的目录）"
      testId="dir-select"
      {...extra}
    />,
  )
  const select = screen.getByTestId('dir-select') as HTMLSelectElement
  const add = screen.getByTestId('dir-select-add')
  const postCalls = () => calls.filter((c) => c.method === 'POST')
  const pickCalls = () => calls.filter((c) => c.path === '/api/directories/pick')
  return { onChange, onAdded, select, add, postCalls, pickCalls }
}

describe('DirectorySelect — §1 下拉', () => {
  it('清单各项是「名称 — 路径」（名称就是路径时只显示路径），选中项是 value', () => {
    const { select } = setup()
    const texts = Array.from(select.options).map((o) => o.textContent)
    expect(texts).toEqual([
      '（无目录 — Agent 在网关目录运行）',
      'Alpha 项目 — /Users/dev/alpha',
      '/Users/dev/beta',
    ])
    expect(select.value).toBe('dir-alpha')
  })

  it('value 指向的登记已注销：多出一项「（已删除的目录）」占位，不丢掉已保存的 id', () => {
    const { select } = setup({ value: 'dir-gone' })
    const gone = select.options[1]!
    expect(gone.textContent).toBe('（已删除的目录）')
    expect(gone.value).toBe('dir-gone')
    expect(select.value).toBe('dir-gone')
  })

  it('选择回调收到目录 id', () => {
    const { select, onChange } = setup()
    fireEvent.change(select, { target: { value: 'dir-beta' } })
    expect(onChange).toHaveBeenCalledWith('dir-beta')
  })

  it('disabled：下拉与「添加目录」都禁用', () => {
    const { select, add } = setup({ disabled: true })
    expect(select).toBeDisabled()
    expect(add).toBeDisabled()
  })
})

describe('DirectorySelect — §2/§3 系统选择框', () => {
  it('拿到路径才 POST { path }；成功后 onAdded(新建的目录)', async () => {
    const { add, onAdded, postCalls } = setup()
    fireEvent.click(add)
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1))
    expect(postCalls()).toEqual([
      { method: 'POST', path: '/api/directories', body: { path: '/Users/dev/gamma' } },
    ])
    expect(onAdded.mock.calls[0]?.[0]).toMatchObject({ id: 'dir-gamma', path: '/Users/dev/gamma' })
    // 不弹手动输入
    expect(screen.queryByTestId('dir-manual-modal')).not.toBeInTheDocument()
  })

  it('用户取消（path = null）→ 不 POST、不开弹窗、onAdded 不叫', async () => {
    pickReply = { path: null }
    const { add, onAdded, postCalls, pickCalls } = setup()
    fireEvent.click(add)
    await waitFor(() => expect(pickCalls()).toHaveLength(1))
    await waitFor(() => expect(add).not.toBeDisabled())
    expect(postCalls()).toEqual([])
    expect(onAdded).not.toHaveBeenCalled()
    expect(screen.queryByTestId('dir-manual-modal')).not.toBeInTheDocument()
  })

  it('选到的路径已经登记过 → 不 POST，直接 onAdded(那一条)', async () => {
    pickReply = { path: '/Users/dev/beta' }
    const { add, onAdded, postCalls } = setup()
    fireEvent.click(add)
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1))
    expect(postCalls()).toEqual([])
    expect(onAdded.mock.calls[0]?.[0]).toMatchObject({ id: 'dir-beta' })
  })
})

describe('DirectorySelect — §4/§5/§7 没有选择框可用时转手动输入', () => {
  it('网关回 unavailable: true → 弹「输入目录路径」并解释原因；填绝对路径 → POST → onAdded', async () => {
    pickReply = { path: null, unavailable: true }
    const { add, onAdded, postCalls } = setup()
    fireEvent.click(add)
    const modal = await screen.findByTestId('dir-manual-modal')
    expect(
      within(modal).getByText('这台机器上没有可用的文件夹选择框，直接填路径登记。'),
    ).toBeInTheDocument()
    // 没去 POST 一个空路径
    expect(postCalls()).toEqual([])
    fireEvent.change(screen.getByTestId('dir-manual-input'), {
      target: { value: '/Users/dev/manual' },
    })
    fireEvent.click(screen.getByTestId('dir-manual-submit'))
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1))
    expect(postCalls()).toEqual([
      { method: 'POST', path: '/api/directories', body: { path: '/Users/dev/manual' } },
    ])
    expect(screen.queryByTestId('dir-manual-modal')).not.toBeInTheDocument()
  })

  it('Docker：不拉选择框，直接弹手动输入，说明文字是容器内路径', async () => {
    deployment = 'docker'
    const { add, pickCalls } = setup()
    // 等 deployment 探测落地
    await waitFor(() => {
      expect(calls.some((c) => c.path === '/api/cli-runtimes')).toBe(true)
    })
    await waitFor(() => expect(add).not.toBeDisabled())
    fireEvent.click(add)
    const modal = await screen.findByTestId('dir-manual-modal')
    expect(within(modal).getByText(/填容器内的绝对路径/)).toBeInTheDocument()
    expect(within(modal).getByText(/没有系统文件夹选择框/)).toBeInTheDocument()
    expect(pickCalls()).toEqual([])
  })

  it('选择框接口出错（502）→ 弹手动输入，原因当解释', async () => {
    pickReply = null
    const { add } = setup()
    fireEvent.click(add)
    const modal = await screen.findByTestId('dir-manual-modal')
    expect(within(modal).getByText(/系统文件夹选择框没能打开/)).toBeInTheDocument()
    expect(add).not.toBeDisabled()
  })

  it('手动输入相对路径当场拦下不发 POST；已登记的路径直接选中并收起', async () => {
    pickReply = { path: null, unavailable: true }
    const { add, onAdded, postCalls } = setup()
    fireEvent.click(add)
    await screen.findByTestId('dir-manual-modal')
    fireEvent.change(screen.getByTestId('dir-manual-input'), { target: { value: 'relative/x' } })
    fireEvent.click(screen.getByTestId('dir-manual-submit'))
    expect(await screen.findByTestId('dir-manual-error')).toHaveTextContent('请填绝对路径')
    expect(postCalls()).toEqual([])
    fireEvent.change(screen.getByTestId('dir-manual-input'), {
      target: { value: '/Users/dev/alpha' },
    })
    fireEvent.click(screen.getByTestId('dir-manual-submit'))
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(DIRS[0]))
    expect(postCalls()).toEqual([])
    expect(screen.queryByTestId('dir-manual-modal')).not.toBeInTheDocument()
  })
})
