import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FlowEditor, type FlowEditorHandle, type HeaderSlotProps } from './flow-editor'
import { NODE_SPECS } from './registry/node-spec'

/* React Flow v12 在 jsdom 里需要的两个浏览器 API（无头环境只做 DOM 断言，
   不做布局数学）。 */
class DOMMatrixReadOnlyPolyfill {
  m22: number
  constructor(transform?: string) {
    const scale = transform?.match(/scale\(([1-9.]+)\)/)?.[1]
    this.m22 = scale !== undefined ? +scale : 1
  }
}
if (!('DOMMatrixReadOnly' in globalThis)) {
  (globalThis as unknown as Record<string, unknown>).DOMMatrixReadOnly = DOMMatrixReadOnlyPolyfill
}

/** 生成器形状的样本 flow（扁平 customNode）。 */
const generatedFlow = {
  nodes: [
    { id: 'n1', type: 'customNode', position: { x: 0, y: 0 }, data: { name: 'startAgentflow' } },
    { id: 'n2', type: 'customNode', position: { x: 300, y: 0 }, data: { name: 'llmAgentflow', label: '总结一下', model: 'p::m', prompt: 'hi' } },
    { id: 'n3', type: 'customNode', position: { x: 600, y: 0 }, data: { name: 'directReplyAgentflow', text: 'ok' } },
  ],
  edges: [
    { id: 'e1', source: 'n1', target: 'n2' },
    { id: 'e2', source: 'n2', target: 'n3' },
  ],
}

