'use client'

/* eslint-disable @typescript-eslint/no-explicit-any -- 存量 flowData 的节点/边是宽松 JSON（gateway 透传存储），新画布读入侧由 model/normalize 归一 */

/**
 * Canvas Kit 页客户端 —— 自研画布（flow-canvas/）的宿主。
 *
 * 与旧 FlowiseCanvas（vendor/agentflow 宿主）同一 props 契约、同一套
 * console 自有的运行/结果/工具栏逻辑（逐行移植自 flowise-canvas.tsx，
 * 2026-08-22~09-05 的产品裁决全部保留）；差异只在画布本体：
 *  - <Agentflow> → <FlowEditor>（header 插槽 + FlowEditorHandle）
 *  - vendor ref 徽章/setEdges 边状态 → applyRunStates 单向注入
 *  - convertToFlowiseFormat 形状税 → FlowEditor 内部 model/normalize
 * 类名沿用 console 自有的 .canvas-*（canvas.css 继续生效，e2e 选择器不变）；
 * 顶栏容器类从 vendor 的 .agentflow-* 改名 .canvas-header-*。
 */

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { HumanInputAnswerFields } from '@/components/human-input-answer-fields'
import { extractHumanInputPrompts, buildHumanInputsState } from '@/lib/flow-human-inputs'
import type { FlowData } from '@dagents/workflow'
import { validateFlowTopology, extractFlowPermissions } from '@dagents/workflow'
import {
  explainTopologyIssue,
  explainTopologyIssues,
  nodeLabelResolver,
  type ExplainContext,
  type TopologyIssue,
} from '@/lib/topology-explain'
import { explainGatewayRejection } from '@/lib/gateway-error-explain'
import { RunPermissionSummary } from '@/components/canvas/run-permission-summary'
import { useToast } from '@/components/toast'
import { useI18n, readLocalePreference } from '@/i18n'
import { runPageHref } from '@/lib/runs'
import { Icon } from '@/components/icon'
import { pickDirectory, createDirectory, directoryOptionLabel } from '@/lib/directories'
import { fetchRunNodeSpans, runDurationMsOf, type RunNodeSpan } from '@/lib/node-spans'
import { trialStoppedAtInputNode } from '@/lib/trial-stopped-at-input'
import { formatDuration } from '@/lib/format'
import { isTerminalRunStatus, stoppedStatusLabel } from '@/lib/run-status'
import type { DeliverableItem } from '@dagents/contracts'
import { usePolling } from '@/lib/use-polling'
import {
  SaveFlowTemplateDialog,
  scanTemplateParamNames,
} from '@/components/save-flow-template-dialog'
import { FlowVersionsDialog } from '@/components/canvas/flow-versions-dialog'
import { FlowContextDialog } from '@/components/canvas/flow-context-dialog'
import {
  FlowEditor,
  type FlowEditorHandle,
  type HeaderSlotProps,
  type NodeRunStatus,
} from '@/components/flow-canvas'
import { type TerminalSendResult } from '@/components/run-terminal'
import { CanvasResultsPanel, type CanvasRunState } from '@/components/canvas/canvas-results-panel'
import { TrialRunPanel } from '@/components/canvas/trial-run-panel'
import { CanvasTriggerButtons } from '@/components/canvas/canvas-trigger-buttons'
import { useTrialRun } from '@/lib/use-trial-run'
import { useNotificationPermissionRequest } from '@/lib/use-task-notification'
import { useRunLive } from '@/lib/use-run-live'
// .kbd（统一 kbd 键帽，shortcuts.css 单一定义、GL03/GL06 全站共用）
import '@/styles/shortcuts.css'
import '@/styles/flow-canvas.css'
import './canvas.css'

/** 未保存守卫的 confirm 文案（confirm 是原生弹窗，走不了 React i18n ——
 *  读当前 locale 给双语；默认中文）。locale 读取走 i18n 模块的单源
 *  helper（存储键 + 解析规则与 Provider 共用）。 */
function unsavedMessage(): string {
  return readLocalePreference() === 'en'
    ? 'Canvas has unsaved changes. Leave anyway?'
    : '画布有未保存的修改，确定离开吗？'
}

export interface CanvasKitPageProps {
  flowId: string
  flowName?: string
  initialFlow: {
    nodes: any[]
    edges: any[]
    viewport?: any
  }
  onSave?: (data: FlowData) => Promise<void>
  readOnly?: boolean
  /** 旁观一个已有运行（如列表「运行」/ 历史行「重跑」触发）：挂载后自动轮询并点亮节点/连线。 */
  watchRunId?: string | null
  /** flow 级上下文（P2a，2026-10-04）：服务端取的 flows.context_md。 */
  initialContextMd?: string | null
  /** ?created=1 —— 模板实例化落地：显示一次性首跑引导条。 */
  firstRunHint?: boolean
  /** ?dialog=schedule|webhook —— 挂载即打开那个触发源对话框（首页卡片「上次没起来」的深链）。 */
  initialDialog?: 'schedule' | 'webhook' | null
  /** ?node=<id> —— 挂载即打开那个节点的检查器（运行门拒绝 / 失败定位的深链，2026-12-29）。 */
  initialNodeId?: string | null
}

/** span 展示工具（formatSpanPayload / spanToDisplay / activity 流 / tokens
 *  徽章 / LiveElapsed）已随结果面板迁 canvas-results-panel.tsx
 *  （2026-09-22 解耦）。 */

/**
 * 拓扑问题清单 → toast 文案片段：展示前 limit 条**人话**（lib/topology-explain 按
 * code 出译文、节点 id 换成画布上的名字——此前直接拼校验器的英文机器串），
 * 超出部分折叠为「等 {n} 条」计数。
 */
function formatTopologyIssues(
  issues: ReadonlyArray<TopologyIssue>,
  limit: number,
  ctx: ExplainContext,
): string {
  const shown = explainTopologyIssues(issues.slice(0, limit), ctx).join('；')
  return issues.length > limit ? `${shown} …${ctx.t('等 {n} 条', { n: issues.length })}` : shown
}

/** gateway run_node_spans.status → 画布运行态徽章。
 *  rejected（2026-10-07 工程决策 9d）映射 waiting（黄系非红——「可重试」
 *  视觉）。cached/stopped（2026-10-07 R2/R3，design-recover §4.2）是独立
 *  徽章态：cached = ⚡（暖缓存/种子命中，≠done）；stopped = boot sweep
 *  对悬空 running span 的收敛（中性灰点）。 */
const SPAN_STATUS_MAP: Record<string, NodeRunStatus> = {
  running: 'running',
  completed: 'done',
  done: 'done',
  failed: 'failed',
  error: 'failed',
  paused: 'waiting',
  rejected: 'waiting',
  cached: 'cached',
  stopped: 'waiting',
}

