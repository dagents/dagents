/**
 * 审计日志（设置 → 审计）——产品经理走查第 2 轮（2026-12-31）：
 *   P3-1  目标列在 UUID 前缀旁显示名字（删除流程的审计带 detail.name）
 *   P3-5  「动作类型」动词 chip（创建 / 更新 / 删除 / 其他）→ 网关 verb 参数；
 *         精确动作名输入带已出现动作的候选下拉，不必凭记忆拼 workflow.delete
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const ENTRIES = [
  {
    id: 'a1',
    actorType: 'user',
    actorId: 'local',
    action: 'workflow.delete',
    targetType: 'workflow',
    targetId: 'c1d6a10d-8267-41b3-8e04-8f376ae8b016',
    runId: null,
    workspaceId: null,
    detail: { name: '周报生成', deleteRuns: true, runsDeleted: 3, runsKept: 0 },
    ip: '127.0.0.1',
    userAgent: null,
    createdAt: '2026-12-31T00:00:00.000Z',
  },
  {
    id: 'a2',
    actorType: 'user',
    actorId: 'local',
    action: 'workflow.create',
    targetType: 'workflow',
    targetId: '09f80140-0000-4000-8000-000000000001',
    runId: null,
    workspaceId: null,
    detail: { name: '竞品调研' },
    ip: '127.0.0.1',
    userAgent: null,
    createdAt: '2026-12-30T00:00:00.000Z',
  },
  {
    id: 'a3',
    actorType: 'system',
    actorId: 'scheduler',
    action: 'run.cancel',
    targetType: 'run',
    targetId: 'run-x',
    runId: 'run-x',
    workspaceId: null,
    detail: null,
    ip: null,
    userAgent: null,
    createdAt: '2026-12-29T00:00:00.000Z',
  },
]

describe('AuditLog —— 目标名字 / 动作类型筛选 / 精确动作候选', () => {
  let originalFetch: typeof globalThis.fetch
  let urls: string[]
  beforeEach(() => {
    urls = []
    originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      urls.push(url)
      return new Response(
        JSON.stringify({ success: true, data: { items: ENTRIES, nextBefore: null } }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      )
    }) as typeof globalThis.fetch
  })
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('P3-1：目标列显示名字（详情带 name），UUID 前缀仍在', async () => {
    const { AuditLog } = await import('@/components/audit-log')
    const { container } = render(<AuditLog />)
    await screen.findByText('周报生成')
    const nameCells = container.querySelectorAll('.audit-target-name')
    expect(Array.from(nameCells).map((el) => el.textContent)).toEqual(['周报生成', '竞品调研'])
    // 没有名字的行（run.cancel）照旧只有类型 + id 前缀
    const rows = container.querySelectorAll('tbody tr')
    expect(rows.length).toBe(3)
    expect(rows[2]!.querySelector('.audit-target-name')).toBeNull()
    expect(rows[0]!.querySelector('.audit-target-id')!.textContent).toContain('c1d6a10d')
  })

  it('P3-5：动词 chip → 网关 verb 参数；精确动作输入带已出现动作的候选', async () => {
    const user = userEvent.setup()
    const { AuditLog } = await import('@/components/audit-log')
    render(<AuditLog />)
    await screen.findByText('周报生成')
    const group = screen.getByRole('group', { name: '按动作类型筛选' })
    await user.click(within(group).getByRole('button', { name: '删除' }))
    await waitFor(() => {
      expect(urls.some((u) => u.includes('verb=delete'))).toBe(true)
    })
    expect(within(group).getByRole('button', { name: '删除' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await user.click(within(group).getByRole('button', { name: '其他' }))
    await waitFor(() => {
      expect(urls.some((u) => u.includes('verb=other'))).toBe(true)
    })
    // 精确动作：候选来自已加载的行（去重、按字母序）
    const input = screen.getByLabelText('按动作筛选')
    expect(input.getAttribute('list')).toBe('audit-action-options')
    const options = Array.from(document.querySelectorAll('#audit-action-options option')).map((o) =>
      o.getAttribute('value'),
    )
    expect(options).toEqual(['run.cancel', 'workflow.create', 'workflow.delete'])
    await user.type(input, 'workflow.create')
    await waitFor(() => {
      expect(urls.some((u) => u.includes('action=workflow.create'))).toBe(true)
    })
  })
})
