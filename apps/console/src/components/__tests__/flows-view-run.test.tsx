/**
 * 首页起跑的两头（产品经理走查第 1 轮，2026-12-29）：
 *   §1 起跑成功落运行现场页 `/runs/:runId`（P1-1：此前落画布旁观——要结果的人
 *      得先看一张节点图，再自己去找结果面板）。
 *   §2 被运行门拒绝：不再是「没了」或一句机器错，而是顶部横幅 = 是什么 + 修法 +
 *      「去画布修」直达那个节点（P1-2）。
 *   §3 运行对话框在提交**之前**就摆出权限摘要（P1-2 预检：未声明域名的 http 节点
 *      不必等被拒才知道）。
 *
 * fetch 全程打桩（列表 / 摘要 / 详情 / 目录 / 起跑端点），`next/navigation` 的
 * `router.push` 被捕获以断言落点——与 flows-list.test.tsx 同一套路。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/components/toast'

const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
}))

const FLOW = {
  id: 'flow_run_01',
  name: '汇率抓取',
  type: 'AGENTFLOW',
  status: 'idle',
  nodeCount: 2,
  updatedAt: '2026-12-29T10:00:00.000Z',
  versionHash: 'abc123',
  owner: null,
  runCount: 0,
  latestRunId: null,
}

/** 一个没声明 allowedDomains 的 http 节点（运行门默认 enforce → 起跑会被拒）。 */
const DETAIL = {
  success: true,
  data: {
    flow: {
      id: FLOW.id,
      name: FLOW.name,
      flowData: {
        nodes: [
          {
            id: 'start',
            type: 'customNode',
            position: { x: 0, y: 0 },
            data: { name: 'startAgentflow', label: '开始' },
          },
          {
            id: 'http1',
            type: 'customNode',
            position: { x: 320, y: 0 },
            data: {
              name: 'httpAgentflow',
              label: '抓汇率',
              url: 'https://api.frankfurter.app/latest',
              method: 'GET',
            },
          },
        ],
        edges: [{ id: 'e1', source: 'start', target: 'http1' }],
      },
    },
  },
}

const REJECTED = {
  success: false,
  error: '存在未声明 allowedDomains 的 HTTP 节点（网关已启用 enforce 策略）',
  hint: '在节点里声明允许访问的域名，或把 DAGENTS_HTTP_DOMAIN_POLICY 设为 warn',
  nodes: ['http1'],
}

interface RunReply {
  status: number
  body: unknown
  /** 非 JSON 回包（代理层的 502 HTML 页）——有它就不看 body。 */
  raw?: string
}

