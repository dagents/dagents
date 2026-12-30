/**
 * FlowEditor —— 自研画布组合根（替换 vendor <Agentflow> 的唯一宿主组件）。
 *
 * 职责：
 *  - 文档状态所有权（nodes/edges/dirty），读写经 model/normalize 与持久化契约对齐
 *  - 交互：连线合法化（connection-rules）、palette 拖放/点击、键盘（Del 删除、
 *    Cmd/Ctrl+S 触发保存请求）、节点复制
 *  - 命令式 ref（FlowEditorHandle）：保存方取规范形文档、运行方注入徽章/边状态
 *  - 插槽：header（console 工具栏）、inspector（右侧属性面板）
 *
 * 不做：保存网络请求、运行轮询 —— 分别由页面客户端与 run/ 模块持有。
 */

import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useStoreApi,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
} from '@xyflow/react'
// RF 基础样式（节点绝对定位/handle/edge 基类）—— 缺了它节点按块级布局
// 摊满容器、边层量不出坐标（vendor 时代 flowise.css 承担的同位职责）。
import '@xyflow/react/dist/style.css'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { FlowData } from '@dagents/workflow'
import { FlowEdgeView } from './kit/EdgeView'
import { FlowNodeView } from './kit/NodeView'
import { StickyNoteView } from './kit/StickyNoteView'
import { EMPTY_RUN_STATE, RunStateProvider, type NodeRunStatus, type RunState } from './kit/run-state'
import { INPUT_HANDLE_ID, type CanvasDocument, type FlowNodeData, type StickyNoteData } from './model/flow-document'
import { normalizeDocument, serializeDocument } from './model/normalize'
import { anyNodeCenterVisible, nodeCenter } from './model/viewport-fit'
import { getSpec, knownNodeTypeLabel, nodeTypeLabel, type NodeSpec } from './registry/node-spec'
import { useI18n } from '@/i18n'
import { connectionAllowed } from './kit/connection-rules'
import { PALETTE_DND_TYPE, Palette } from './palette/Palette'
import { InspectorPanel } from './inspector/InspectorPanel'
import { FlowDocActionsProvider } from './use-flow-doc'

export type FlowRFNode = Node<FlowNodeData, 'flowNode'> | Node<StickyNoteData, 'stickyNote'>

/** 编辑历史的一帧（2026-12-28）：节点与连线的浅拷贝，选中态清零。 */
type Snapshot = { nodes: FlowRFNode[]; edges: Edge[] }

/** 历史栈上限（再多也没人往回翻 100 步）。 */
const HISTORY_LIMIT = 100
/** 视口自愈判定前等布局稳定的时长（容器最后一次变尺寸后）。 */
const VIEWPORT_FIT_SETTLE_MS = 300

/** 检查器里同一节点连续改字段的合并窗口（毫秒）。 */
const EDIT_COALESCE_MS = 1000

export interface FlowEditorHandle {
  getDocument(): FlowData
  isDirty(): boolean
  markSaved(): void
  fitView(): void
  /** 注入节点运行态；边状态（完成段/活动段）由 FlowEditor 按自有连线派生。 */
  applyRunStates(nodeStates: Record<string, { status: NodeRunStatus; error?: string }>): void
  clearRunState(): void
  /**
   * 当前单选节点 id（R10 试运行 P0，design-sharp §4.1）：null = 无选中 →
   * 「试运行」= 全图；有选中 →「试运行此节点」（scope.nodeIds=[id]）。
   * P1 多选另加多值出口。
   */
  getSelectedNodeId(): string | null
}

export interface HeaderSlotProps {
  isDirty: boolean
  /** 与 Cmd/Ctrl+S 同一条保存请求管线。 */
  requestSave(): void
  /** 编辑历史（2026-12-28）：顶栏的撤销 / 重做按钮；快捷键也在编辑器里。 */
  canUndo: boolean
  canRedo: boolean
  undo(): void
  redo(): void
}

/** 布局自动保存载荷（2026-09-06）：只含坐标与视口，服务端 merge。 */
export interface FlowLayoutPayload {
  positions: Record<string, { x: number; y: number }>
  viewport: { x: number; y: number; zoom: number }
}

