/**
 * FlowRunDialog · 运行输入按 flowId 记忆（挑刺客户第 5 轮 P3-5：AGENTS.md 承诺
 * 「运行输入按 flowId 记忆 `dagents.canvas.runInput.<flowId>`」，此前零测试）。
 *
 * 钉住：提交即记；同一流程再次打开预填上次输入；不同流程互不串；重跑显式给的
 * initialInput 压过记忆；没有 flowId 时不读不写。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { FlowRunDialog } from '@/components/flow-run-dialog'

let originalFetch: typeof globalThis.fetch

beforeEach(() => {
  originalFetch = globalThis.fetch
  window.localStorage.clear()
  // 画布 / HumanInput 清单的详情拉取：这里不关心，回一个空流程
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        success: true,
        data: { id: 'x', name: 'x', flowData: { nodes: [], edges: [] } },
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    )) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  window.localStorage.clear()
  vi.restoreAllMocks()
})

const KEY_A = 'dagents.canvas.runInput.flow-a'
const KEY_B = 'dagents.canvas.runInput.flow-b'

function open(
  flowId: string | undefined,
  extra: Partial<Parameters<typeof FlowRunDialog>[0]> = {},
) {
  const onSubmit = vi.fn()
  const utils = render(
    <FlowRunDialog
      flowName="记忆用例"
      flowId={flowId}
      directories={[]}
      dirId=""
      onDirChange={() => {}}
      onDirAdded={() => {}}
      onCancel={() => {}}
      onSubmit={onSubmit}
      {...extra}
    />,
  )
  const textarea = within(screen.getByRole('dialog')).getByRole('textbox') as HTMLTextAreaElement
  return { ...utils, onSubmit, textarea }
}

describe('FlowRunDialog · 运行输入按 flowId 记忆', () => {
  it('提交即记：点「开始运行」把输入写进该流程的键', () => {
    const { onSubmit, textarea } = open('flow-a')
    fireEvent.change(textarea, { target: { value: '把周报写成 300 字' } })
    fireEvent.click(screen.getByRole('button', { name: /开始运行/ }))
    expect(onSubmit.mock.calls[0]?.[0]).toBe('把周报写成 300 字')
    expect(window.localStorage.getItem(KEY_A)).toBe('把周报写成 300 字')
  })

  it('同一流程再次打开：预填上次提交的输入', () => {
    const first = open('flow-a')
    fireEvent.change(first.textarea, { target: { value: '第二次打开还能看到我' } })
    fireEvent.click(screen.getByRole('button', { name: /开始运行/ }))
    first.unmount()
    const second = open('flow-a')
    expect(second.textarea.value).toBe('第二次打开还能看到我')
  })

  it('不同流程互不串：B 的对话框是空的，提交 B 不动 A 的键', () => {
    window.localStorage.setItem(KEY_A, 'A 的输入')
    const b = open('flow-b')
    expect(b.textarea.value).toBe('')
    fireEvent.change(b.textarea, { target: { value: 'B 的输入' } })
    fireEvent.click(screen.getByRole('button', { name: /开始运行/ }))
    expect(window.localStorage.getItem(KEY_A)).toBe('A 的输入')
    expect(window.localStorage.getItem(KEY_B)).toBe('B 的输入')
  })

  it('重跑显式给的 initialInput 压过记忆（历史行的输入优先）', () => {
    window.localStorage.setItem(KEY_A, '记忆里的旧输入')
    const { textarea } = open('flow-a', { initialInput: '历史行里的原始输入' })
    expect(textarea.value).toBe('历史行里的原始输入')
  })

  it('没有 flowId（不该发生的防御分支）：不读不写任何键', async () => {
    window.localStorage.setItem(KEY_A, 'A 的输入')
    const { onSubmit, textarea } = open(undefined)
    expect(textarea.value).toBe('')
    fireEvent.change(textarea, { target: { value: '无主输入' } })
    fireEvent.click(screen.getByRole('button', { name: /开始运行/ }))
    expect(onSubmit).toHaveBeenCalled()
    await waitFor(() => {
      expect(window.localStorage.getItem(KEY_A)).toBe('A 的输入')
      expect(
        Object.keys(window.localStorage).filter((k) => k.startsWith('dagents.canvas.runInput')),
      ).toEqual([KEY_A])
    })
  })
})

describe('FlowRunDialog · ⌘⏎ 提交与按钮走同一条路', () => {
  it('快捷键提交同样记忆（此前只有点按钮才记）', () => {
    const { onSubmit, textarea } = open('flow-a')
    fireEvent.change(textarea, { target: { value: '用快捷键提交' } })
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    expect(onSubmit.mock.calls[0]?.[0]).toBe('用快捷键提交')
    expect(window.localStorage.getItem(KEY_A)).toBe('用快捷键提交')
    // 普通 Enter 不提交
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })
})