describe('FlowsView 起跑（落点 / 被拒 / 预检）', () => {
  let originalFetch: typeof globalThis.fetch
  let runReply: RunReply
  let runCalls: Array<Record<string, unknown>>

  beforeEach(() => {
    originalFetch = globalThis.fetch
    pushMock.mockReset()
    runReply = { status: 200, body: { success: true, data: { runId: 'run-9f2c' } } }
    runCalls = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        })
      if (method === 'POST' && /\/api\/workflows\/[^/]+\/run/.test(url)) {
        runCalls.push({
          url,
          body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
        })
        if (runReply.raw != null) return new Response(runReply.raw, { status: runReply.status })
        return json(runReply.body, runReply.status)
      }
      if (url.startsWith('/api/runs')) {
        return json({ success: true, data: [] })
      }
      if (url.startsWith('/api/directories')) {
        return json({
          success: true,
          data: {
            items: [
              {
                id: 'dir-1',
                name: '示例项目',
                path: '/tmp/dagents-example',
                settings: {},
                createdAt: '2026-12-29T09:00:00.000Z',
                updatedAt: '2026-12-29T09:00:00.000Z',
              },
            ],
          },
        })
      }
      if (method === 'GET' && url.startsWith(`/api/workflows/${FLOW.id}`)) {
        return json(DETAIL)
      }
      if (url.startsWith('/api/workflows')) {
        return json({ success: true, data: [FLOW] })
      }
      return json({ success: true, data: null })
    }) as typeof globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  async function openRunDialog(): Promise<HTMLElement> {
    const { FlowsView } = await import('@/components/flows-view')
    render(
      <ToastProvider>
        <FlowsView />
      </ToastProvider>,
    )
    const card = (await screen.findByText(FLOW.name)).closest('.flow-card') as HTMLElement
    await userEvent.click(within(card).getByRole('button', { name: /^运行$/ }))
    return await screen.findByRole('dialog', { name: '运行输入' })
  }

  it('§1 起跑成功 → router.push 到运行现场页 /runs/<runId>，请求带输入与目录', async () => {
    const dialog = await openRunDialog()
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /开始运行/ })).toBeTruthy(),
    )
    await userEvent.type(within(dialog).getByRole('textbox'), '抓一下今天的汇率')
    await userEvent.click(within(dialog).getByRole('button', { name: /开始运行/ }))
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/runs/run-9f2c'))
    expect(pushMock).not.toHaveBeenCalledWith(expect.stringContaining('/canvas'))
    expect(runCalls).toHaveLength(1)
    expect(runCalls[0]?.url).toBe(`/api/workflows/${FLOW.id}/run?async=1`)
    expect(runCalls[0]?.body).toEqual({ input: '抓一下今天的汇率', directoryId: 'dir-1' })
    // 没有被拒 → 不出拒绝横幅
    expect(screen.queryByTestId('run-gate-rejection')).toBeNull()
  })

  it('§2 被运行门拒绝（400 + nodes + hint）→ 横幅给出是什么 / 修法 / 「去画布修」直达那个节点；不跳页', async () => {
    runReply = { status: 400, body: REJECTED }
    const dialog = await openRunDialog()
    await userEvent.click(within(dialog).getByRole('button', { name: /开始运行/ }))
    const banner = await screen.findByTestId('run-gate-rejection')
    expect(banner.getAttribute('role')).toBe('alert')
    expect(banner.textContent).toContain(REJECTED.error)
    expect(banner.textContent).toContain(REJECTED.hint)
    // 要改的节点用画布上的名字（运行对话框拉过详情），不是裸 id
    expect(banner.textContent).toContain('要改的节点：抓汇率')
    const fix = within(banner).getByRole('link', { name: '去画布修' })
    expect(fix.getAttribute('href')).toBe(`/workflows/${FLOW.id}/canvas?node=http1`)
    expect(pushMock).not.toHaveBeenCalled()
    // 关掉横幅就没了
    await userEvent.click(within(banner).getByRole('button', { name: '关闭' }))
    expect(screen.queryByTestId('run-gate-rejection')).toBeNull()
  })

  it('§2b 预算 402（带 code）→ 文案是本地化人话、原文降为技术细节；没有节点可改就不给「去画布修」', async () => {
    runReply = {
      status: 402,
      body: {
        success: false,
        code: 'budget_exceeded',
        error: '已达今日花费上限（上限 $0.00，已花 $0.00）——新的运行暂停起跑',
        budget: { window: 'day', limitUsd: 0, spentUsd: 0, resetsAt: '2026-12-30T16:00:00.000Z' },
      },
    }
    const dialog = await openRunDialog()
    await userEvent.click(within(dialog).getByRole('button', { name: /开始运行/ }))
    const banner = await screen.findByTestId('run-gate-rejection')
    expect(banner.textContent).toContain('已达今日花费上限（上限 $0.00，已花 $0.00）')
    // 网关原文折进「技术细节」（产品经理走查第 3 轮 P3-7）：不再与人话并排成两句
    const tech = banner.querySelector('details.flow-run-reject-tech') as HTMLDetailsElement | null
    expect(tech).not.toBeNull()
    expect(tech!.open).toBe(false)
    expect(tech!.querySelector('summary')).toHaveTextContent('技术细节')
    expect(banner.textContent).toContain('设置 → 用量与成本')
    expect(within(banner).queryByRole('link', { name: '去画布修' })).toBeNull()
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('§2c 网关没回信封（502 + HTML）→ 也有一句人话，不是「点了没反应」', async () => {
    runReply = { status: 502, body: null, raw: '<html>bad gateway</html>' }
    const dialog = await openRunDialog()
    await userEvent.click(within(dialog).getByRole('button', { name: /开始运行/ }))
    const banner = await screen.findByTestId('run-gate-rejection')
    expect(banner.textContent).toContain('运行失败（HTTP 502）')
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('§3 运行对话框在提交之前就显示权限摘要：哪个节点没声明、起跑会被拒', async () => {
    const dialog = await openRunDialog()
    const warn = await within(dialog).findByTestId('run-perm-undeclared')
    expect(warn.textContent).toContain('1 个 HTTP 节点未声明域名清单——起跑会被运行门拒绝')
    expect(warn.textContent).toContain('http1')
    // 引擎语法折进「高级」，普通用户先看到的是「这是这次运行的输入」
    expect(dialog.textContent).toContain('这是这次运行的输入：流程里的第一个节点会收到它')
    const advanced = dialog.querySelector('details.run-dialog-advanced') as HTMLDetailsElement
    expect(advanced).toBeTruthy()
    expect(advanced.open).toBe(false)
    expect(advanced.textContent).toContain('{{start.input}}')
  })
})