export interface FlowEditorProps {
  initialFlow: unknown
  readOnly?: boolean
  onSaveRequest?(): void
  /** 布局自动保存（拖拽停/视口停后 debounce 触发）。静默 fire-and-forget ——
   *  不翻脏标记、不动保存状态（配置编辑仍走显式保存管线）。 */
  onLayoutPersist?(layout: FlowLayoutPayload): void
  header?(props: HeaderSlotProps): React.ReactNode
  /** 外部受控选中（如画布旁观跳转）暂不需要，选中纯内部态。 */
  /** ?node=<id> 深链（2026-12-29 产品走查第 1 轮）：运行门拒绝 / 失败定位把人直接送到那个节点的
   *  检查器——节点就位后开一次；id 不在流程里就什么都不做。 */
  initialOpenNodeId?: string | null
}

const nodeTypes = { flowNode: FlowNodeView, stickyNote: StickyNoteView }
const edgeTypes = { flowEdge: FlowEdgeView }

export const FlowEditor = forwardRef<FlowEditorHandle, FlowEditorProps>(function FlowEditor(
  { initialFlow, readOnly = false, onSaveRequest, onLayoutPersist, header, initialOpenNodeId = null },
  ref,
) {
  return (
    <ReactFlowProvider>
      <FlowEditorInner ref={ref} initialFlow={initialFlow} readOnly={readOnly} onSaveRequest={onSaveRequest} onLayoutPersist={onLayoutPersist} header={header} initialOpenNodeId={initialOpenNodeId} />
    </ReactFlowProvider>
  )
})

