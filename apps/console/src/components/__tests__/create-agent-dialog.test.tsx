/**
 * CreateAgentDialog tests — pin the 2026-11 create-form contract:
 *   - only the two supported kinds are offered (default `claude`);
 *   - no「执行位置」(daemon binding) and no「可执行路径」input — the CLI
 *     binary is read-only info (resolved from PATH by kind);
 *   - the POST body carries no `daemonId` / `executablePath`.
 *
 * `globalThis.fetch` is stubbed so the real `createAgent` → `apiFetch` path
 * runs end-to-end and the exact request body can be asserted.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { CreateAgentDialog } from '@/components/create-agent-dialog'

const originalFetch = globalThis.fetch

/** POST bodies captured by the fetch stub. */
let posts: Array<{ url: string; init: RequestInit }>

beforeEach(() => {
  posts = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString()
    posts.push({ url, init: init ?? {} })
    return new Response(JSON.stringify({ success: true, data: { id: 'agent_new' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

function renderDialog(onCreated = vi.fn()) {
  const onClose = vi.fn()
  const view = render(<CreateAgentDialog open onClose={onClose} onCreated={onCreated} />)
  return { ...view, onClose, onCreated }
}

describe('CreateAgentDialog', () => {
  it('offers exactly the two supported kinds and defaults to claude', () => {
    renderDialog()
    const group = screen.getByRole('group', { name: '类型' })
    const chips = within(group).getAllByRole('button')
    expect(chips.map((c) => c.textContent)).toEqual(['Claude', 'OpenClaw'])
    expect(within(group).getByRole('button', { name: 'Claude' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    // Retired adapter kinds and the legacy non-CLI kinds are not offered.
    for (const gone of ['Codex', 'Qwen', 'Copilot', 'Remote', '提示词', '不支持的类型']) {
      expect(within(group).queryByRole('button', { name: gone })).not.toBeInTheDocument()
    }
  })

  it('has no daemon binding and no executable-path input; the binary is read-only info', () => {
    renderDialog()
    const dialog = screen.getByRole('dialog', { name: '新建 Agent' })
    expect(within(dialog).queryByText('执行位置')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('可执行路径')).not.toBeInTheDocument()
    expect(dialog.querySelector('select')).toBeNull()
    expect(
      within(dialog).getByText(/CLI 二进制 claude — 由网关按类型从 PATH 解析/),
    ).toBeInTheDocument()
  })

  it('the read-only binary hint follows the selected kind', () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'OpenClaw' }))
    expect(screen.getByRole('button', { name: 'OpenClaw' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/CLI 二进制 openclaw — 由网关按类型从 PATH 解析/)).toBeInTheDocument()
  })

  it('submits name + kind (+ owner / visibility) only — never daemonId or executablePath', async () => {
    const { onCreated } = renderDialog()
    const nameInput = screen.getByLabelText('名称 *')
    fireEvent.change(nameInput, { target: { value: '  我的 Agent  ' } })
    fireEvent.change(screen.getByLabelText('描述'), { target: { value: '做点事' } })
    const submit = screen.getByRole('button', { name: '创建' })
    await waitFor(() => expect(submit).toBeEnabled())
    fireEvent.click(submit)

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('agent_new'))
    expect(posts).toHaveLength(1)
    expect(posts[0]!.url).toBe('/api/agents')
    expect(posts[0]!.init.method).toBe('POST')
    const body = JSON.parse(String(posts[0]!.init.body)) as Record<string, unknown>
    expect(body).toEqual({
      name: '我的 Agent',
      kind: 'claude',
      ownerId: 'local',
      visibility: 'workspace',
      summary: '做点事',
    })
    expect(body).not.toHaveProperty('daemonId')
    expect(body).not.toHaveProperty('executablePath')
  })

  it('cannot submit without a name', () => {
    renderDialog()
    expect(screen.getByRole('button', { name: '创建' })).toBeDisabled()
  })
})