export function CanvasKitPage({
  flowId,
  flowName = 'Untitled',
  initialFlow,
  onSave,
  readOnly = false,
  watchRunId = null,
  firstRunHint = false,
    initialDialog = null,
  initialContextMd = null,
  initialNodeId = null,
}: CanvasKitPageProps): React.ReactElement {
  const editorRef = useRef<FlowEditorHandle>(null)
  // ?node= 用过即清（保留 ?run= 等其它参数）：刷新不再重开检查器
  useEffect(() => {
    if (!initialNodeId) return
    try {
      const url = new URL(window.location.href)
      if (!url.searchParams.has('node')) return
      url.searchParams.delete('node')
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
    } catch {
      /* 忽略 */
    }
  }, [initialNodeId])
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const toast = useToast()
  const { t } = useI18n()

  // ── 画布内运行 + 节点实时进度 ──
  // run POST 是同步执行完才返回，但网关接受客户端自带的 x-run-id 请求头，
  // 因此画布自己生成 runId、带着头发起运行，同时轮询 node-spans 把
  // 每个节点的 status 实时刷到节点徽章（running = 旋转，done = 绿勾，
  // failed = 红叉 + 错误提示）。
  const [runState, setRunState] = useState<CanvasRunState>('idle')
  // 断点续跑（2026-09-18）：失败终态拉 checkpoint 判 resumable；awaiting 挂起载荷。
  // ref 镜像（R3）：watchTick 的 stopped(interrupted) 分支要在 checkpoint 刷新
  // 的 then 里同步读「是否有恢复入口」（state 闭包会过期）。
  const resumeInfoRef = useRef<{ runId: string; completedCount: number } | null>(null)
  const [resumeInfo, setResumeInfoState] = useState<{ runId: string; completedCount: number } | null>(
    null,
  )
  const setResumeInfo = useCallback(
    (v: { runId: string; completedCount: number } | null): void => {
      resumeInfoRef.current = v
      setResumeInfoState(v)
    },
    [],
  )
  const [awaitingInfo, setAwaitingInfo] = useState<{
    nodeId: string
    prompt: string
    inputType: string
    options: string[]
  } | null>(null)
  const [runSummary, setRunSummary] = useState<string | null>(null)
  // 信封里的 runs.duration_ms（终态才有）：顶栏摘要与结果面板的耗时同一个数
  const [runDurationMs, setRunDurationMs] = useState<number | null>(null)
  // 画布直跑的旁观目标（handleRun 成功后置位）：runId + 起跑时刻。
  // 轮询循环本身走 usePolling（700ms + 可见性暂停），这里只持有目标。
  const [watch, setWatch] = useState<{ runId: string; startedAt: number } | null>(null)
  // 运行实时终端（live attach，2026-09）：运行中订阅 run-live 帧流，终端
  // 视图直播（执行顺序 + 逐帧到达）；404 / 断流自动回退 node-spans 轮询
  // 渲染（可用性阶梯见 use-run-live.ts）。应答/续跑回到 running 时重连，
  // hello.replay 带上挂起前的全部帧（runEnd 成为阶段边界）。
  const runLive = useRunLive(runState === 'running' ? (watch?.runId ?? null) : null)
  // ── 试运行（R10，design-sharp §4）：入口按钮打开配置面板；启动后接管
  // 既有 watchLoop/结果面板三视图（零新执行编排）。标记条数据源 =
  // node-spans 响应的 runSource（fetchSpans 内置位）。
  const [trialActive, setTrialActive] = useState(false)
  // 通知权限的自动请求留在画布（首次点击 = 用户正要跑流程的语境）。run 的
  // 完成 / 失败 / 等待输入通知 2026-12 起挂在应用壳上经通配订阅收任何 run
  // 的帧（lib/use-run-event-notifications.ts）——此前只订阅正在旁观的那一个
  // run，定时 / Webhook 触发的运行没人打开画布就永不通知。
  useNotificationPermissionRequest()
  const trial = useTrialRun({
    flowId,
    getFlowData: () => editorRef.current?.getDocument() ?? null,
    onStarted: (runId) => {
      manualWatchRef.current = true
      setActiveRunId(runId)
      setWatch({ runId, startedAt: Date.now() })
      setRunState('running')
      setRunSummary(null)
      setResultsOpen(true)
      setDeliverables(null)
      setTrialActive(true)
      editorRef.current?.clearRunState()
    },
  })
  // 画布直跑接管轮询时，旁观模式（?run=）的自有循环退位 —— 与旧
  // watchLoop 开场 clearInterval 的接管语义等价。
  const manualWatchRef = useRef(false)

  // 运行输入 + 运行结果：点「▶ 运行」先弹输入面板（作为 {{$start.input}}
  // 传入 —— 没有输入的运行对 LLM/Agent 节点毫无意义）；spans 驱动顶栏的
  // 「运行结果」面板，逐节点展示状态/耗时/产出。
  const [runPanelOpen, setRunPanelOpen] = useState(false)
  // 另存为模板（2026-08-30 从页面级 CanvasTopBar 并入 —— 消灭双标题）
  const [saveTplOpen, setSaveTplOpen] = useState(false)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const [contextMd, setContextMd] = useState(initialContextMd)
  // 首跑引导条（模板落地）：显示一次即清 URL 参数，刷新不再打扰
  const [firstRunBar, setFirstRunBar] = useState(firstRunHint)
  useEffect(() => {
    if (!firstRunBar) return
    try {
      window.history.replaceState(null, '', window.location.pathname)
    } catch {
      /* 忽略 */
    }
  }, [firstRunBar])
  const [runInput, setRunInput] = useState(() => {
    // 输入记忆（2026-09-08 可操作终端 PRD §4.2，⬆ 等价物）：按 flowId 记
    // 上次提交的输入，打开面板即预填 —— 与 dagents.canvas.runDir 同模式。
    try {
      return window.localStorage.getItem(`dagents.canvas.runInput.${flowId}`) ?? ''
    } catch {
      return ''
    }
  })

  // HumanInput 预供答案（2026-09-18）：画布自有 flow 文档，直接提取待答清单
  const humanSpecs = useMemo(() => extractHumanInputPrompts(initialFlow), [initialFlow])
  // 运行前权限确认（R4，2026-10-07）：与执行层同一投影函数
  // （extractFlowPermissions 单源——UI 说的和守卫放的是同一集合）。面板打开
  // 瞬间读画布当前文档（keyed runPanelOpen）；运行执行的是已保存文档，
  // 未保存改动按 HumanInput 预答同款取舍——所见即当前编辑态。
  const permissionProjection = useMemo(
    () => (runPanelOpen ? extractFlowPermissions(editorRef.current?.getDocument()) : null),
    [runPanelOpen],
  )
  const [humanAnswers, setHumanAnswers] = useState<Record<string, string>>({})
  const persistRunInput = useCallback(
    (input: string): void => {
      try {
        window.localStorage.setItem(`dagents.canvas.runInput.${flowId}`, input)
      } catch {
        /* 忽略 */
      }
    },
    [flowId],
  )
  const [resultsOpen, setResultsOpen] = useState(false)
  /** run 级失败原因（2026-09-22）：零 span 的整体失败（如拓扑成环）没有
   *  节点可看，唯一线索是它 —— 「运行结果」按钮的存在性也依赖这个而非
   *  仅 spans 数（否则失败越早、越没有入口，toast 指路成死链）。 */
  const [runError, setRunError] = useState<string | null>(null)
  // 当前运行（2026-09-08 可操作终端）：stdin 行插话路由的目标 run ——
  // 画布直跑 = handleRun 生成的 runId；旁观 = URL ?run= 的 watchRunId。
  const [activeRunId, setActiveRunId] = useState<string | null>(watchRunId ?? null)
  // 插话能力位（node-spans inputSupported）：该 run 当前有活 CLI 会话汇点。
  // undefined（旧网关）按支持处理，发送失败时由回执兜底。
  const [inputSupported, setInputSupported] = useState(true)
  const [latestSpans, setLatestSpans] = useState<RunNodeSpan[]>([])
  /** 试运行停在 HumanInput（网关把这类试运行收敛为 stopped、挂起节点 span 标 stopped，
   *  2026-12-31 产品经理走查第 3 轮 P2-3）：面板只显示「已停止」，试运行标记条补一句
   *  为什么停、接下来怎么试。 */
  const trialStoppedAtInput = trialStoppedAtInputNode(latestSpans, runState, trialActive)
  // 产出清单（R6 渐进产物，2026-10-07）：node-spans 信封里的服务端投影
  //（journal 主路 + 继承标注）——null = 字段缺席（旧网关/读失败），聚合区
  // 整体不渲染；与 spans 同节拍随 fetchSpans 更新。
  const [deliverables, setDeliverables] = useState<DeliverableItem[] | null>(null)
  /* 结果面板展示态（视图切换 localStorage 记忆 / 行内 ioOpen / 手动折叠
   * 记忆 / 滚动跟随 / 挂起应答输入态）已内聚 CanvasResultsPanel
   * （2026-09-22 解耦）—— 新一轮 run 的折叠记忆清空由组件内
   * runState 边沿 effect 承接。 */
  // 项目目录：Agent/LLM 节点的 CLI 在这个目录里干活。选择记忆在
  // localStorage（dagents.canvas.runDir），跨刷新保留。
  const [directories, setDirectories] = useState<
    Array<{ id: string; path: string; name?: string }>
  >([])
  const [runDirectoryId, setRunDirectoryId] = useState<string>('')
  const reloadDirectories = useCallback((preferId?: string) => {
    void fetch('/api/directories', { cache: 'no-store' })
      .then((r) => r.json())
      .then((body: { data?: { items?: Array<{ id: string; path: string; name?: string }> } }) => {
        const items = body?.data?.items ?? []
        setDirectories(items)
        try {
          if (preferId && items.some((d) => d.id === preferId)) {
            setRunDirectoryId(preferId)
            return
          }
          const saved = window.localStorage.getItem('dagents.canvas.runDir')
          if (saved && items.some((d) => d.id === saved)) setRunDirectoryId(saved)
          else if (items[0]) setRunDirectoryId(items[0]!.id)
        } catch {
          /* 无 localStorage 则默认选第一个 */
        }
      })
      .catch(() => {})
  }, [])
  useEffect(() => {
    reloadDirectories()
  }, [reloadDirectories])

  // 添加项目目录（2026-08-30 用户需求：运行输入面板选不到想要的文件夹时
  // 直接加，不跳设置页）—— OS 目录选择器 + 注册 + 选中新目录
  const [addingDir, setAddingDir] = useState(false)
  const handleAddDirectory = useCallback(async (): Promise<void> => {
    if (addingDir) return
    setAddingDir(true)
    try {
      const path = await pickDirectory()
      if (!path) return // 用户取消 OS 对话框
      const created = await createDirectory({ path })
      reloadDirectories(created.id)
      try {
        window.localStorage.setItem('dagents.canvas.runDir', created.id)
      } catch {
        /* 忽略 */
      }
      toast.success(t('目录已添加：{name}', { name: created.name || created.path }))
    } catch {
      toast.error(t('添加项目目录失败'))
    } finally {
      setAddingDir(false)
    }
  }, [addingDir, reloadDirectories, toast, t])

  // 运行输入面板：Esc / 点外关闭（2026-08-30 —— 此前只有角落「取消」
  // 文字钮，用户找不到出口）。排除 ▶运行 按钮自身（外关 + 自身 toggle
  // 叠加会变成「关了又开」）。
  const runPanelRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!runPanelOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setRunPanelOpen(false)
    }
    const onDown = (e: MouseEvent): void => {
      const t = e.target as HTMLElement
      if (runPanelRef.current?.contains(t)) return
      if (t?.closest?.('.canvas-run-btn')) return
      setRunPanelOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  }, [runPanelOpen])

  /** 团队模板的运行输入引导（start 节点 data.inputHint/inputExample）——
   *  有则替换引擎术语 placeholder，第一次跑模板的用户才知道该输入什么。 */
  const startInputHint = useMemo(() => {
    const start = initialFlow.nodes.find((n) => (n.data?.name ?? n.name) === 'startAgentflow')
    return {
      hint: start?.data?.inputHint as string | undefined,
      example: start?.data?.inputExample as string | undefined,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFlow])

  /** 模板参数预扫描（PX-CV04）：另存为模板对话框的 {{变量}} chip 网格数据源。 */
  const templateParamNames = useMemo(
    () => scanTemplateParamNames(initialFlow.nodes),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [initialFlow],
  )

  /** 节点拓扑序（FR-15：结果面板行序按 initialFlow 节点顺序，未知节点垫底）。
   *  终端视图与摘要视图两个分支共用 —— 此前两处相邻 IIFE 各建一份 Map。 */
  const topoOrder = useMemo(
    () => new Map(initialFlow.nodes.map((n, i) => [n.id as string, i])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [initialFlow],
  )

  /** 全图节点清单（R6 渐进产物）：聚合区「未完成节点显式标注（≠失败）」的
   *  数据源 —— label 取 data.label ?? id，与 gateway nodeLabelById 同语义
   *  （workflow-engine-service.ts，span 元数据单源口径）。 */
  const flowNodes = useMemo(
    () =>
      initialFlow.nodes.map((n) => ({
        id: String(n.id),
        label: (n.data as { label?: string } | undefined)?.label ?? String(n.id),
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [initialFlow],
  )

  const applySpans = useCallback((spans: ReadonlyArray<RunNodeSpan>): void => {
    const nodeStates: Record<string, { status: NodeRunStatus; error?: string }> = {}
    for (const s of spans) {
      const status = s.status ? SPAN_STATUS_MAP[s.status] : undefined
      if (s.nodeId && status) nodeStates[s.nodeId] = { status, error: s.error ?? undefined }
    }
    editorRef.current?.applyRunStates(nodeStates)
  }, [])

  /** 轮询一次 spans + run 终态。返回 runStatus（无 runs 行时为 null）及
   *  span 概况 —— 旁观模式的启发式收尾需要区分「执行中」和「查不到」；
   *  spans 一并返回（失败即时检测要基于**本轮刚 fetch 到的新数据**判定，
   *  不回头读 state）。 */
  // run 级中止来源（R3，§3.5(c)）：stopped 终态的「已中断（可恢复）」vs
  // 「已停止」判定数据面（node-spans 响应透出）。
  const [runStopReason, setRunStopReason] = useState<string | null>(null)
  // 谱系继承累计 token（R2.3 双口径）：结果面板「谱系继承 · 本次新增」的
  // 继承侧（null = 根运行，面板不渲染双口径行）。
  const [lineageTokens, setLineageTokens] = useState<number | null>(null)

  // 暖缓存重跑模式（2026-10-07 R2，design-recover §4.2）：终态「重跑」分叉
  // ——「暖缓存重跑（默认）」带 warmFromRunId=当前 run（沿谱系链 (nodeId,
  // inputHash) 种子匹配，未受影响子图零调用命中）；「全新重跑」不传（零缓存
  // 零谱系）。null = 普通 ▶运行（不携带）。handleRun 提交后即清。
  const [warmFromRunId, setWarmFromRunId] = useState<string | null>(null)

  const fetchSpans = useCallback(
    async (
      runId: string,
    ): Promise<{
      runStatus: string | null
      runStopReason: string | null
      hasRunning: boolean
      hasSpans: boolean
      spans: RunNodeSpan[]
      runDurationMs: number | null
    }> => {
      const r = await fetchRunNodeSpans(runId)
      // !ok（含 404 = 尚未落库）→ 下轮再试；轮询失败静默，最终状态以
      // run POST 的返回为准
      if (!r.ok) {
        return {
          runStatus: null,
          runStopReason: null,
          hasRunning: false,
          hasSpans: false,
          spans: [],
          runDurationMs: null,
        }
      }
      setRunDurationMs(r.runDurationMs ?? null)
      applySpans(r.spans)
      setLatestSpans(r.spans)
      setDeliverables(r.deliverables)
      setRunError(r.runError ?? null)
      if (r.inputSupported != null) setInputSupported(r.inputSupported)
      // R10 试运行标记条数据源（design-sharp §4.4）：runSource='trial' 常驻。
      setTrialActive(r.runSource === 'trial')
      setRunStopReason(r.runStopReason ?? null)
      setLineageTokens(r.lineageTokens ?? null)
      return {
        runStatus: r.runStatus,
        runStopReason: r.runStopReason ?? null,
        hasRunning: r.spans.some((sp) => (sp.status ?? '') === 'running'),
        hasSpans: r.spans.length > 0,
        spans: r.spans,
        runDurationMs: r.runDurationMs ?? null,
      }
    },
    [applySpans],
  )

  /** 终态收敛（旁观/启发式收尾共用）。2026-10-07 R3（design-recover §4.1
   *  第 3 点，AC-R3-7）：cancelled 不再折进 failed 红态；stopped 中性态、
   *  partial_success/budget_exceeded 各自如实标签（债务清除）。 */
  const summarizeWatch = useCallback(
    (status: string | null): void => {
      if (status === 'completed') {
        setRunState('done')
        setRunSummary(t('运行完成'))
      } else if (status === 'cancelled') {
        setRunState('stopped')
        setRunSummary(t('已取消'))
      } else if (status === 'stopped') {
        setRunState('stopped')
        setRunSummary(t(stoppedStatusLabel(runStopReason, false)))
      } else if (status === 'partial_success') {
        setRunState('done')
        setRunSummary(t('部分成功'))
      } else if (status === 'budget_exceeded') {
        setRunState('failed')
        setRunSummary(t('预算停机'))
      } else {
        setRunState('failed')
        setRunSummary(t('运行失败'))
      }
    },
    [t, runStopReason],
  )

  /** 断点续跑状态刷新（2026-09-18）：failed→resumable 入口判定；
   *  awaiting→挂起载荷（prompt/options）。失败终态或 awaiting 时调用。 */
  const refreshCheckpointState = useCallback(async (runId: string): Promise<void> => {
    try {
      const res = await fetch(`/api/workflows/runs/${encodeURIComponent(runId)}/checkpoint`)
      const json = (await res.json()) as {
        success?: boolean
        data?: {
          status?: string
          completedNodeCount?: number
          awaiting?: {
            nodeId: string
            prompt: string
            inputType: string
            options?: unknown[]
          } | null
        }
      }
      if (!json.success || !json.data) return
      if (json.data.status === 'resumable') {
        setResumeInfo({ runId, completedCount: json.data.completedNodeCount ?? 0 })
      } else if (json.data.status === 'awaiting_input' && json.data.awaiting) {
        setAwaitingInfo({
          nodeId: json.data.awaiting.nodeId,
          prompt: json.data.awaiting.prompt,
          inputType: json.data.awaiting.inputType,
          options: (json.data.awaiting.options ?? []).filter(
            (o): o is string => typeof o === 'string',
          ),
        })
      } else {
        setResumeInfo(null)
        setAwaitingInfo(null)
      }
    } catch {
      // checkpoint 不可达不影响主流程
    }
  }, [setResumeInfo])

  /** 统一的运行旁观循环（usePolling 驱动：700ms + 可见性暂停）：轮询
   *  spans/runStatus 直到终态；任一 span 失败立即置失败（不等 POST/runs
   *  行）—— 引擎失败后可能还有长收尾。失败判定基于**本轮刚 fetch 的
   *  spans**（2026-09-17 修复：此前写在 setLatestSpans updater 里 ——
   *  updater 必须纯，StrictMode 双调用会双发 toast，且读到的是上一轮
   *  state）。返回 false 即停（usePolling 终态即停）。 */
  const watchTick = useCallback(async (): Promise<boolean> => {
    if (!watch) return false
    const { runStatus, runStopReason: stopReason, spans } = await fetchSpans(watch.runId)
    // 持久挂起（P2）：非终态 —— 面板亮出应答入口，继续轮询等续跑。
    // 必须返回 true：usePolling 只认 restartKey（runId），而应答是同
    // runId 原地续跑，若在此停轮，应答后的完成态永远无人捕获（2026-09-18）。
    if (runStatus === 'awaiting_input') {
      setRunState('awaiting')
      void refreshCheckpointState(watch.runId)
      return true
    }
    // 终态判定（2026-10-07 R3 §4.1 第 2 点）：词表全集单源（run-status.ts，
    // 双读 stopped+cancelled）+ stopped 分支——interrupted 拉 checkpoint 判
    // 「已中断（可恢复）」（有 resumable 亮「从此处继续」，AC-R1-6）；
    // user → 「已停止」中性态（非失败红）。
    if (isTerminalRunStatus(runStatus)) {
      // 收尾定格：终态徽章齐全。耗时取这一轮信封（见下）——与结果面板、运行页
      // 同一个数（2026-12-28：此前顶栏用浏览器墙钟，含轮询延迟，和面板对不上）。
      const settled = await fetchSpans(watch.runId)
      const ms = runDurationMsOf(settled.spans, settled.runDurationMs)
      const duration = ms != null ? formatDuration(ms) : null
      const withDuration = (text: string): string => (duration ? `${text} · ${duration}` : text)
      if (runStatus === 'completed') {
        setRunState('done')
        setRunSummary(withDuration(t('运行完成')))
        toast.show(withDuration(t('运行完成')), 'success', 4000)
      } else if (runStatus === 'cancelled') {
        setRunState('stopped')
        setRunSummary(withDuration(t('已取消')))
      } else if (runStatus === 'stopped') {
        setRunState('stopped')
        if (stopReason === 'interrupted') {
          // 中断：checkpoint 存在且 resumable → 恢复入口（refreshCheckpointState
          // 置 resumeInfo）；无 checkpoint 只显示「已中断」不渲染入口（AC-R1-6）。
          void refreshCheckpointState(watch.runId).then(() => {
            setRunSummary(
              withDuration(t(resumeInfoRef.current ? '已中断（可恢复）' : '已中断')),
            )
          })
          return false
        }
        setRunSummary(withDuration(t('已停止')))
      } else if (runStatus === 'partial_success') {
        setRunState('done')
        setRunSummary(withDuration(t('部分成功')))
      } else if (runStatus === 'budget_exceeded') {
        setRunState('failed')
        setRunSummary(withDuration(t('预算停机')))
      } else {
        setRunState('failed')
        setRunSummary(withDuration(t('运行失败')))
        toast.error(t('运行失败 — 详见「运行结果」面板中红色节点'), 6000)
      }
      return false
    }
    // 失败即时检测：span 已 failed 但 runs 行还没落 —— 立即置失败，
    // 不再让按钮转圈（此前用户会看到「失败」却还在「运行中」）。
    const failed = spans.find((sp) => sp.status === 'failed')
    if (failed) {
      setRunState('failed')
      setRunSummary(
        t('运行失败 · {node}', { node: failed.nodeLabel || failed.nodeId || '?' }) +
          (failed.error ? `：${String(failed.error).slice(0, 60)}` : ''),
      )
      toast.error(
        t('节点 {node} 失败 — 展开运行结果查看详情', {
          node: failed.nodeLabel || failed.nodeId || '?',
        }),
        8000,
      )
      return false
    }
    return true
  }, [watch, fetchSpans, toast, t, refreshCheckpointState])
  // watch 置位即轮询（restartKey=runId：连跑第二次也立即重入）
  usePolling(watch ? watchTick : null, {
    intervalMs: 700,
    visibilityPause: true,
    restartKey: watch?.runId,
  })

  const handleRun = useCallback(
    async (input: string, humanInputs?: Record<string, string>): Promise<void> => {
      if (runState === 'running') return
      // 断点续跑模式（2026-09-18）：resumeInfo 在场 → 提交到 resume 端点
      const isResume = resumeInfo != null
      setRunPanelOpen(false)
      setResultsOpen(true)
      setLatestSpans([])
      setDeliverables(null)
      setRunError(null)
      editorRef.current?.clearRunState()
      setRunState('running')
      setRunSummary(null)
      // 输入记忆（⌃ 语义）：提交即记，⌘⏎ 重跑时预填
      persistRunInput(input)

      const clientRunId = crypto.randomUUID()
      const startedAt = Date.now()
      try {
        // 异步模式：立即返回 runId，进度全靠轮询 —— 同步等待会让长流程
        //（如 5-9 分钟的多 Agent 链）撞上代理层 300s 超时，客户端误报失败。
        //（resumeRunId/skipCount 提前捕获：submit 闭包里 TS 无法维持别名收窄）
        const resumeRunId = resumeInfo?.runId ?? ''
        const resumeSkipCount = resumeInfo?.completedCount ?? 0
        // 暖缓存目标（R2 §3.7(a)）：openRunPanel 时捕获——提交 body 带
        // warmFromRunId，gateway 沿谱系链种子匹配（全新重跑 = null 不带）。
        const warmFrom = warmFromRunId
        setWarmFromRunId(null)
        const submit = (asResume: boolean): Promise<Response> =>
          fetch(
            asResume
              ? `/api/workflows/runs/${encodeURIComponent(resumeRunId)}/resume`
              : `/api/workflows/${encodeURIComponent(flowId)}/run?async=1`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                ...(!asResume ? { 'x-run-id': clientRunId } : {}),
              },
              body: JSON.stringify({
                ...(input.trim() ? { input: input.trim() } : {}),
                ...(runDirectoryId ? { directoryId: runDirectoryId } : {}),
                // HumanInput 预供答案（2026-09-18）：与列表运行面板同契约
                ...(humanInputs ? { humanInputs } : {}),
                ...(warmFrom ? { warmFromRunId: warmFrom } : {}),
              }),
            },
          )
        let asResume = isResume
        let res = await submit(asResume)
        let json = (await res.json().catch(() => null)) as {
          success?: boolean
          error?: string
          data?: { runId?: string }
          /** 运行门的机器可读码（budget_exceeded …）与随行读数（402 的 budget 窗口）。 */
          code?: string
          budget?: unknown
          /** 运行门拓扑预检拒绝（422）带的诊断清单（code / message / node / edge）。 */
          errors?: TopologyIssue[]
        } | null
        // 断点已过期（流程拓扑变了，resume 被网关 422 拒）：旧 checkpoint 的
        // 种子输出指向已不存在的图，续跑唯一正确语义是作废 —— 自动回退
        // 全新跑一次，不把用户摁死在报错里（2026-09-23：flow 被覆盖/重排
        // 后点旧「继续/重试」即触发）。
        if (asResume && res.status === 422 && /topology changed/.test(json?.error ?? '')) {
          setResumeInfo(null)
          asResume = false
          toast.info(t('流程已修改，旧断点失效 —— 已改为全新运行'), 5000)
          res = await submit(false)
          json = (await res.json().catch(() => null)) as typeof json
        }
        if (!res.ok || !json?.success) {
          setRunState('failed')
          // 运行门的拓扑 422：网关的中文总括 + 逐条人话（节点 id 换成画布上的名字，
          // 不再把校验器的英文机器串直接甩给用户——挑刺客户第 2 轮）。
          const docNow = editorRef.current?.getDocument()
          const gateDetail =
            res.status === 422 && json?.errors && json.errors.length > 0
              ? formatTopologyIssues(
                  json.errors,
                  3,
                  docNow
                    ? { nodeLabel: nodeLabelResolver(docNow.nodes), t }
                    : { nodeLabel: (id) => id, t },
                )
              : ''
          // 已知 code（预算 402 等）按 code + 读数出本地化人话，网关的中文原文进悬停
          const explained = explainGatewayRejection(
            { status: res.status, code: json?.code, error: json?.error, data: json?.budget },
            t,
          )
          const reason = gateDetail
            ? `${json?.error ?? `HTTP ${res.status}`}：${gateDetail}`
            : explained.text
          setRunSummary(t('启动失败 · {reason}', { reason: reason.slice(0, 80) }))
          toast.error(t('启动失败：{reason}', { reason: reason.slice(0, 240) }), 8000)
          return
        }
        // resume 端点分配新 runId；直跑沿用客户端预生成 id
        const effectiveRunId = json.data?.runId ?? clientRunId
        setActiveRunId(effectiveRunId)
        if (asResume) {
          setResumeInfo(null)
          toast.info(
            t('已从断点继续 —— 跳过 {n} 个已完成节点', { n: String(resumeSkipCount) }),
            5000,
          )
        }
        // 画布直跑接管旁观：manualWatchRef 让 ?run= 的自有循环退位
        manualWatchRef.current = true
        setWatch({ runId: effectiveRunId, startedAt })
      } catch (err) {
        setRunState('failed')
        const reason = err instanceof Error ? err.message : String(err)
        setRunSummary(t('启动失败 · {reason}', { reason: reason.slice(0, 80) }))
        toast.error(t('启动失败：{reason}', { reason: reason.slice(0, 120) }), 8000)
      }
    },
    [runState, flowId, toast, t, runDirectoryId, persistRunInput, resumeInfo, warmFromRunId, setResumeInfo],
  )

  /** 运行中插话（2026-09-08 可操作终端）：POST message 路由，同步回执
   *  三态。409（整个 run 已无活执行）→ not_running —— 终端 stdin 行
   *  同帧就会翻到结束态，这里只负责如实回执。 */
  const sendMessage = useCallback(
    async (nodeId: string, text: string): Promise<TerminalSendResult> => {
      if (!activeRunId) return 'not_running'
      // 插话寻址（R8.5，§3.6(e)）：stdin 行多实例目标 `nodeId#ordinal` →
      // body 带 ordinal（缺省 = 唯一实例直达；多实例无 ordinal 服务端 409）。
      const ordinalMatch = /^(.*)#(\d+)$/.exec(nodeId)
      const effectiveNodeId = ordinalMatch ? ordinalMatch[1]! : nodeId
      const ordinal = ordinalMatch ? Number(ordinalMatch[2]) : undefined
      try {
        const res = await fetch(`/api/workflows/runs/${encodeURIComponent(activeRunId)}/message`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            nodeId: effectiveNodeId,
            text,
            ...(ordinal != null ? { ordinal } : {}),
          }),
        })
        const json = (await res.json().catch(() => null)) as {
          success?: boolean
          data?: { status?: string }
        } | null
        if (res.ok && json?.success) {
          const status = json.data?.status
          return status === 'sent' || status === 'unsupported' || status === 'not_running'
            ? status
            : 'error'
        }
        if (res.status === 409) return 'not_running'
        return 'error'
      } catch {
        return 'error'
      }
    },
    [activeRunId],
  )


  /** 失败/stopped 终态 → 拉一次 checkpoint（resumable 才亮「从此处继续」）。
   *  2026-10-07 R3/AC-R1-6：入口条件从 failed 扩到 stopped——stopped
   *  (interrupted) 有 checkpoint resumable → 「已中断（可恢复）」+ 入口；
   *  无 checkpoint（如画布试运行）→ 只显示「已中断」，resumeInfo 恒 null
   *  不渲染入口（refreshCheckpointState 404 分支保持 null）。 */
  useEffect(() => {
    if ((runState === 'failed' || runState === 'stopped') && activeRunId) {
      void refreshCheckpointState(activeRunId)
    }
    if (runState !== 'awaiting') setAwaitingInfo(null)
    if (runState !== 'failed' && runState !== 'stopped') setResumeInfo(null)
  }, [runState, activeRunId, refreshCheckpointState, setResumeInfo])

  /** 打开运行输入面板的唯一入口（2026-09-22）：同时收起运行结果面板 ——
   *  两个弹窗共用同一锚点（absolute right:0），同时打开会完全叠住；
   *  「重跑/续跑/▶运行/立即运行」都走这里，互斥收敛为一点。
   *  warmFrom（R2）：非空 = 本次提交是暖缓存重跑（body 带 warmFromRunId）。 */
  const openRunPanel = useCallback((warmFrom?: string | null): void => {
    setWarmFromRunId(warmFrom ?? null)
    setRunPanelOpen(true)
    setResultsOpen(false)
  }, [])

  /** 从此处继续（§6.6）：走 resume 端点 —— 新 runId，种子跳过已完成节点。 */
  const handleResume = useCallback((): void => {
    if (!resumeInfo || runState === 'running' || runState === 'awaiting') return
    openRunPanel()
  }, [resumeInfo, runState, openRunPanel])

  /** 停止（PM 走查 2026-09-20）：运行结果面板是运行监控中心，此前却没有
   *  停止入口 —— 想中途放弃只能干等或去别处。POST cancel → 引擎 abort，
   *  轮询自然收敛为已取消。 */
  const cancelRun = useCallback(async (): Promise<void> => {
    if (!activeRunId) return
    try {
      const res = await fetch(`/api/workflows/runs/${encodeURIComponent(activeRunId)}/cancel`, {
        method: 'POST',
      })
      const json = (await res.json().catch(() => null)) as {
        success?: boolean
        error?: string
      } | null
      if (!res.ok || !json?.success) {
        toast.error(json?.error ?? t('停止失败'), 6000)
        return
      }
      toast.info(t('已请求停止，等待运行收敛…'), 4000)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err), 6000)
    }
  }, [activeRunId, toast, t])

  /** 应答提交（P2）：同 runId 原地续跑，回到 running 继续旁观。
   *  输入态与回执清空在 CanvasResultsPanel 侧 —— 这里只执行请求，
   *  返回是否成功（true 时组件清空输入框，不做假乐观）。 */
  const submitAnswer = useCallback(
    async (answer: string): Promise<boolean> => {
      if (!activeRunId || !answer) return false
      try {
        const res = await fetch(`/api/workflows/runs/${encodeURIComponent(activeRunId)}/answer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ answer }),
        })
        const json = (await res.json()) as { success?: boolean; error?: string }
        if (!res.ok || !json.success) {
          toast.error(json.error ?? t('提交答案失败'), 6000)
          return false
        }
        setAwaitingInfo(null)
        setRunState('running')
        manualWatchRef.current = true
        setWatch({ runId: activeRunId, startedAt: Date.now() })
        return true
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err), 6000)
        return false
      }
    },
    [activeRunId, toast, t],
  )

  // ── 旁观模式（canvas?run=<runId>）：自动轮询并点亮节点/连线 ──
  // 典型来源：列表「运行」/ 历史行「重跑」触发的运行（「画布旁观」链接）。
  // 2026-09-20 收敛到 usePolling（消除最后一只手写轮询循环，2026-09-17
  // 的 TODO 兑现）：获得可见性暂停 + 终态即停的统一语义。终止条件不变
  // —— runs 行终态；无 runs 行时退化为启发式（连续 8 轮无 running span
  // 且已有 span）；awaiting_input 挂起继续轮询（应答后 watchTick 接管）。
  const stablePollsRef = useRef(0)
  useEffect(() => {
    if (!watchRunId) return
    stablePollsRef.current = 0
    setActiveRunId(watchRunId)
    setRunState('running')
    setRunSummary(null)
    // 旁观即看流：结果面板默认打开 —— 否则徽章在亮、面板却关着，
    // 流式 live tail 默认不可见（2026-08-30 修复）。
    setResultsOpen(true)
    setDeliverables(null)
    editorRef.current?.clearRunState()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchRunId])

  const spectateTick = useCallback(async (): Promise<boolean> => {
    // 画布直跑已接管（watchTick 700ms 循环）—— 旁观循环退位
    if (!watchRunId || manualWatchRef.current) return false
    const { runStatus, hasRunning, hasSpans } = await fetchSpans(watchRunId)
    // 持久挂起（2026-09-19 行为测试逮出）：awaiting_input 亮应答面板、
    // 继续轮询 —— 应答后 submitAnswer 把接力棒交给 watchTick 收尾。
    if (runStatus === 'awaiting_input') {
      setRunState('awaiting')
      void refreshCheckpointState(watchRunId)
      return true
    }
    // 终态判定（2026-10-07 R3 §4.1）：词表全集（双读 stopped+cancelled）；
    // stopped(interrupted) 的恢复入口判定走 summarizeWatch + checkpoint 刷新。
    if (isTerminalRunStatus(runStatus)) {
      if (runStatus === 'stopped') void refreshCheckpointState(watchRunId)
      summarizeWatch(runStatus)
      return false
    }
    // 启发式（无 runs 行的旧运行 / 查询失败）：已有 span、无 running、
    // 且连续多轮无进展才收尾 —— 有节点在跑（hasRunning）绝不误判。
    if (!runStatus && hasSpans && !hasRunning) {
      stablePollsRef.current += 1
      if (stablePollsRef.current >= 8) {
        summarizeWatch(null)
        return false
      }
    } else {
      stablePollsRef.current = 0
    }
    return true
  }, [watchRunId, fetchSpans, summarizeWatch, refreshCheckpointState])

  usePolling(watchRunId && !manualWatchRef.current ? spectateTick : null, {
    intervalMs: 900,
    visibilityPause: true,
    restartKey: watchRunId,
  })

  // 布局自动保存（2026-09-06 画布优化）：拖拽停/视口停后 FlowEditor debounce
  // 调用 —— 静默 merge 到 flow_data（只动坐标与视口）。失败不打扰：布局
  // 无语义价值，下次拖动自然重试；配置编辑仍走显式「保存」管线。
  const persistLayout = useCallback(
    (layout: {
      positions: Record<string, { x: number; y: number }>
      viewport: { x: number; y: number; zoom: number }
    }): void => {
      void fetch(`/api/workflows/${encodeURIComponent(flowId)}/layout`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(layout),
      }).catch(() => {})
    },
    [flowId],
  )

  const handleSave = useCallback(async (): Promise<void> => {
    const flowData = editorRef.current?.getDocument()
    if (!flowData) return
    // 保存前拓扑干跑（docs/product-plan.md 方案 A4）：errors=不可执行 /
    // warnings=可疑，全部不阻断保存 —— 尊重草稿自由，把「执行时才爆炸」
    // 提前到「保存时就看见」。校验器是 @dagents/workflow 的 AD-2 单源实现。
    const topology = validateFlowTopology(flowData)
    const explain: ExplainContext = { nodeLabel: nodeLabelResolver(flowData.nodes), t }
    // 保存成功后才提示 —— PUT 失败时说「已保存」会误导。
    // 全干净不提示：保存按钮已有「已保存 ✓」状态反馈，不重复。
    // 2026-10-07 R9c 诊断分级（design-sharp §2.3 消费方）：repairable 档
    //（可修复，如 platformAgent 缺 agentId / 模板占位符未知名）与 error
    // 档分开呈现——error 走「无法运行」红话术（现状）；repairable 单独
    // 「不吓人」提示（带修复指引），节点走黄警标记（waiting 态 + repair
    // 悬停文案），保存不阻断（现状原则，零逻辑改动）。
    const notifyTopologyAfterSave = () => {
      const fatal = topology.errors.filter((e) => (e.severity ?? 'error') === 'error')
      const repairable = topology.errors.filter((e) => e.severity === 'repairable')
      if (fatal.length > 0) {
        toast.error(
          `${t('已保存，但该流程当前无法运行')}：${formatTopologyIssues(fatal, 3, explain)}`,
          8000,
        )
        // 问题节点画布高亮（2026-10-04）：校验错误带 node/edge 定位——
        // 复用运行态 failed 样式（红边 + 悬停错误文案），「保存时看见」
        // 从 toast 文本升级为画布上的具名定位。下次运行会覆盖这些标记。
        const problemNodes: Record<string, { status: 'failed'; error?: string }> = {}
        for (const err of fatal) {
          if (err.node) {
            problemNodes[err.node] = { status: 'failed', error: explainTopologyIssue(err, explain) }
          }
        }
        if (Object.keys(problemNodes).length > 0) {
          editorRef.current?.applyRunStates(problemNodes)
        }
      } else if (repairable.length > 0) {
        // repairable-only：不吓人话术 + 修复指引（AC-R9-4：保存不阻断）
        toast.warning(
          `${t('已保存，有 {n} 处可修复', { n: repairable.length })}：${repairable
            .slice(0, 2)
            .map((e) => t('可修复：{repair}', { repair: explainTopologyIssue(e, explain) }))
            .join('；')}${repairable.length > 2 ? ` …${t('等 {n} 条', { n: repairable.length })}` : ''}`,
          8000,
        )
      }
      // repairable 节点黄警标记（与 error 红标并存的混合场景：waiting 态，
      // 悬停显示修复指引——「该跑失败」与「改一下就能跑」视觉可区分）。
      if (repairable.length > 0) {
        const repairNodes: Record<string, { status: 'waiting'; error?: string }> = {}
        for (const e of repairable) {
          if (e.node && !fatal.some((f) => f.node === e.node)) {
            repairNodes[e.node] = { status: 'waiting', error: explainTopologyIssue(e, explain) }
          }
        }
        if (Object.keys(repairNodes).length > 0) {
          editorRef.current?.applyRunStates(repairNodes)
        }
      }
      if (topology.ok && topology.warnings.length > 0 && repairable.length === 0) {
        toast.warning(
          `${t('已保存，流程有可疑之处')}：${formatTopologyIssues(topology.warnings, 2, explain)}`,
          6000,
        )
      }
    }

    const persist = async (): Promise<void> => {
      // 优先使用外部 onSave，否则走默认持久化逻辑（PUT /api/workflows/:id）
      if (onSave) {
        await onSave(flowData)
        return
      }
      const res = await fetch(`/api/workflows/${flowId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flowData }),
      })
      if (!res.ok) throw new Error(`保存失败: ${res.status}`)
    }

    setSaveState('saving')
    try {
      await persist()
      setSaveState('saved')
      editorRef.current?.markSaved()
      notifyTopologyAfterSave()
      setTimeout(() => setSaveState('idle'), 2000)
    } catch (err) {
      console.error('保存工作流失败:', err)
      setSaveState('error')
      setTimeout(() => setSaveState('idle'), 3000)
    }
  }, [onSave, flowId, toast, t])

  // 自定义 header：flowName + 运行（带节点实时进度徽章）+ 保存
  // ── 未保存守卫（交互安全）：dirty 状态下离开页面 = 静默丢稿 ──
  // 两条路径都拦：①浏览器级（关标签/刷新/外链）beforeunload；
  // ②应用内软导航（Next Link 渲染的 <a>）—— App Router 无官方拦截 API，
  // 用捕获阶段点击拦截：dirty 且目标是站内其他路径 → confirm。
  const dirtyRef = useRef(false)
  const markDirty = useCallback((v: boolean): void => {
    dirtyRef.current = v
  }, [])

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent): void => {
      if (!dirtyRef.current) return
      e.preventDefault()
      e.returnValue = ''
    }
    const onClickCapture = (e: MouseEvent): void => {
      if (!dirtyRef.current) return
      if (e.defaultPrevented) return
      const anchor = (e.target as HTMLElement | null)?.closest?.('a')
      if (!anchor) return
      const href = anchor.getAttribute('href')
      if (!href || href.startsWith('http') || href.startsWith('mailto:') || href.startsWith('#'))
        return
      // 只拦离开当前画布的站内跳转
      try {
        const target = new URL(href, window.location.origin)
        if (target.pathname === window.location.pathname) return
      } catch {
        return
      }
      if (!window.confirm(unsavedMessage())) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('click', onClickCapture, true)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('click', onClickCapture, true)
    }
  }, [])

  const renderHeader = useCallback(
    (props: HeaderSlotProps) => {
      // header 每次重渲都带最新 isDirty —— 同步进守卫 ref（含保存成功后的 false）
      dirtyRef.current = props.isDirty
      const saveLabel =
        saveState === 'saving'
          ? t('保存中…')
          : saveState === 'saved'
            ? t('已保存 ✓')
            : saveState === 'error'
              ? t('保存失败')
              : t('保存')
      const saveClass = `canvas-save-btn canvas-save-btn--${saveState}`
      const runLabel =
        runState === 'running'
          ? t('运行中…')
          : runState === 'awaiting'
            ? t('⏸ 待输入')
            : runState === 'done'
              ? t('▶ 再次运行')
              : runState === 'failed'
                ? t('▶ 重试运行')
                : runState === 'stopped'
                  ? t('▶ 重新运行')
                  : t('▶ 运行')
      return (
        <div className="canvas-header">
          <span className="canvas-header-title" title={flowName}>
            {flowName}
            {props.isDirty && ' *'}
          </span>
          <div className="canvas-header-actions">
            {runSummary ? (
              <span className={`canvas-run-summary canvas-run-summary--${runState}`} role="status">
                {runSummary}
              </span>
            ) : null}
            {latestSpans.length > 0 || runError != null || resumeInfo != null ? (
              <button
                className="canvas-results-btn"
                onClick={() => {
                  // 打开结果面板时收起运行输入面板 —— 两弹窗同锚点互斥
                  //（openRunPanel 的反向，2026-09-22）
                  if (runPanelOpen) setRunPanelOpen(false)
                  setResultsOpen((v) => !v)
                }}
                title={t('查看每个节点的执行状态与产出')}
              >
                {latestSpans.length > 0
                  ? t('运行结果（{n}）', { n: latestSpans.length })
                  : t('运行结果')}
              </button>
            ) : null}
            {/* 运行现场页（2026-12-29 产品走查第 1 轮 P1-1）：画布 ↔ 现场页此前是单向桥——
                画布里没有任何指向 /runs/:runId 的链接，读终稿 / 产出清单得绕运行页找行 */}
            {activeRunId && (latestSpans.length > 0 || runError != null) ? (
              <Link
                href={runPageHref(activeRunId)}
                className="canvas-save-tpl-btn canvas-run-page-link"
                data-testid="canvas-run-page-link"
                title={t('打开这次运行的现场页：终稿、产出清单、改动文件都在那里')}
              >
                {t('运行现场页')}
                <Icon name="arrow" className="ic-12" />
              </Link>
            ) : null}
            <button
              className="canvas-save-tpl-btn"
              onClick={() => setSaveTplOpen(true)}
              title={t('把这个流程的当前配置存为可复用模板')}
            >
              {t('另存为模板')}
            </button>
            <button
              className="canvas-save-tpl-btn"
              onClick={() => {
                if (runPanelOpen) setRunPanelOpen(false)
                setVersionsOpen((v) => !v)
              }}
              title={t('查看与回滚历史版本（保存结构变更时自动存档）')}
            >
              {t('版本')}
            </button>
            <button
              className="canvas-save-tpl-btn"
              onClick={() => {
                if (runPanelOpen) setRunPanelOpen(false)
                setContextOpen((v) => !v)
              }}
              title={t('编辑流程上下文（运行时注入 LLM / Agent 节点）')}
            >
              {t('上下文')}
            </button>
            <button
              className="canvas-save-tpl-btn"
              onClick={() => {
                if (runPanelOpen) setRunPanelOpen(false)
                trial.openPanel(editorRef.current?.getSelectedNodeId() ?? null)
              }}
              disabled={runState === 'running' || runState === 'awaiting'}
              title={t('用 mock 执行通道试运行（不烧真实调用、不写正式历史）——选中节点即单点试跑')}
            >
              ⚡ {trial.selectedNodeId ? t('试运行此节点') : t('试运行')}
            </button>
            {/* 后台触发入口（2026-11 后台工作流）：定时 / Webhook —— 无需开着
                页面的两种起跑方式；按钮上的小点 = 该流程有启用中的配置 */}
            <CanvasTriggerButtons
              flowId={flowId}
              flowName={flowName}
              initialDialog={initialDialog}
            />
            <button
              className="canvas-run-btn"
              onClick={() => {
                if (runPanelOpen) setRunPanelOpen(false)
                else openRunPanel()
              }}
              disabled={runState === 'running' || runState === 'awaiting'}
              title={t('在画布上运行此工作流，节点将实时显示执行进度')}
            >
              {runState === 'running' ? (
                <span className="canvas-run-spin" aria-hidden="true" />
              ) : null}
              {runLabel}
            </button>
            {/* 撤销 / 重做（2026-12-28）：编辑历史在 FlowEditor 里，快捷键 ⌘/Ctrl+Z、⇧Z */}
            <button
              type="button"
              className="canvas-save-tpl-btn canvas-history-btn"
              onClick={() => props.undo()}
              disabled={readOnly || !props.canUndo}
              title={t('撤销上一步（⌘/Ctrl + Z）')}
              aria-label={t('撤销')}
            >
              ↶ {t('撤销')}
            </button>
            <button
              type="button"
              className="canvas-save-tpl-btn canvas-history-btn"
              onClick={() => props.redo()}
              disabled={readOnly || !props.canRedo}
              title={t('重做（⌘/Ctrl + Shift + Z）')}
              aria-label={t('重做')}
            >
              ↷ {t('重做')}
            </button>
            <button
              className={saveClass}
              onClick={() => void props.requestSave()}
              disabled={readOnly || saveState === 'saving'}
            >
              {saveLabel}
            </button>
          </div>

          {/* 运行输入面板：输入作为 {{$start.input}} 传入（LLM/Agent 节点的
              prompt 模板可引用）。点 ▶ 运行先到这里，避免「空跑」。 */}
          {runPanelOpen && runState !== 'running' ? (
            <div
              ref={runPanelRef}
              className="canvas-run-panel"
              role="dialog"
              aria-label={t('运行输入')}
            >
              <div className="canvas-run-panel-title">{t('运行输入')}</div>
              <label className="canvas-run-dir-label">
                {t('项目目录')}
                <span className="canvas-run-dir-row">
                  <select
                    className="canvas-run-dir-select"
                    value={runDirectoryId}
                    onChange={(e) => {
                      setRunDirectoryId(e.target.value)
                      try {
                        window.localStorage.setItem('dagents.canvas.runDir', e.target.value)
                      } catch {
                        /* 忽略 */
                      }
                    }}
                  >
                    {directories.length === 0 ? (
                      <option value="">{t('（无目录 — Agent 在网关目录运行）')}</option>
                    ) : null}
                    {directories.map((d) => (
                      <option key={d.id} value={d.id} title={d.path}>
                        {directoryOptionLabel(d)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="canvas-run-dir-add"
                    onClick={() => void handleAddDirectory()}
                    disabled={addingDir}
                    title={t('添加新的项目目录')}
                  >
                    {addingDir ? '…' : '+'}
                  </button>
                </span>
              </label>
              <div className="canvas-run-dir-hint">
                {t('Agent 将在所选项目目录中读写文件、执行命令')}
              </div>
              {humanSpecs.length > 0 ? (
                <div className="canvas-run-human-answers">
                  <HumanInputAnswerFields
                    specs={humanSpecs}
                    answers={humanAnswers}
                    onAnswer={(nodeId, value) =>
                      setHumanAnswers((prev) => ({ ...prev, [nodeId]: value }))
                    }
                  />
                </div>
              ) : null}
              {/* R4 权限确认区：闭合命令集/域名集的知情面（只读，无新增
                  交互负担——裁决权在执行层）。无权限面时组件自渲染 null。 */}
              {permissionProjection ? <RunPermissionSummary projection={permissionProjection} /> : null}
              <textarea
                className="canvas-run-input"
                rows={4}
                autoFocus
                value={runInput}
                placeholder={
                  startInputHint.hint ?? t('描述这次要做的事，它会作为任务的起点交给第一个节点')
                }
                onChange={(e) => setRunInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault()
                    void handleRun(runInput)
                  }
                }}
              />
              {startInputHint.example ? (
                <div className="canvas-run-dir-hint">
                  {t('示例')}：{startInputHint.example}
                </div>
              ) : null}
              {/* 与列表页运行对话框同款（2026-12-26 产品走查）：占位文字说人话，模板变量
                  语法降为一行高级提示。 */}
              <div className="canvas-run-dir-hint">
                {t('高级：节点里可用 {{<节点id>.output}} 引用上游节点的产出')}
              </div>
              <div className="canvas-run-panel-actions">
                <span className="canvas-run-panel-hint">
                  <kbd className="kbd" aria-hidden="true">
                    ⌘⏎
                  </kbd>
                  {t('运行')}
                </span>
                <button
                  type="button"
                  className="canvas-run-panel-cancel"
                  onClick={() => setRunPanelOpen(false)}
                >
                  {t('取消')}
                </button>
                <button
                  type="button"
                  className="canvas-run-panel-go"
                  onClick={() =>
                    void handleRun(runInput, buildHumanInputsState(humanSpecs, humanAnswers))
                  }
                >
                  {t('开始运行')}
                </button>
              </div>
            </div>
          ) : null}

          {firstRunBar ? (
            <div className="canvas-first-run-bar" role="status">
              <span className="canvas-first-run-dot" aria-hidden="true">
                <Icon name="sparkles" style={{ width: 14, height: 14 }} />
              </span>
              <span className="canvas-first-run-text">
                {t('模板已就绪 —— 填入任务输入，跑起来看看效果')}
              </span>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setFirstRunBar(false)
                  openRunPanel()
                }}
              >
                {t('立即运行')}
              </button>
              <button
                type="button"
                className="canvas-first-run-close"
                aria-label={t('关闭')}
                onClick={() => setFirstRunBar(false)}
              >
                ×
              </button>
            </div>
          ) : null}

          {/* 另存为模板（并入顶栏，2026-08-30） */}
          <SaveFlowTemplateDialog
            open={saveTplOpen}
            onClose={() => setSaveTplOpen(false)}
            flowId={flowId}
            flowName={flowName}
            paramNames={templateParamNames}
          />

          {/* 历史版本（2026-10-04 版本化回滚）：结构保存自动存档，可一键回滚 */}
          <FlowVersionsDialog
            open={versionsOpen}
            onClose={() => setVersionsOpen(false)}
            flowId={flowId}
          />

          {/* 流程上下文（2026-10-04 P2a）：注入 LLM/Agent 节点的常驻上下文 */}
          <FlowContextDialog
            open={contextOpen}
            onClose={() => setContextOpen(false)}
            flowId={flowId}
            initialContext={contextMd}
            onSaved={() => setContextMd((v) => v)}
          />

          {/* 试运行配置面板（R10）：mock 规则 / 种子 / http 口径 / 预供答案；
              启动后关闭并接管既有 watch（use-trial-run onStarted）。 */}
          {trial.panelOpen ? (
            <TrialRunPanel
              flowName={flowName}
              selectedNodeId={trial.selectedNodeId}
              externalUpstreams={trial.externalUpstreams}
              seedDefaults={trial.seedLookup.defaults}
              seedLoading={trial.seedLookup.loading}
              starting={trial.starting}
              startError={trial.startError}
              rejectError={trial.rejectError}
              startedRunId={trial.startedRunId}
              onStart={(input) => void trial.start(input)}
              onClose={trial.closePanel}
            />
          ) : null}

          {/* 试运行标记条（R10 AC-R10-3 隔离的诚实可见面）：runSource='trial'
              常驻提示——提醒当前进度/结果不进正式历史与账单。 */}
          {trialActive ? (
            <div className="canvas-trial-banner" role="status">
              ⚡ {t('试运行进行中 / 已收尾——本次运行不写入正式历史与用量账单')}
              {/* 停在等待输入（2026-12-31 产品经理走查第 3 轮 P2-3）：试运行不能应答，
                  网关把它收尾为「已停止」——这里说清为什么停、接下来怎么试 */}
              {trialStoppedAtInput ? (
                <div className="canvas-trial-stopped-note" data-testid="trial-stopped-at-input">
                  {t(
                    '试运行停在「等待输入」节点「{node}」：试运行不支持应答——再试时在对话框里给它预供答案；要边跑边答请用正式运行。',
                    { node: trialStoppedAtInput },
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 运行结果面板：独立组件（2026-09-22 解耦）—— 展示态内聚，
              执行编排经 props 回调；样式自带 canvas-results.css。
              挂载条件含 runError / 断点续跑 / 挂起应答：零 span 且无 runError
              的失败（如错误被后续 resume 抹掉的旧 run）也要有面板承载
              「从此处继续」等终态动作。 */}
          {resultsOpen &&
          (latestSpans.length > 0 ||
            runError != null ||
            resumeInfo != null ||
            awaitingInfo != null) ? (
            <CanvasResultsPanel
              runState={runState}
              spans={latestSpans}
              runDurationMs={runDurationMs}
              runError={runError}
              totalNodes={initialFlow.nodes.length}
              topoOrder={topoOrder}
              flowNodes={flowNodes}
              runId={activeRunId}
              deliverables={deliverables}
              runLive={runLive}
              inputSupported={inputSupported}
              resumeInfo={resumeInfo}
              awaitingInfo={awaitingInfo}
              lineageTokens={lineageTokens}
              onClose={() => setResultsOpen(false)}
              // 重跑分叉（R2 §4.2）：warm = 暖缓存（当前 run 为前驱）；
              // fresh = 全新（零缓存零谱系）。
              onRerun={(mode) => openRunPanel(mode === 'warm' ? activeRunId : null)}
              onResume={handleResume}
              onCancel={cancelRun}
              onSend={sendMessage}
              onSubmitAnswer={submitAnswer}
            />
          ) : null}
        </div>
      )
    },
    [
      flowId,
      flowName,
      saveState,
      readOnly,
      runState,
      runSummary,
      runDurationMs,
      handleRun,
      trial,
      trialActive,
      trialStoppedAtInput,
      t,
      runPanelOpen,
      openRunPanel,
      runInput,
      resultsOpen,
      latestSpans,
      runError,
      saveTplOpen,
      versionsOpen,
      contextOpen,
      handleResume,
      cancelRun,
      submitAnswer,
      sendMessage,
      resumeInfo,
      awaitingInfo,
      handleAddDirectory,
      firstRunBar,
      templateParamNames,
      topoOrder,
      flowNodes,
      deliverables,
      activeRunId,
      initialFlow,
      runLive,
      inputSupported,
      runDirectoryId,
    ],
  )

  return (
    <div style={{ width: '100%', height: '100%', minHeight: 520 }}>
      <FlowEditor
        ref={editorRef}
        initialFlow={initialFlow}
        readOnly={readOnly}
        onSaveRequest={() => void handleSave()}
        onLayoutPersist={readOnly ? undefined : persistLayout}
        header={renderHeader}
        initialOpenNodeId={initialNodeId}
      />
    </div>
  )
}