const FlowEditorInner = forwardRef<FlowEditorHandle, FlowEditorProps>(function FlowEditorInner(
  { initialFlow, readOnly = false, onSaveRequest, onLayoutPersist, header, initialOpenNodeId = null },
  ref,
) {
  const { t } = useI18n()
  // 没有 label 的存量节点：缺省名 = 类型的界面名（展示名单源，与面板同一个名字）
  const initialDoc = useMemo<CanvasDocument>(
    () => normalizeDocument(initialFlow, (name) => t(knownNodeTypeLabel(name) ?? '')),
    [initialFlow, t],
  )
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowRFNode>(initialDoc.nodes as FlowRFNode[])
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialDoc.edges as Edge[])
  const [dirty, setDirty] = useState(false)
  const [nodeRunStates, setNodeRunStates] = useState<RunState['nodeStates']>({})
  /** 选中（工具条/删除跟随），单击即选。 */
  const [selectedId, setSelectedId] = useState<string | null>(null)
  /** 检查器目标：双击节点或工具条「编辑」打开（D3 —— 单击只选中，拖动
   * 节点不会反复弹面板）。 */
  const [inspectorId, setInspectorId] = useState<string | null>(null)
  const { screenToFlowPosition, fitView, setCenter } = useReactFlow()
  const seeded = useRef(false)

  // viewport 由 RF onMove 持续写 ref（不触发重渲染）
  const viewportRef = useRef<{ x: number; y: number; zoom: number } | undefined>(initialDoc.viewport)

  // ── 布局自动保存（2026-09-06）：拖拽/视口停后 debounce 静默提交 ──
  // 只发 positions+viewport（服务端 merge），不翻脏标记 —— 用户未保存的
  // 配置编辑仍是草稿；布局是纯视觉调整，刷新即回退的体验不可接受。
  // 声明必须在 handleNodesChange 之前（其依赖数组引用本回调）。
  const nodesRef = useRef(nodes)
  useEffect(() => {
    nodesRef.current = nodes
  }, [nodes])
  const edgesRef = useRef(edges)
  useEffect(() => {
    edgesRef.current = edges
  }, [edges])

  const layoutTimerRef = useRef<number | undefined>(undefined)
  const scheduleLayoutPersist = useCallback(() => {
    if (readOnly || !onLayoutPersist) return
    window.clearTimeout(layoutTimerRef.current)
    layoutTimerRef.current = window.setTimeout(() => {
      const vp = viewportRef.current
      if (!vp) return
      const positions: Record<string, { x: number; y: number }> = {}
      for (const n of nodesRef.current) {
        positions[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) }
      }
      onLayoutPersist({ positions, viewport: vp })
    }, 800)
  }, [readOnly, onLayoutPersist])
  useEffect(() => () => window.clearTimeout(layoutTimerRef.current), [])

  /* ── 编辑历史（2026-12-28 挑刺客户评审第 2 轮 #1）────────────────────────
   * 此前画布没有撤销 / 重做，也没有复制粘贴：手滑删了节点只能不保存刷新（丢掉这次
   * 会话的全部改动）或认栽。快照式历史：每次结构性改动（加 / 删 / 复制 / 连线 /
   * 检查器改字段 / 拖动 / 便签调尺寸）之前把 { nodes, edges } 压栈；撤销把当前态
   * 压进重做栈、恢复上一帧。脏标记按「栈深 ≠ 上次保存时的栈深」判——从保存点之前
   * 分支出去（撤销后又改）一律视为脏，不会把没保存的东西说成已保存。 */
  const historyRef = useRef<{
    undo: Snapshot[]
    redo: Snapshot[]
    savedDepth: number
    lastEdit: { key: string; at: number } | null
  }>({ undo: [], redo: [], savedDepth: 0, lastEdit: null })
  /** 内部剪贴板（Cmd/Ctrl+C → V，同一次会话内；不碰系统剪贴板）。 */
  const clipboardRef = useRef<Snapshot | null>(null)
  /** 历史栈变了 → 让 header 插槽重算 canUndo / canRedo。 */
  const [historyTick, setHistoryTick] = useState(0)
  void historyTick

  const snapshotOf = useCallback(
    (): Snapshot => ({
      nodes: nodesRef.current.map(
        (n) =>
          ({
            ...n,
            data: { ...(n.data as object) },
            position: { ...n.position },
            selected: false,
            dragging: false,
          }) as FlowRFNode,
      ),
      edges: edgesRef.current.map((e) => ({ ...e, selected: false })),
    }),
    [],
  )

  const pushHistory = useCallback(
    (editKey?: string): void => {
      if (readOnly) return
      const h = historyRef.current
      if (editKey) {
        const now = Date.now()
        // 检查器里连续改同一个节点的字段：合并成一步（否则每敲一个字都是一步）
        if (h.lastEdit?.key === editKey && now - h.lastEdit.at < EDIT_COALESCE_MS) {
          h.lastEdit.at = now
          return
        }
        h.lastEdit = { key: editKey, at: now }
      } else {
        h.lastEdit = null
      }
      h.undo.push(snapshotOf())
      if (h.undo.length > HISTORY_LIMIT) h.undo.shift()
      h.redo = []
      if (h.undo.length < h.savedDepth) h.savedDepth = -1
      setHistoryTick((n) => n + 1)
    },
    [readOnly, snapshotOf],
  )

  const restore = useCallback(
    (snapshot: Snapshot): void => {
      setNodes(snapshot.nodes)
      setEdges(snapshot.edges)
      const h = historyRef.current
      h.lastEdit = null
      setDirty(h.undo.length !== h.savedDepth)
      setHistoryTick((n) => n + 1)
      scheduleLayoutPersist()
      setSelectedId(null)
      setInspectorId(null)
    },
    [setNodes, setEdges, scheduleLayoutPersist],
  )

  const undo = useCallback((): void => {
    if (readOnly) return
    const h = historyRef.current
    const prev = h.undo.pop()
    if (!prev) return
    h.redo.push(snapshotOf())
    restore(prev)
  }, [readOnly, snapshotOf, restore])

  const redo = useCallback((): void => {
    if (readOnly) return
    const h = historyRef.current
    const next = h.redo.pop()
    if (!next) return
    h.undo.push(snapshotOf())
    restore(next)
  }, [readOnly, snapshotOf, restore])

  /** 选中的节点 + 它们之间的内部连线（节点之间的边跟着走，通向外面的不跟）。 */
  const selectionSnapshot = useCallback((): Snapshot | null => {
    const sel = nodesRef.current.filter((n) => n.selected)
    if (sel.length === 0) return null
    const ids = new Set(sel.map((n) => n.id))
    const snap = snapshotOf()
    return {
      nodes: snap.nodes.filter((n) => ids.has(n.id)),
      edges: snap.edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
    }
  }, [snapshotOf])

  const copySelection = useCallback((): boolean => {
    if (readOnly) return false
    const snap = selectionSnapshot()
    if (!snap) return false
    clipboardRef.current = snap
    return true
  }, [readOnly, selectionSnapshot])

  /** 分配不撞的节点 id：沿用 `<原名>_<n>`，n 取现有 + 本次已占里的最大序号 + 1。 */
  const allocId = (base: string, taken: Set<string>): string => {
    const exists = (id: string): boolean => taken.has(id) || nodesRef.current.some((n) => n.id === id)
    const m = /^(.*)_(\d+)$/.exec(base)
    const prefix = m?.[1] ?? base
    let max = -1
    for (const n of nodesRef.current) {
      const mm = /^(.*)_(\d+)$/.exec(n.id)
      if (mm && mm[1] === prefix) max = Math.max(max, Number(mm[2]))
    }
    for (const id of taken) {
      const mm = /^(.*)_(\d+)$/.exec(id)
      if (mm && mm[1] === prefix) max = Math.max(max, Number(mm[2]))
    }
    let id = `${prefix}_${max + 1}`
    while (exists(id)) id = `${prefix}_${++max + 1}`
    taken.add(id)
    return id
  }

  const pasteSnapshot = useCallback(
    (snap: Snapshot): void => {
      if (readOnly || snap.nodes.length === 0) return
      pushHistory()
      const taken = new Set<string>()
      const idMap = new Map<string, string>()
      const PASTE_OFFSET = 40
      const newNodes = snap.nodes.map((n) => {
        const id = allocId(n.id, taken)
        idMap.set(n.id, id)
        return {
          ...n,
          data: { ...(n.data as object) },
          id,
          selected: true,
          position: { x: n.position.x + PASTE_OFFSET, y: n.position.y + PASTE_OFFSET },
        } as FlowRFNode
      })
      const newEdges = snap.edges.flatMap((e) => {
        const source = idMap.get(e.source)
        const target = idMap.get(e.target)
        if (!source || !target) return []
        return [
          {
            ...e,
            id: `${source}-${e.sourceHandle ?? 'output'}-${target}`,
            source,
            target,
            selected: false,
          } as Edge,
        ]
      })
      setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false }) as FlowRFNode), ...newNodes])
      setEdges((es) => [...es.map((e) => ({ ...e, selected: false }) as Edge), ...newEdges])
      setDirty(true)
      scheduleLayoutPersist()
    },
    [readOnly, pushHistory, setNodes, setEdges, scheduleLayoutPersist],
  )

  const pasteClipboard = useCallback((): boolean => {
    const clip = clipboardRef.current
    if (!clip) return false
    pasteSnapshot(clip)
    return true
  }, [pasteSnapshot])

  /** Cmd/Ctrl+D：把选中项复制一份（等同「复制 + 粘贴」一步）。 */
  const duplicateSelection = useCallback((): boolean => {
    const snap = selectionSnapshot()
    if (!snap) return false
    pasteSnapshot(snap)
    return true
  }, [selectionSnapshot, pasteSnapshot])

  // 边状态派生（单向数据流）：源+目标都 done → 完成段；源 done + 目标
  // running → 活动段（dash 流动）。取代 vendor 时代借
  // getReactFlowInstance().setEdges() 绕过 React 状态的写法。
  const runState = useMemo<RunState>(() => {
    if (Object.keys(nodeRunStates).length === 0) return EMPTY_RUN_STATE
    const isDone = (id: string): boolean => nodeRunStates[id]?.status === 'done'
    const isRunning = (id: string): boolean => nodeRunStates[id]?.status === 'running'
    const edgeStates: RunState['edgeStates'] = {}
    for (const e of edges) {
      if (isDone(e.source) && isDone(e.target)) edgeStates[e.id] = 'done'
      else if (isDone(e.source) && isRunning(e.target)) edgeStates[e.id] = 'active'
    }
    return { nodeStates: nodeRunStates, edgeStates }
  }, [nodeRunStates, edges])

  // 空画布自动补 Start（vendor 同款行为；seed 不算用户改动，不标脏）
  useEffect(() => {
    if (seeded.current || readOnly) return
    seeded.current = true
    if (nodes.length === 0) {
      addNode('startAgentflow', { x: 80, y: 160 }, { markDirty: false })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 测量加固：RF 的 NodeRenderer ResizeObserver→updateNodeInternals 回路
  // 在部分环境（IAB webview 实测）不触发 —— 节点永远 visibility:hidden、
  // 边层空。这里在「存在未测量节点」时主动驱动一次 store 测量（与 RO
  // 回调同一入口，幂等；dimensions 变化不计入脏标记，见 handleNodesChange）。
  const bodyRef = useRef<HTMLDivElement | null>(null)

  // 保存的视口在当前窗口里一个节点都看不到（桌面存下的视口原样搬到手机上多半如此，
  // 2026-12-28 挑刺客户评审第 2 轮 #7）：首屏改为 fitView。只看「有没有节点中心落在
  // 可见矩形里」——放大看局部的已存视口里总有一个节点在，不会被误判。
  const fittedRef = useRef(false)
  useEffect(() => {
    if (fittedRef.current || !initialDoc.viewport || nodes.length === 0) return
    if (!nodes.every((n) => n.measured != null)) return
    const root = bodyRef.current
    const savedViewport = initialDoc.viewport
    if (!root || !savedViewport) return
    // 等布局稳定再判：挂载瞬间容器还没撑开（侧栏 / 面板过渡中），拿那一刻的尺寸去判会把
    // 明明有节点的视口当成「全在视口外」——多 fit 一次还把改过的视口自动存回去，用户
    // 保存的缩放 / 平移就丢了（挑刺客户第 5 轮补 e2e 时撞见）。容器每变一次尺寸就重新
    // 计时，最后一次变化 300ms 后才判。
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = (): void => {
      if (fittedRef.current) return
      const { width, height } = root.getBoundingClientRect()
      if (width === 0 || height === 0) return
      fittedRef.current = true
      // 判定在 model/viewport-fit（纯函数，有单测钉住几何）
      if (!anyNodeCenterVisible(savedViewport, { width, height }, nodesRef.current)) {
        fitView({ padding: 0.25, maxZoom: 1, duration: 0 })
      }
    }
    const arm = (): void => {
      clearTimeout(timer)
      timer = setTimeout(check, VIEWPORT_FIT_SETTLE_MS)
    }
    arm()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(arm)
    ro?.observe(root)
    return () => {
      clearTimeout(timer)
      ro?.disconnect()
    }
  }, [nodes, initialDoc.viewport, fitView])

  const store = useStoreApi()
  const kickMeasurement = useCallback(() => {
    const root = bodyRef.current
    if (!root) return
    const updates = new Map<string, { id: string; nodeElement: HTMLDivElement; force: true }>()
    for (const el of Array.from(root.querySelectorAll<HTMLDivElement>('.react-flow__node[data-id]'))) {
      const id = el.getAttribute('data-id')
      if (id) updates.set(id, { id, nodeElement: el, force: true })
    }
    if (updates.size > 0) store.getState().updateNodeInternals(updates)
  }, [store])
  useEffect(() => {
    if (!nodes.some((n) => n.measured == null)) return
    const t = window.setTimeout(kickMeasurement, 60)
    return () => window.clearTimeout(t)
  }, [nodes, kickMeasurement])

  // Cmd/Ctrl+S —— 保存请求走页面客户端管线（拓扑干跑 + PUT）
  // Cmd/Ctrl+Z / Shift+Z（或 Y）—— 撤销 / 重做；C / V —— 复制 / 粘贴选中节点；D —— 再制。
  // 焦点在输入框 / 文本域里时除保存外一律不抢（那里 Z / C / V 是文本编辑的）。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return
      const key = e.key.toLowerCase()
      if (key === 's') {
        e.preventDefault()
        onSaveRequest?.()
        return
      }
      if (readOnly) return
      const target = e.target as HTMLElement | null
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (typing) return
      // 没有选中节点时 C / V / D 交还给浏览器（用户可能在别处复制文字）
      const handled =
        key === 'z'
          ? (e.shiftKey ? (redo(), true) : (undo(), true))
          : key === 'y'
            ? (redo(), true)
            : key === 'c'
              ? copySelection()
              : key === 'v'
                ? pasteClipboard()
                : key === 'd'
                  ? duplicateSelection()
                  : false
      if (handled) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onSaveRequest, readOnly, undo, redo, copySelection, pasteClipboard, duplicateSelection])

  /** 正在调尺寸的便签（RF 的 resize 变更每帧一条，resizing 在首尾帧翻转）。 */
  const resizingRef = useRef<Set<string>>(new Set())
  const handleNodesChange = useCallback(
    (changes: NodeChange<FlowRFNode>[]) => {
      // 删除键删节点 / 开始拖动便签边角：先把当前态压进历史（refs 里是改动前的快照）
      if (changes.some((c) => c.type === 'remove')) pushHistory()
      for (const c of changes) {
        // 便签的 NodeResizer 走 dimensions 变更，resizing 在首尾帧翻转
        if (c.type !== 'dimensions') continue
        if (c.resizing && !resizingRef.current.has(c.id)) {
          resizingRef.current.add(c.id)
          pushHistory()
        } else if (!c.resizing) {
          resizingRef.current.delete(c.id)
        }
      }
      onNodesChange(changes)
      if (changes.some((c) => c.type === 'position' || c.type === 'remove' || c.type === 'add')) {
        setDirty(true)
      }
      // 坐标变更（拖动逐帧，debounce 合并到停手后一拍）触发布局自动保存
      if (changes.some((c) => c.type === 'position')) {
        scheduleLayoutPersist()
      }
      // RF 会把内部 measured 尺寸写回 node；便签的手调尺寸要跟随
    },
    [onNodesChange, scheduleLayoutPersist, pushHistory],
  )

  const handleEdgesChange = useCallback(
    (changes: EdgeChange<Edge>[]) => {
      // 删除键删边：同样先压栈
      if (changes.some((c) => c.type === 'remove')) pushHistory()
      onEdgesChange(changes)
      if (changes.some((c) => c.type === 'remove' || c.type === 'add')) {
        setDirty(true)
      }
    },
    [onEdgesChange, pushHistory],
  )

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!connectionAllowed(edges, connection)) return
      pushHistory()
      setEdges((eds) =>
        addEdge(
          {
            ...connection,
            // id 必须含 sourceHandle：condition 的 true/false 两个句柄可以
            // 各连一条边到同一目标（引擎按 handle 路由），同对边 id 冲突会
            // 炸 React key 与运行态点亮映射。
            id: `${connection.source}-${connection.sourceHandle ?? 'output'}-${connection.target}`,
            targetHandle: INPUT_HANDLE_ID,
            type: 'flowEdge',
          },
          eds,
        ),
      )
      setDirty(true)
    },
    [edges, setEdges, pushHistory],
  )

  /** 新节点 id：`<registryName>_<n>`，n 取同前缀最大序号 +1。 */
  const nextId = (name: string): string => {
    let max = -1
    for (const n of nodes) {
      const m = /^(.*)_(\d+)$/.exec(n.id)
      if (m && m[1] === name) max = Math.max(max, Number(m[2]))
    }
    return `${name}_${max + 1}`
  }

  const addNode = useCallback(
    (specName: string, position: { x: number; y: number }, opts?: { markDirty?: boolean }): string => {
      const spec = getSpec(specName)
      const id = nextId(specName)
      // 缺省名 = 类型的界面名（展示名单源 nodeTypeLabel，与面板 / 模板预览同一个名字；
      // 2026-12-28 此前是注册表英文 label）。落盘的是创建那一刻的语言，之后是用户自己的名字。
      const data: FlowNodeData = spec
        ? { name: specName, label: t(nodeTypeLabel(specName)), ...structuredClone(spec.defaultData) }
        : { name: specName, label: specName }
      // 空画布自动补 Start 不算用户改动：不进历史
      if (opts?.markDirty !== false) pushHistory()
      setNodes((ns) => [
        ...ns,
        { id, type: 'flowNode', position, data } as FlowRFNode,
      ])
      if (opts?.markDirty !== false) setDirty(true)
      return id
    },
    // nextId 读 nodes 快照 —— 通过 setNodes 函数式更新内部推导，避免依赖漂移
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, setNodes, t, pushHistory],
  )

  const addStickyNote = useCallback(
    (position: { x: number; y: number }): string => {
      let max = -1
      for (const n of nodes) {
        const m = /^stickyNote_(\d+)$/.exec(n.id)
        if (m) max = Math.max(max, Number(m[1]))
      }
      const id = `stickyNote_${max + 1}`
      pushHistory()
      setNodes((ns) => [...ns, { id, type: 'stickyNote', position, data: { text: '' } } as FlowRFNode])
      setDirty(true)
      return id
    },
    // nodes 快照推 id —— 函数式更新内推导
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, setNodes, pushHistory],
  )

  const addFromSpec = useCallback(
    (item: NodeSpec | 'stickyNote') => {
      // 点击添加：视口内交错落点，避免完全重叠
      const n = nodes.length
      const position = { x: 200 + (n % 5) * 60, y: 120 + Math.floor(n / 5) * 80 }
      if (item === 'stickyNote') {
        addStickyNote(position)
        return
      }
      addNode(item.name, position)
    },
    [nodes.length, addNode, addStickyNote],
  )

  const updateNodeData = useCallback(
    (id: string, patch: Record<string, unknown>) => {
      // 同一节点连续改字段合并成一步（pushHistory 的 editKey）
      pushHistory(`edit:${id}`)
      setNodes((ns) =>
        ns.map((n) => (n.id === id ? ({ ...n, data: { ...n.data, ...patch } } as FlowRFNode) : n)),
      )
      setDirty(true)
    },
    [setNodes, pushHistory],
  )

  const deleteNode = useCallback(
    (id: string) => {
      pushHistory()
      setNodes((ns) => ns.filter((n) => n.id !== id))
      setEdges((es) => es.filter((e) => e.source !== id && e.target !== id))
      setDirty(true)
      if (selectedId === id) setSelectedId(null)
      if (inspectorId === id) setInspectorId(null)
    },
    [setNodes, setEdges, selectedId, inspectorId, pushHistory],
  )

  const duplicateNode = useCallback(
    (id: string) => {
      const src = nodes.find((n) => n.id === id)
      if (!src || src.type !== 'flowNode') return
      const name = (src.data as FlowNodeData).name
      const newId = nextId(`${name}_copy`)
      pushHistory()
      setNodes((ns) => [
        ...ns,
        {
          ...structuredClone(src),
          id: newId,
          selected: false,
          position: { x: src.position.x + 48, y: src.position.y + 48 },
        } as FlowRFNode,
      ])
      setDirty(true)
    },
    // nextId 读 nodes 快照（同 addNode）—— 函数式更新内推导，避免依赖漂移
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, setNodes, pushHistory],
  )

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault()
      const specName = event.dataTransfer.getData(PALETTE_DND_TYPE)
      if (!specName) return
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY })
      if (specName === 'stickyNote') {
        addStickyNote({ x: position.x - 110, y: position.y - 60 })
        return
      }
      addNode(specName, { x: position.x - 90, y: position.y - 20 })
    },
    [addNode, addStickyNote, screenToFlowPosition],
  )

  useImperativeHandle(
    ref,
    () => ({
      getDocument: () =>
        serializeDocument({
          nodes: nodes as CanvasDocument['nodes'],
          edges: edges as CanvasDocument['edges'],
          viewport: viewportRef.current,
        }),
      isDirty: () => dirty,
      // 保存点 = 当前的历史栈深；撤销回这个深度就是「与已保存一致」，不标脏
      markSaved: () => {
        historyRef.current.savedDepth = historyRef.current.undo.length
        setDirty(false)
      },
      fitView: () => fitView({ padding: 0.2, duration: 200 }),
      applyRunStates: (next: RunState['nodeStates']) => setNodeRunStates(next),
      clearRunState: () => setNodeRunStates({}),
      getSelectedNodeId: () => selectedId,
      // nodes/edges 在 handle 闭包里必须是最新值 —— useImperativeHandle 依赖数组见下
    }),
    [nodes, edges, dirty, fitView, selectedId],
  )

  const onMoveEnd = useCallback(
    (_e: unknown, vp: { x: number; y: number; zoom: number }) => {
      viewportRef.current = vp
      scheduleLayoutPersist()
    },
    [scheduleLayoutPersist],
  )

  // 选中变化（memoize：RF 文档要求 onChange 稳定引用，否则每渲染反复挂卸
  // handler）。检查器打开的节点被取消选中时同步收起。
  const handleSelectionChange = useCallback(
    ({ nodes: selected }: { nodes: Array<{ id: string }> }) => {
      setSelectedId(selected.length === 1 ? selected[0]!.id : null)
    },
    [],
  )
  useEffect(() => {
    if (selectedId === null) setInspectorId(null)
  }, [selectedId])

  // 双击节点 → 检查器（D3：单击只选中出工具条，拖动不弹面板）
  const handleNodeDoubleClick = useCallback((_e: unknown, node: { id: string }) => {
    setSelectedId(node.id)
    setInspectorId(node.id)
  }, [])

  // ?node=<id> 深链：节点就位后立刻选中它（高亮），布局稳定后开一次检查器（与双击同一个
  // 动作）；开过就不再开。检查器不能与选中同一拍开：RF 同步受控 nodes 的选中态时会先报
  // 一次空选择再报新选择，「取消选中即收起检查器」的规则会把刚开的面板关掉（真机复现）。
  // 目标不在眼前（保存的视口只看局部 / 桌面视口搬到手机上）→ 同一拍把它挪到视野中间
  // ——否则面板开了、人却不知道开的是哪个节点。判定与视口自愈同一个纯函数。
  const openedInitialNodeRef = useRef(false)
  const centerTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    const id = initialOpenNodeId
    if (!id || openedInitialNodeRef.current) return
    if (!nodes.some((n) => n.id === id)) return
    openedInitialNodeRef.current = true
    setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === id }) as FlowRFNode))
    // 计时器放 ref：本 effect 的依赖（nodes）在测量期间还会变，重跑时早退，不能顺手把计时清掉
    centerTimerRef.current = setTimeout(() => {
      centerTimerRef.current = undefined
      // 节点还在（没被这几百毫秒里的操作删掉）才开面板
      if (nodesRef.current.some((n) => n.id === id)) {
        setSelectedId(id)
        setInspectorId(id)
      }
      const root = bodyRef.current
      const target = nodesRef.current.find((n) => n.id === id)
      const vp = viewportRef.current
      if (!root || !target || !vp) return
      const { width, height } = root.getBoundingClientRect()
      if (width === 0 || height === 0) return
      if (anyNodeCenterVisible(vp, { width, height }, [target])) return
      const { cx, cy } = nodeCenter(target)
      setCenter(cx, cy, { zoom: Math.max(vp.zoom > 0 ? vp.zoom : 1, 0.8), duration: 300 })
    }, VIEWPORT_FIT_SETTLE_MS)
  }, [initialOpenNodeId, nodes, setNodes, setCenter])
  // 故意不在卸载时清这个计时器：开发模式 StrictMode 会把 effect 跑两遍（挂载 → 清理 →
  // 再挂载），清理那一拍会把第一遍上的计时器清掉，而第二遍因 openedRef 早退不再上——
  // 面板永远开不出来（e2e 走 dev server 时复现）。300ms 后回调只读 ref、调 setter，
  // 组件真卸载了也是空操作。

  const selectedNode = selectedId ? (nodes.find((n) => n.id === selectedId) ?? null) : null
  const inspectorNode = inspectorId ? (nodes.find((n) => n.id === inspectorId) ?? null) : null

  const docActions = useMemo(
    () => ({
      updateNodeData,
      duplicateNode,
      deleteNode,
      openInspector: (id: string) => {
        setSelectedId(id)
        setInspectorId(id)
      },
      writable: !readOnly,
    }),
    [updateNodeData, duplicateNode, deleteNode, readOnly],
  )

  const headerNode = header?.({
    isDirty: dirty,
    requestSave: () => onSaveRequest?.(),
    canUndo: historyRef.current.undo.length > 0,
    canRedo: historyRef.current.redo.length > 0,
    undo,
    redo,
  })

  return (
    <div className="fc-root">
      <FlowDocActionsProvider value={docActions}>
        <RunStateProvider value={runState}>
          {headerNode && <div className="fc-header-slot">{headerNode}</div>}
          <div className="fc-body" ref={bodyRef}>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              defaultEdgeOptions={{ type: 'flowEdge' }}
              onNodesChange={handleNodesChange}
              onEdgesChange={handleEdgesChange}
              onConnect={readOnly ? undefined : handleConnect}
              onSelectionChange={handleSelectionChange}
              onNodeDoubleClick={readOnly ? undefined : handleNodeDoubleClick}
              onDrop={readOnly ? undefined : onDrop}
              onDragOver={readOnly ? undefined : ((e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move' }) as React.DragEventHandler}
              onMoveEnd={onMoveEnd}
              // 拖动开始前压栈（拖动过程逐帧改 position，只在起点记一步）
              onNodeDragStart={readOnly ? undefined : () => pushHistory()}
              ariaLabelConfig={{
                'controls.ariaLabel': t('画布控件'),
                'controls.zoomIn.ariaLabel': t('放大'),
                'controls.zoomOut.ariaLabel': t('缩小'),
                'controls.fitView.ariaLabel': t('适应画布'),
                'minimap.ariaLabel': t('小地图'),
              }}
              // 有持久化视口就原样还原；没有（生成器/新 flow 的绝对坐标可能
              // 在视口外）就 fitView 适配 —— 两者互斥，fitView 时不给 defaultViewport
              defaultViewport={initialDoc.viewport ? initialDoc.viewport : undefined}
              fitView={!initialDoc.viewport}
              fitViewOptions={{ padding: 0.25, maxZoom: 1 }}
              deleteKeyCode={readOnly ? null : ['Backspace', 'Delete']}
              nodesDraggable={!readOnly}
              nodesConnectable={!readOnly}
              edgesReconnectable={false}
              elementsSelectable
              minZoom={0.2}
              maxZoom={2}
              proOptions={{ hideAttribution: true }}
            >
              <Background variant={BackgroundVariant.Dots} gap={22} size={1.5} />
              <Controls showInteractive={false} position="bottom-right" />
              {/* MiniMap 归位右下（2026-10-09 验收反馈）：bottom-left 时紧贴
                  侧栏、悬在对话记录旁且无任何标识——看起来像一块来历不明的
                  浮动残影。挪到 Controls 上方的导航控件区，与缩放控件同列。 */}
              <MiniMap pannable zoomable position="bottom-right" />
            </ReactFlow>
            {!readOnly && <Palette onAdd={addFromSpec} />}
            {inspectorNode && !readOnly && (
              <InspectorPanel
                node={inspectorNode as CanvasDocument['nodes'][number]}
                document={{ nodes: nodes as CanvasDocument['nodes'], edges: edges as CanvasDocument['edges'] }}
                onChange={(patch) => updateNodeData(inspectorNode.id, patch)}
                onClose={() => setInspectorId(null)}
              />
            )}
          </div>
        </RunStateProvider>
      </FlowDocActionsProvider>
    </div>
  )
})