describe('FlowEditor', () => {
  it('渲染存量 flow 的节点（normalize → NodeView），含 label 解析', async () => {
    render(<FlowEditor initialFlow={generatedFlow} />)
    expect(await screen.findByText('总结一下')).toBeInTheDocument()
    // 没有 label 的节点用类型的界面名（展示名单源，2026-12-28；缺省中文）
    expect(screen.getByText('开始')).toBeInTheDocument()
    expect(screen.getByText('直接回复')).toBeInTheDocument()
  })

  it('condition 节点渲染双分支锚点标签（True/False = sourceHandle 执行语义）', async () => {
    render(
      <FlowEditor
        initialFlow={{
          nodes: [
            { id: 'c1', type: 'agentflowNode', position: { x: 0, y: 0 }, data: { name: 'conditionAgentflow', inputs: { conditions: [] } } },
          ],
          edges: [],
        }}
      />,
    )
    // 注册表的锚点名 True / False 经 t()：中文界面显示「是 / 否」（挑刺客户第 5 轮前的 i18n 残留）
    expect(await screen.findByText('是')).toBeInTheDocument()
    expect(screen.getByText('否')).toBeInTheDocument()
  })

  it('vendor 形状读入：嵌套 inputs 覆盖扁平，targetHandle=<nodeId> 约定被无视', async () => {
    render(
      <FlowEditor
        initialFlow={{
          nodes: [
            {
              id: 'v1',
              type: 'agentflowNode',
              position: { x: 0, y: 0 },
              data: { name: 'startAgentflow', inputs: { variables: { a: 1 } }, outputAnchors: [{ id: 'output' }], version: 1 },
            },
            { id: 'v2', type: 'agentflowNode', position: { x: 300, y: 0 }, data: { name: 'directReplyAgentflow' } },
          ],
          edges: [{ id: 've1', source: 'v1', sourceHandle: 'output', target: 'v2', targetHandle: 'v2' }],
        }}
      />,
    )
    // 两个节点都渲染（边 DOM 断言在 jsdom 不可靠 —— RF 依赖节点实测尺寸，
    // noop ResizeObserver 下边不挂载；边的形状契约由 model/normalize 测试钉）
    expect(await screen.findByText('开始')).toBeInTheDocument()
    expect(screen.getByText('直接回复')).toBeInTheDocument()
  })

  it('未知节点渲染占位卡（不崩、显示类型名）', async () => {
    render(
      <FlowEditor
        initialFlow={{
          nodes: [{ id: 'u1', type: 'customNode', position: { x: 0, y: 0 }, data: { name: 'loopAgentflow' } }],
          edges: [],
        }}
      />,
    )
    expect(await screen.findByText(/loopAgentflow/)).toBeInTheDocument()
  })

  it('header 插槽收到 isDirty；空画布自动补 Start', async () => {
    const seen: HeaderSlotProps[] = []
    render(
      <FlowEditor
        initialFlow={{ nodes: [], edges: [] }}
        header={(p) => {
          seen.push(p)
          return <div data-testid="hdr">header</div>
        }}
      />,
    )
    await screen.findByTestId('hdr')
    expect(seen.at(-1)?.isDirty).toBe(false)
    // 自动 seed
    await waitFor(() => expect(screen.getByText('开始')).toBeInTheDocument())
  })

  it('节点面板：FAB 展开后按 D8 保留集 9 类渲染', async () => {
    render(<FlowEditor initialFlow={generatedFlow} />)
    const fab = document.querySelector('.fc-palette-fab') as HTMLButtonElement
    expect(fab).toBeTruthy()
    fireEvent.click(fab)
    const count = document.querySelectorAll('.fc-palette-item').length
    // 10 类引擎节点（2026-10-04 复活 executeFlow 子流程）+ 画布便签
    expect(count).toBe(NODE_SPECS.length + 1)
    expect(count).toBe(11)
  })

  it('readOnly：无节点面板 FAB、无检查器', () => {
    render(<FlowEditor initialFlow={generatedFlow} readOnly />)
    expect(document.querySelector('.fc-palette-fab')).toBeNull()
  })

  it('命令式 handle：getDocument 返回扁平规范形；applyRunStates 点亮节点徽章', async () => {
    let handle: FlowEditorHandle | null = null
    render(
      <FlowEditor
        ref={(h) => {
          handle = h
        }}
        initialFlow={generatedFlow}
      />,
    )
    await screen.findByText('总结一下')
    const doc = handle!.getDocument()
    expect(doc.nodes.map((n) => n.type)).toEqual(['customNode', 'customNode', 'customNode'])
    expect(doc.nodes[1]!.data).toMatchObject({ name: 'llmAgentflow', label: '总结一下', model: 'p::m' })
    // 规范形不带 vendor 杂项键
    expect('outputAnchors' in (doc.nodes[0]!.data as object)).toBe(false)
    // 边写出不带 targetHandle
    expect(doc.edges[0]).toMatchObject({ id: 'e1', source: 'n1', target: 'n2' })
    expect('targetHandle' in doc.edges[0]!).toBe(false)

    handle!.applyRunStates({ n2: { status: 'running' } })
    await waitFor(() => expect(document.querySelector('.fc-node-badge.badge-running')).toBeInTheDocument())
    handle!.applyRunStates({ n2: { status: 'done' } })
    await waitFor(() => expect(document.querySelector('.fc-node-badge.badge-done')).toBeInTheDocument())
    handle!.clearRunState()
    await waitFor(() => expect(document.querySelector('.fc-node-badge')).toBeNull())
  })

  it('单击只选中（工具条），双击/工具条✎才开检查器（D3：拖动不弹面板）', async () => {
    const onSaveRequest = vi.fn()
    render(<FlowEditor initialFlow={generatedFlow} onSaveRequest={onSaveRequest} />)
    await screen.findByText('总结一下')

    // 单击 → 选中态 + 工具条（复制/删除），检查器不出现
    fireEvent.click(screen.getByText('总结一下'))
    await waitFor(() => expect(document.querySelector('.fc-node.is-selected')).toBeInTheDocument())
    expect(document.querySelector('.fc-node-toolbar')).toBeInTheDocument()
    expect(document.querySelector('.fc-inspector')).toBeNull()

    // 双击 → 检查器打开，表单引擎渲染注册表字段（Model 下拉 + Prompt 文本域）
    fireEvent.doubleClick(screen.getByText('总结一下'))
    await waitFor(() => expect(document.querySelector('.fc-inspector')).toBeInTheDocument())
    expect(document.querySelector('.fc-select')).toBeTruthy()
    expect(screen.getByText('提示词')).toBeInTheDocument() // 注册表英文标签 Prompt 经 t()

    // 关闭检查器 → 工具条✎ 重新打开
    document.querySelector('.fc-inspector-close')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await waitFor(() => expect(document.querySelector('.fc-inspector')).toBeNull())
    const editBtn = document.querySelector('.fc-node-toolbar button')!
    fireEvent.click(editBtn)
    await waitFor(() => expect(document.querySelector('.fc-inspector')).toBeInTheDocument())

    fireEvent.keyDown(window, { key: 's', metaKey: true })
    expect(onSaveRequest).toHaveBeenCalledTimes(1)
  })

  /* ── ?node=<id> 深链（2026-12-29 产品经理走查第 1 轮 P2-5）──
   * 运行门拒绝 / 失败定位把人直接送到那个节点的检查器：与双击同一个动作。
   * id 不在流程里（节点早被删了）就什么都不做——不崩、不开空面板。 */
  it('initialOpenNodeId：节点就位后开一次它的检查器；关掉不会再弹', async () => {
    render(<FlowEditor initialFlow={generatedFlow} initialOpenNodeId="n2" />)
    await waitFor(() => expect(document.querySelector('.fc-inspector')).toBeInTheDocument())
    // 开的是 n2 的面板：Prompt 文本域里是 n2 的提示词
    const prompt = Array.from(document.querySelectorAll('.fc-inspector textarea')).find(
      (el) => (el as HTMLTextAreaElement).value === 'hi',
    )
    expect(prompt).toBeTruthy()
    expect(document.querySelector('.fc-node.is-selected')).toBeTruthy()
    // 关掉 → 不再自动打开（只开一次）
    document.querySelector('.fc-inspector-close')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await waitFor(() => expect(document.querySelector('.fc-inspector')).toBeNull())
    await new Promise((r) => setTimeout(r, 50))
    expect(document.querySelector('.fc-inspector')).toBeNull()
  })

  it('initialOpenNodeId 指向不存在的节点 → 什么都不开', async () => {
    render(<FlowEditor initialFlow={generatedFlow} initialOpenNodeId="gone-node" />)
    await screen.findByText('总结一下')
    await new Promise((r) => setTimeout(r, 50))
    expect(document.querySelector('.fc-inspector')).toBeNull()
  })

  /* ── 编辑历史（2026-12-28 挑刺客户评审第 2 轮 #1）──
   *   §1 加节点 → ⌘Z 撤掉 → ⇧⌘Z 回来；撤销回原点时脏标记归零
   *   §2 删节点（连带连线）→ ⌘Z 复活，连线一起回来
   *   §3 复制 / 粘贴：新节点偏移 40、字段照抄、id 不撞
   *   §4 检查器改字段 → ⌘Z 退回上一个值
   *   §5 焦点在输入框里时 Z 不抢（文本编辑的撤销归输入框）
   *   §6 header 插槽拿到 canUndo / canRedo 与撤销 / 重做 */
  function setupHistory() {
    let handle: FlowEditorHandle | null = null
    let header: HeaderSlotProps | null = null
    render(
      <FlowEditor
        ref={(h) => {
          handle = h
        }}
        initialFlow={generatedFlow}
        header={(props) => {
          header = props
          return <div data-testid="hdr">header</div>
        }}
      />,
    )
    return {
      doc: () => handle!.getDocument(),
      dirty: () => handle!.isDirty(),
      slot: () => header!,
    }
  }

  it('§1 加节点 → 撤销 → 重做；撤销回原点时脏标记归零', async () => {
    const h = setupHistory()
    await screen.findByText('总结一下')
    expect(h.dirty()).toBe(false)
    fireEvent.click(document.querySelector('.fc-palette-fab') as HTMLButtonElement)
    fireEvent.click(screen.getByText('HTTP 请求'))
    await waitFor(() => expect(h.doc().nodes).toHaveLength(4))
    expect(h.dirty()).toBe(true)
    expect(h.slot().canUndo).toBe(true)
    expect(h.slot().canRedo).toBe(false)

    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    await waitFor(() => expect(h.doc().nodes).toHaveLength(3))
    expect(h.dirty()).toBe(false)
    expect(h.slot().canUndo).toBe(false)
    expect(h.slot().canRedo).toBe(true)

    fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true })
    await waitFor(() => expect(h.doc().nodes).toHaveLength(4))
    expect(h.dirty()).toBe(true)
    // 又改了：重做栈清空
    expect(h.slot().canRedo).toBe(false)
  })

  it('§2 删节点（连带连线）→ ⌘Z 复活，连线一起回来', async () => {
    const h = setupHistory()
    await screen.findByText('总结一下')
    expect(h.doc().edges).toHaveLength(2)
    fireEvent.click(screen.getByText('总结一下'))
    await waitFor(() => expect(document.querySelector('.fc-node-toolbar')).toBeInTheDocument())
    fireEvent.click(document.querySelector('.fc-node-toolbar button.is-danger') as HTMLButtonElement)
    await waitFor(() => expect(h.doc().nodes).toHaveLength(2))
    // n2 一走，两条边都没了
    expect(h.doc().edges).toHaveLength(0)

    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    await waitFor(() => expect(h.doc().nodes).toHaveLength(3))
    expect(h.doc().edges.map((e) => e.id).sort()).toEqual(['e1', 'e2'])
    expect(screen.getByText('总结一下')).toBeInTheDocument()
  })

  it('§3 复制 / 粘贴：新节点偏移 40、字段照抄、id 不撞；没选中时 ⌘C 不抢浏览器的', async () => {
    const h = setupHistory()
    await screen.findByText('总结一下')
    fireEvent.click(screen.getByText('总结一下'))
    await waitFor(() => expect(document.querySelector('.fc-node.is-selected')).toBeInTheDocument())
    fireEvent.keyDown(window, { key: 'c', metaKey: true })
    fireEvent.keyDown(window, { key: 'v', metaKey: true })
    await waitFor(() => expect(h.doc().nodes).toHaveLength(4))
    const copies = h.doc().nodes.filter((n) => (n.data as { label?: string }).label === '总结一下')
    expect(copies).toHaveLength(2)
    const orig = copies[0]!
    const copy = copies[1]!
    expect(copy.id).not.toBe(orig.id)
    expect(copy.data).toMatchObject({ name: 'llmAgentflow', model: 'p::m', prompt: 'hi' })
    expect(copy.position).toEqual({ x: orig.position!.x + 40, y: orig.position!.y + 40 })
    // 粘贴出来的副本是孤立的（不带走通向外面的连线）
    expect(h.doc().edges).toHaveLength(2)
    // ⌘Z：副本消失
    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    await waitFor(() => expect(h.doc().nodes).toHaveLength(3))
  })

  it('§4 检查器改字段 → ⌘Z 退回上一个值', async () => {
    const h = setupHistory()
    await screen.findByText('总结一下')
    fireEvent.doubleClick(screen.getByText('总结一下'))
    await waitFor(() => expect(document.querySelector('.fc-inspector')).toBeInTheDocument())
    // 检查器里有好几个文本域（系统提示词 / 提示词…）：按当前值认出 Prompt 那个
    const prompt = Array.from(document.querySelectorAll('.fc-inspector textarea')).find(
      (el): el is HTMLTextAreaElement => (el as HTMLTextAreaElement).value === 'hi',
    )!
    fireEvent.change(prompt, { target: { value: '新的提示词' } })
    await waitFor(() =>
      expect((h.doc().nodes[1]!.data as { prompt?: string }).prompt).toBe('新的提示词'),
    )
    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    await waitFor(() =>
      expect((h.doc().nodes[1]!.data as { prompt?: string }).prompt).toBe('hi'),
    )
  })

  it('§5 焦点在输入框里时 ⌘Z 不抢（文本编辑的撤销归输入框）', async () => {
    const h = setupHistory()
    await screen.findByText('总结一下')
    fireEvent.click(document.querySelector('.fc-palette-fab') as HTMLButtonElement)
    fireEvent.click(screen.getByText('HTTP 请求'))
    await waitFor(() => expect(h.doc().nodes).toHaveLength(4))
    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 'z', metaKey: true })
    // 给 React 一拍
    await new Promise((r) => setTimeout(r, 20))
    expect(h.doc().nodes).toHaveLength(4)
  })

  it('§6 header 插槽的 undo / redo 与快捷键是同一套历史', async () => {
    const h = setupHistory()
    await screen.findByText('总结一下')
    fireEvent.click(document.querySelector('.fc-palette-fab') as HTMLButtonElement)
    fireEvent.click(screen.getByText('HTTP 请求'))
    await waitFor(() => expect(h.doc().nodes).toHaveLength(4))
    h.slot().undo()
    await waitFor(() => expect(h.doc().nodes).toHaveLength(3))
    h.slot().redo()
    await waitFor(() => expect(h.doc().nodes).toHaveLength(4))
  })
})
