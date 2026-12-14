/**
 * DirectoriesTab（设置页「项目目录」tab）单测。
 *
 * 钉住的是从 Chat 会话树回迁时必须保持的行为契约：
 *   §1 列表来自 GET /api/directories；零目录时给出空态引导
 *   §2 添加：/api/directories/pick → 拿到路径才 POST；用户取消（path=null）不发 POST
 *   §3 改名：行内输入，Enter → PATCH { name }；Esc 取消不发请求；失焦即确认
 *   §4 删除必须二次确认：先出 alertdialog（初始焦点在「取消」）、此前零 DELETE；
 *      「取消」不发请求；「确认删除」才发 DELETE 并移除该行
 *
 * fetch 经 `globalThis.fetch` 桩掉，套件无需网关（与 settings.test.tsx 同款）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react'
import { DirectoriesTab } from '@/components/directories-tab'
import { ToastProvider } from '@/components/toast'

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
    name: 'Beta 项目',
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
/** /api/directories/pick 的返回路径；null = 用户在系统选择框里取消。 */
let pickedPath: string | null = '/Users/dev/gamma'
let listPayload: DirDTO[] = DIRS

beforeEach(() => {
  calls.length = 0
  pickedPath = '/Users/dev/gamma'
  listPayload = DIRS
  originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString(), 'http://localhost')
    const method = init?.method ?? 'GET'
    const path = url.pathname
    calls.push({ method, path, body: init?.body ? JSON.parse(init.body.toString()) : null })

    if (path === '/api/directories' && method === 'GET') {
      return jsonResponse({ success: true, data: { items: listPayload } })
    }
    if (path === '/api/directories/pick' && method === 'GET') {
      return jsonResponse({ success: true, data: { path: pickedPath } })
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
    const one = path.match(/^\/api\/directories\/([^/]+)$/)
    if (one && one[1] && method === 'PATCH') {
      const body = init?.body ? (JSON.parse(init.body.toString()) as { name?: string }) : null
      const base = DIRS.find((d) => d.id === one[1])
      return jsonResponse({
        success: true,
        data: { directory: { ...base, id: one[1], name: body?.name ?? base?.name } },
      })
    }
    if (one && one[1] && method === 'DELETE') {
      return jsonResponse({ success: true, data: { deleted: true, id: one[1] } })
    }
    return jsonResponse({ success: false, error: 'not found' }, 404)
  }) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

async function renderTab(): Promise<void> {
  render(
    <ToastProvider>
      <DirectoriesTab />
    </ToastProvider>,
  )
}

const deleteCalls = () => calls.filter((c) => c.method === 'DELETE')
const patchCalls = () => calls.filter((c) => c.method === 'PATCH')

describe('DirectoriesTab — §1 列表', () => {
  it('lists directories from GET /api/directories', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    expect(screen.getByText('Beta 项目')).toBeInTheDocument()
    expect(screen.getByText('/Users/dev/alpha')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'GET' && c.path === '/api/directories')).toBe(true)
  })

  it('shows the empty-state guidance when there are no directories', async () => {
    listPayload = []
    await renderTab()
    expect(
      await screen.findByText('还没有项目目录。点击右上角「+ 添加目录」选择一个本地文件夹。'),
    ).toBeInTheDocument()
  })
})

describe('DirectoriesTab — §2 添加', () => {
  it('picks a path then POSTs it and the new row appears', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '+ 添加目录' }))
    expect(await screen.findByText('gamma')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST')
    expect(post?.path).toBe('/api/directories')
    expect(post?.body).toEqual({ path: '/Users/dev/gamma' })
  })

  it('does not POST when the user cancels the OS picker (path = null)', async () => {
    pickedPath = null
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '+ 添加目录' }))
    await waitFor(() => {
      expect(calls.some((c) => c.path === '/api/directories/pick')).toBe(true)
    })
    // 桩立即返回 null —— 再等一轮让按钮的 adding 态落回
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '+ 添加目录' })).not.toBeDisabled()
    })
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })
})

describe('DirectoriesTab — §3 改名', () => {
  it('Enter commits the rename via PATCH { name } and the row updates', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重命名目录「Alpha 项目」' }))
    const input = await screen.findByLabelText('目录名称')
    expect(input).toHaveValue('Alpha 项目')
    fireEvent.change(input, { target: { value: 'Alpha 改名' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('Alpha 改名')).toBeInTheDocument()
    expect(screen.queryByText('Alpha 项目')).not.toBeInTheDocument()
    expect(patchCalls()).toHaveLength(1)
    expect(patchCalls()[0]).toEqual({
      method: 'PATCH',
      path: '/api/directories/dir-alpha',
      body: { name: 'Alpha 改名' },
    })
  })

  it('Escape cancels without a request', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重命名目录「Alpha 项目」' }))
    const input = await screen.findByLabelText('目录名称')
    fireEvent.change(input, { target: { value: '不该落下' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByLabelText('目录名称')).not.toBeInTheDocument()
    })
    expect(screen.getByText('Alpha 项目')).toBeInTheDocument()
    expect(patchCalls()).toHaveLength(0)
  })

  it('blur commits the rename', async () => {
    await renderTab()
    expect(await screen.findByText('Beta 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重命名目录「Beta 项目」' }))
    const input = await screen.findByLabelText('目录名称')
    fireEvent.change(input, { target: { value: 'Beta 改名' } })
    fireEvent.blur(input)
    expect(await screen.findByText('Beta 改名')).toBeInTheDocument()
    expect(patchCalls()).toHaveLength(1)
  })

  it('an unchanged name sends no PATCH', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重命名目录「Alpha 项目」' }))
    const input = await screen.findByLabelText('目录名称')
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => {
      expect(screen.queryByLabelText('目录名称')).not.toBeInTheDocument()
    })
    expect(patchCalls()).toHaveLength(0)
  })
})

describe('DirectoriesTab — §4 删除必须二次确认', () => {
  it('opens a confirm dialog with focus on 取消 and deletes nothing until confirmed', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '删除目录「Alpha 项目」' }))

    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('删除目录')).toBeInTheDocument()
    expect(within(dialog).getByText('即将删除目录「Alpha 项目」。')).toBeInTheDocument()
    // 破坏性操作前的安全默认：初始焦点在「取消」
    const cancel = within(dialog).getByRole('button', { name: '取消' })
    expect(cancel).toHaveFocus()
    expect(deleteCalls()).toHaveLength(0)

    // 取消：关弹窗、零 DELETE
    fireEvent.click(cancel)
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
    expect(deleteCalls()).toHaveLength(0)
    expect(screen.getByText('Alpha 项目')).toBeInTheDocument()
  })

  it('确认删除 sends DELETE /api/directories/:id and removes the row', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '删除目录「Alpha 项目」' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }))

    await waitFor(() => {
      expect(screen.queryByText('Alpha 项目')).not.toBeInTheDocument()
    })
    expect(deleteCalls()).toEqual([
      { method: 'DELETE', path: '/api/directories/dir-alpha', body: null },
    ])
    expect(screen.getByText('Beta 项目')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
})
