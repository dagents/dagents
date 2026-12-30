'use client'

/**
 * AgentFlows view (v0.3-M2.1 + M2.2 combined).
 *
 * Two layout modes, swapped at the top level the way design/agentflows.html's
 * `showDetail`/`hideDetail` swap `.flow-list-page` ↔ `.flow-detail-page`:
 *
 *   - LIST page: a toolbar (search + count) + a vertical list of `.flow-card`s
 *     （scope tabs 已删：「我的」恒 0 是伪概念（FR-14），「已归档」同样是——控制台没有任何
 *     归档入口、archived 字段硬编码 false；真要归档得先定调度 / Webhook 随不随之下线，
 *     挑刺客户第 5 轮 P2-2）, each expanding to reveal its
 *     `.flow-runs` (run history — currently an honest empty state; the
 *     workflows list carries no run history yet). The per-card edit button
 *     routes to `/workflows/:id/canvas` (the workflow canvas editor).
 *     The run button opens the inline detail by calling `showDetail`.
 *   - DETAIL page: rendered when BOTH `selectedFlowId` and `selectedRunId` are
 *     set. It mounts the read-only React Flow DAG (`FlowDag`) of the selected
 *     flow + the right-hand `.inspector`. The 返回 AgentFlows button clears both
 *     selections and returns to the list.
 *
 * Selection model: `showDetail(flowId, runId)` sets both ids; the back button
 * clears both. A run-row click in the list page calls `showDetail` — the same
 * entry point the design's `[data-action=run]` button and `#flow=…&run=…`
 * hash deep-link use. The detail's own node selection (`selectedNodeId`) is a
 * separate, in-page state that the inspector reads; it is reset whenever the
 * detail flow changes and auto-selects the first node on detail mount (mirrors
 * `showDetail`'s "select first node" in design L454-461).
 *
 * Data: the list is fetched from `/api/workflows` (→ gateway → workflows
 * table). A flow's run history is built from the same executions the summary
 * already counted (the executions endpoint returns newest-first); expanding a
 * card does NOT re-fetch — it just reveals the rows the summary carried. The
 * detail page fetches the flow (`/api/workflows/:id`) for its DAG + the run's
 * node-level spans (`/api/workflows/runs/:runId/node-spans`) for the
 * inspector's persisted token/cost/error/trace data.
 *
 * DOM + class names follow design/agentflows.html (ported to React):
 * `.flow-list-page` > `.flow-toolbar` / `.flow-card`s, and
 * `.flow-detail-page` > `.flow-back` / `.flow-layout` / `.inspector`. The
 * page-local CSS lives in `styles/flows.css`; `shell.css` keeps the shared
 * `.status` / `.chip` / `.btn` primitives + the detail-page canvas/inspector.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { PageShell } from '@/components/page-shell'
import { Icon } from '@/components/icon'
import { CreateFlowDialog } from '@/components/create-flow-dialog'
import {
  FlowTemplateGallery,
  type FlowTemplateGalleryEntry,
} from '@/components/flow-template-gallery'
import { GenerateFlowDialog } from '@/components/generate-flow-dialog'
import { takeTemplateResume } from '@/lib/template-resume'
import { FlowsEmptyHero } from '@/components/flows-empty-hero'
import { FlowRunDialog } from '@/components/flow-run-dialog'
import { FirstRunReadiness } from '@/components/first-run-readiness'
import { FlowCardResult } from '@/components/flow-card-result'
import { FlowRunsPanel } from '@/components/flow-runs-panel'
import { SkeletonList } from '@/components/skeleton'
import { useToast } from '@/components/toast'
import { fetchDirectories, type Directory } from '@/lib/directories'
import {
  normalizeAwaiting,
  normalizeLatestOutput,
  normalizeTriggerInfo,
  type FlowAwaitingInfo,
  type FlowLatestOutput,
  type FlowTriggerInfo,
} from '@/lib/flow-card-result'
import {
  LOW_YIELD,
  normalizeFlowEconomics,
  unitCostLabel,
  yieldPercent,
  type FlowEconomics,
} from '@/lib/flow-economics'
import { type FlowSummary } from '@/lib/flows'
import { truncateMiddle } from '@/lib/format'
import { usePolling } from '@/lib/use-polling'
import { useRunActivity } from '@/lib/use-run-activity'
import { useI18n } from '@/i18n'
import { runPageHref, runStatusBadge } from '@/lib/runs'
import { explainRunGateRejection, type RunGateRejection } from '@/lib/run-gate-rejection'
import { rememberFlowNames } from '@/lib/use-task-notification'
import '@/styles/flows.css'

/** FR-04：批量 summary 端点的每-flow 摘要（gateway POST /api/v1/runs/summary）。 */
interface RunSummary {
  flowId: string
  latestStatus: string | null
  latestRunId: string | null
  latestRunAt: string | null
  runCount: number
  /** 案例账本（案例盈利轮 R5）：卡片面的成品率 / 单位成品成本；没有运行的流程不带。 */
  economics?: FlowEconomics
  /** 上次产出与触发源（2026-12-26 首页以结果为中心）；字段缺席 / 为空 = null。 */
  latestOutput?: FlowLatestOutput | null
  triggers?: FlowTriggerInfo
  /** 等人应答的运行（2026-12-29 产品走查第 1 轮 P1-3）；没有 = null。 */
  awaiting?: FlowAwaitingInfo | null
}

/** A single row in the gateway's `/api/v1/workflows` list response. */
interface GatewayFlowListItem {
  id: string
  name: string
  description: string | null
  status: string
  nodeCount: number
  updatedAt: string
}

/** The gateway's `/api/v1/workflows/:id` detail response (flowData is an object). */
interface FlowListResponse {
  success: boolean
  /**
   * The gateway returns `{ flows: [...] }`; component tests stub `FlowSummary[]`
   * directly. Both shapes are accepted — `mapFlowList` normalizes either onto
   * `FlowSummary[]`.
   */
  data?: FlowSummary[] | { flows: GatewayFlowListItem[] }
  error?: string
}
/**
 * 头像取字：跳过前导标点/括号/空白等非文字字符（「【验收演示】…」→ 验），
 * 全名称无文字字符时回退首字符 —— 避免「【」这类悬置括号出现在头像位。
 */
function flowGlyph(name: string): string {
  const m = name.match(/[A-Za-z0-9\u4e00-\u9fa5]/)
  return m ? m[0] : name.charAt(0)
}

/**
 * Map the gateway's list response onto `FlowSummary[]`. The gateway's workflows
 * table has no type/owner/runCount/latestRunId/versionHash columns, so those are
 * defaulted (type='CHATFLOW', status='idle', owner=null,
 * runCount=0, latestRunId=undefined) — the initial version surfaces the flow
 * identity + node count + updatedAt; the rest of the list-page fidelity fields
 * will be wired when executions are surfaced. A `FlowSummary[]` payload
 * (e.g. from a test stub) is passed through unchanged.
 */
function mapFlowList(data: FlowListResponse['data']): FlowSummary[] {
  if (!data) return []
  if (Array.isArray(data)) return data
  if ('flows' in data && Array.isArray(data.flows)) {
    return data.flows.map((f) => ({
      id: f.id,
      name: f.name,
      type: 'CHATFLOW',
      status: 'idle',
      nodeCount: f.nodeCount,
      updatedAt: f.updatedAt,
      versionHash: '',
      owner: null,
      runCount: 0,
    }))
  }
  return []
}



export function FlowsView({ home = false }: { home?: boolean }): React.ReactElement {
  const router = useRouter()
  const { t } = useI18n()
  const toast = useToast()
  const [flows, setFlows] = useState<FlowSummary[]>([])
  // ── list-page state (M2.1) ──────────────────────────────────────────────
  const [query, setQuery] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  /** 起跑被运行门拒绝（2026-12-29 产品走查第 1 轮 P1-2）：是什么 + 怎么修 + 直达要改的节点。
   *  此前与清单加载失败共用一条 listError，网关信封里的 hint / nodes 被丢掉。 */
  const [runRejection, setRunRejection] = useState<RunGateRejection | null>(null)
  const [loadingList, setLoadingList] = useState(true)
  const [createOpen, setCreateOpen] = useState(false)
  const [templateOpen, setTemplateOpen] = useState(false)
  // 画廊入口语义（每次打开都由这里指定，画廊不记忆上次停留位）：
  // 工具栏「从模板创建」→ 模板库·全部；空态 Hero「从模板开始」→ 模板库·团队
  // 分类（按钮卖点即多人格协作）；Hero 模板卡 → 直达该模板的确认步。
  const [templateEntry, setTemplateEntry] = useState<FlowTemplateGalleryEntry>({})
  const openTemplates = useCallback((entry: FlowTemplateGalleryEntry = {}) => {
    setTemplateEntry(entry)
    setTemplateOpen(true)
  }, [])
  // 从模板确认框去设置、配完回来（2026-12-31 产品经理走查第 3 轮 P3-8）：直接重开那张
  // 模板的确认框，不必重新找回——读一次即清，之后每次进首页照常
  useEffect(() => {
    const resume = takeTemplateResume()
    if (resume) openTemplates({ initialTemplateId: resume.templateId })
  }, [openTemplates])
  const [generateOpen, setGenerateOpen] = useState(false)
  const [runningId, setRunningId] = useState<string | null>(null)
  // 运行输入对话框（对齐画布运行面板）：点「运行」先收集输入 + 项目目录，
  // 再异步发起。此前直接 POST 同步端点 —— 响应要等整个流程跑完才返回。
  // inputHint/inputExample 来自 flow start 节点（团队模板实例化时写入），
  // 列表项不带 DAG，打开对话框时按需拉一次详情提取；hintLoaded 防重复请求。
  const [runDialogFlow, setRunDialogFlow] = useState<{
    id: string
    name: string
    inputHint?: string
    inputExample?: string
    hintLoaded?: boolean
    /** 重跑预填（2026-09-08 ⬆ 语义）：历史行带来的上次输入，优先于记忆。 */
    rerunInput?: string | null
  } | null>(null)
  const [runDirectories, setRunDirectories] = useState<Directory[]>([])
  const [runDirId, setRunDirId] = useState('')
  /** 运行对话框拉详情时顺手记「节点 id → 画布上的名字」：被运行门拒绝时横幅里的
   *  「要改的节点」说人话（产品走查第 1 轮 P1-2）。放 ref：runFlow 提交时对话框已关、
   *  state 已清，闭包里要拿得到。 */
  const runDialogLabelsRef = useRef<Record<string, string>>({})
  /** 运行目录的记忆键——与画布运行面板 / 一句话生成共用（同一个「运行目录」，设一次处处生效）。 */
  const rememberRunDir = useCallback((id: string): void => {
    setRunDirId(id)
    try {
      window.localStorage.setItem('dagents.canvas.runDir', id)
    } catch {
      /* 私隐模式等场景忽略 */
    }
  }, [])
  // Inline delete confirmation per card (danger-tinted row; its class name
  // .chat-nav-chat-delete-confirm is historical, styled in flows.css).
  const [deletingFlowId, setDeletingFlowId] = useState<string | null>(null)
  const [deletingFlowPending, setDeletingFlowPending] = useState(false)
  /** 删除确认里的「同时删除运行记录」——缺省勾上（2026-12-26 产品走查：流程删了、
   *  运行记录却永远留在运行页顶着「已删除的 Flow」，是没人想要的缺省）。账单不动。 */
  const [deleteRunsChoice, setDeleteRunsChoice] = useState(true)
  // Retry ticks — bump re-run the corresponding load effect.
  const [reloadListTick, setReloadListTick] = useState(0)
  // 卡片运行历史面板的刷新 tick：发起运行成功后 bump（新 run 立即可见）。
  const [runsTick, setRunsTick] = useState(0)

  // 打开运行对话框时按需拉 flow 详情，提取 start 节点的输入引导（无则回落引擎术语）。
  useEffect(() => {
    if (!runDialogFlow || runDialogFlow.hintLoaded) return
    let cancelled = false
    void (async () => {
      let hint: string | undefined
      let example: string | undefined
      try {
        const res = await fetch(`/api/workflows/${encodeURIComponent(runDialogFlow.id)}`)
        const json = (await res.json().catch(() => null)) as {
          data?: { flow?: { flowData?: unknown } }
        } | null
        const raw = json?.data?.flow?.flowData
        const fd = (typeof raw === 'string' ? JSON.parse(raw) : raw) as
          | {
              nodes?: {
                id?: string
                name?: string
                data?: { label?: unknown; name?: string; inputHint?: string; inputExample?: string }
              }[]
            }
          | undefined
        const start = fd?.nodes?.find((n) => (n.data?.name ?? n.name) === 'startAgentflow')
        hint = start?.data?.inputHint
        example = start?.data?.inputExample
        const labels: Record<string, string> = {}
        for (const n of fd?.nodes ?? []) {
          if (n.id && typeof n.data?.label === 'string' && n.data.label.trim()) labels[n.id] = n.data.label
        }
        runDialogLabelsRef.current = labels
      } catch {
        // 详情拉取失败不阻塞运行 —— placeholder 回落引擎术语
      }
      if (!cancelled) {
        setRunDialogFlow((cur) =>
          cur ? { ...cur, inputHint: hint, inputExample: example, hintLoaded: true } : cur,
        )
      }
    })()
    return () => {
      cancelled = true
    }
  }, [runDialogFlow])

  /** Run a flow by POSTing to the gateway's /:id/run endpoint, then jump to
   *  the run page (`/runs/:runId`). 异步模式（?async=1）：网关先落一行 running、
   *  后台执行、**立即**返回 runId —— 同步等待会把 HTTP 响应压到整个流程跑完
   *  （CLI Agent 动辄几分钟），期间页面无跳转无进度，用户感知「点了没反应」。
   *  落点是运行现场页（2026-12-29 产品走查第 1 轮 P1-1：此前落画布旁观——
   *  「在卡片上点运行的人在搭流程」是 2026-08-30 的定位，画布已退为「查看是
   *  怎么做的」，现场页页头就有这条链接；要看节点的人多点一下，要结果的人
   *  少走三步）。输入作为 `{{$start.input}}` 传入；directoryId 决定 CLI Agent
   *  的工作目录。被运行门拒绝落进顶部的拒绝横幅（修法 + 直达节点）。 */
  const runFlow = useCallback(async (
    flowId: string,
    input: string,
    directoryId: string,
    humanInputs?: Record<string, string>,
  ) => {
    setRunningId(flowId)
    setListError(null)
    try {
      const res = await fetch(`/api/workflows/${encodeURIComponent(flowId)}/run?async=1`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(input.trim() ? { input: input.trim() } : {}),
          ...(directoryId ? { directoryId } : {}),
          // HumanInput 预供答案（2026-09-18）：网关按 resolved prompt 取键
          ...(humanInputs ? { state: { humanInputs } } : {}),
        }),
      })
      const json = (await res.json().catch(() => null)) as {
        success?: boolean
        data?: { runId?: string }
        error?: string
        code?: string
        hint?: string
        nodes?: string[]
        errors?: unknown
      } | null
      if (!res.ok || !json?.success) {
        // 整份信封留着：节点、修法、直达画布的链接（lib/run-gate-rejection）
        setRunRejection(
          explainRunGateRejection({
            flowId,
            status: res.status,
            body: json,
            // 运行对话框拉过流程详情：节点 id 换成画布上的名字（没拉到就退回 id）
            nodeLabel: (id: string) => runDialogLabelsRef.current[id] ?? id,
            t,
          }),
        )
        return
      }
      const runId = json.data?.runId ?? res.headers.get('x-run-id')
      if (runId) {
        setRunsTick((n) => n + 1)
        // 落运行现场页（runPageHref 单源）；想看过程的人点页头「查看是怎么做的」
        router.push(runPageHref(runId))
      } else {
        // Success but no run id — don't leave the user at a dead end.
        toast.warning(t('运行已提交，但未能获取运行 ID'))
      }
    } catch (err) {
      setRunRejection({
        text: err instanceof Error && err.message ? err.message : t('运行失败'),
        hint: null,
        details: [],
        nodes: [],
        nodeText: null,
        canvasHref: null,
        technical: null,
      })
    } finally {
      setRunningId(null)
    }
  }, [router, t, toast])

  // 运行目录懒加载：首次打开运行对话框时拉取目录清单；记忆键与画布运行
  // 面板共用（dagents.canvas.runDir）—— 同一个「运行目录」概念，用户设
  // 一次两边生效。
  useEffect(() => {
    if (!runDialogFlow || runDirectories.length > 0) return
    let cancelled = false
    void (async () => {
      try {
        const dirs = await fetchDirectories()
        if (cancelled) return
        setRunDirectories(dirs)
        const stored = window.localStorage.getItem('dagents.canvas.runDir')
        if (stored && dirs.some((d) => d.id === stored)) setRunDirId(stored)
        else if (dirs.length > 0) setRunDirId((cur) => cur || dirs[0]!.id)
      } catch {
        // 目录加载失败 → 对话框显示「无目录 — Agent 在网关目录运行」
      }
    })()
    return () => {
      cancelled = true
    }
  }, [runDialogFlow, runDirectories.length])

  /** Delete a flow (with the inline confirmation the card renders).
   *  `deleteRuns` = 级联删它已收尾的运行记录（网关 `?deleteRuns=1`）。 */
  const confirmDeleteFlow = useCallback(
    async (flowId: string, deleteRuns: boolean) => {
    if (deletingFlowPending) return
    setDeletingFlowPending(true)
    try {
      const query = deleteRuns ? '?deleteRuns=1' : ''
      const res = await fetch(`/api/workflows/${encodeURIComponent(flowId)}${query}`, {
        method: 'DELETE',
      })
      // 级联计数在网关信封的 data 里（{ success, data: { deleted, id, runsDeleted, runsKept } }）
      const json = (await res.json().catch(() => ({}))) as {
        success?: boolean
        error?: string
        data?: { runsDeleted?: number; runsKept?: number }
      }
      if (!res.ok || json.success === false) {
        throw new Error(json.error ?? `HTTP ${res.status}`)
      }
      setFlows((prev) => prev.filter((f) => f.id !== flowId))
      const runsDeleted = json.data?.runsDeleted ?? 0
      const runsKept = json.data?.runsKept ?? 0
      toast.success(
        deleteRuns && runsDeleted > 0
          ? t('工作流已删除，连同 {n} 条运行记录（账单保留）', { n: runsDeleted })
          : t('工作流已删除'),
      )
      if (runsKept > 0) {
        toast.info(t('{n} 条运行仍在进行，没有删——收尾后可在运行页删除', { n: runsKept }), 6000)
      }
    } catch (err) {
      toast.error(t('删除工作流失败：{error}', { error: err instanceof Error ? err.message : String(err) }))
    } finally {
      setDeletingFlowPending(false)
      setDeletingFlowId(null)
    }
    },
    [deletingFlowPending, toast, t],
  )

  /** Create-flow success handler — navigate to the canvas editor so the
   *  user can immediately start adding nodes to the new empty flow. */
  const handleFlowCreated = useCallback((id: string) => {
    setCreateOpen(false)
    router.push(`/workflows/${id}/canvas`)
  }, [router])

  // Fetch the flow list on mount / retry.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      setLoadingList(true)
      setListError(null)
      try {
        const res = await fetch('/api/workflows', { cache: 'no-store' })
        const json = (await res.json()) as FlowListResponse
        if (cancelled) return
        if (!res.ok || !json.success || !json.data) {
          setListError(json.error ?? t('工作流列表加载失败（HTTP {status}）', { status: res.status }))
          setFlows([])
        } else {
          const list = mapFlowList(json.data)
          setFlows(list)
          // 通知正文要用流程名（「周报生成 已完成」）：列表就在手上，顺手预热名字缓存
          rememberFlowNames(list)
        }
      } catch (err) {
        if (!cancelled) setListError(err instanceof Error ? err.message : String(err))
      } finally {
        if (!cancelled) setLoadingList(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [reloadListTick, t])

  // ── FR-04（PRD 决议 D5）：收起态徽章的真实运行状态 ──
  // 列表加载后一次 POST /api/runs/summary 批量拉齐每流最近一次状态/次数
  //（杜绝逐卡 ?flowId= 的 N+1）；存在 running 时 3s 轻轮询到终态，
  // 页面隐藏时暂停（后台 tab 不空转）。轮询走 usePolling 单点实现：
  // 延续判定基于**本轮刚 fetch 到的新 summaries**（2026-09-17 修复
  // stale-closure —— 此前 load 闭包读 effect 建立时的旧 runSummaries，
  // anyRunning 永远基于旧值，「running 时轮询到终态」实际只在
  // visibilitychange 触发一次）。
  // 2026-12-26：轮询「没有在跑的就停」对首页不够——定时 / Webhook 在后台起跑时
  // 没人打开任何页面，卡片会一直停在旧状态。接上全局 run 活动订阅（useRunActivity，
  // 与侧栏同一个单例：一份通配 WS + 一份水位轮询）：任何运行起跑 / 收尾的帧都让
  // 这里重入一轮摘要，首页以结果为中心的那一行（上次产出 / 下次触发）跟着变。
  const { tick: runTick } = useRunActivity()
  const [runSummaries, setRunSummaries] = useState<Record<string, RunSummary>>({})
  const loadRunSummaries = useCallback(async (): Promise<boolean> => {
    if (flows.length === 0) return false
    try {
      const res = await fetch('/api/runs/summary', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ flowIds: flows.map((f) => f.id) }),
      })
      const json = (await res.json()) as { success?: boolean; data?: { summaries?: RunSummary[] } }
      if (json.success && json.data?.summaries) {
        const next = Object.fromEntries(
          (json.data.summaries as Array<RunSummary & { economics?: unknown }>).map((s) => {
            const economics = normalizeFlowEconomics(s.economics)
            return [
              s.flowId,
              {
                ...s,
                ...(economics ? { economics } : {}),
                latestOutput: normalizeLatestOutput(s),
                triggers: normalizeTriggerInfo(s),
                awaiting: normalizeAwaiting(s),
              },
            ]
          }),
        )
        setRunSummaries(next)
        return json.data.summaries.some((s) => s.latestStatus === 'running')
      }
      return false
    } catch {
      /* 摘要失败不阻塞列表，也不无限重试 */
      return false
    }
  }, [flows])
  usePolling(loadRunSummaries, {
    intervalMs: 3000,
    visibilityPause: true,
    // 列表重拉（重试 tick）、flow 集合变化、或有运行起跑 / 收尾（全局帧）时重入一轮
    restartKey: `${reloadListTick}:${flows.map((f) => f.id).join(',')}:${runTick}`,
  })

  // The flows visible under the current search — the design's `visibleFlows()`
  // (agentflows.html:281-296), minus the status filter (removed: the workflows
  // list carries no live run status, so status chips could never match anything)
  // and minus the scope tabs（「我的」/「已归档」都是恒 0 的伪概念，FR-14 + 挑刺客户第 5 轮）.
  const visibleFlows = useMemo(() => {
    const ql = query.trim().toLowerCase()
    return flows.filter(
      (f) => !ql || f.name.toLowerCase().includes(ql) || f.id.toLowerCase().includes(ql),
    )
  }, [flows, query])

  return (
    <PageShell fullBleed>
      {/* LIST page（2026-08-30 三方协商后为唯一形态：详情页退役，发起运行 /
          历史行统一跳画布旁观 ?run=。2026-12-26 起另有运行现场页 /runs/:runId
          ——「说需求 → 直接出结果」的落点，见 generate-flow-dialog）。 */}
      <div className="flow-list-page active">
        {/* 首次运行环境自检（2026-09-18）：CLI/Provider 皆无时提前亮黄牌 ——
            「零配置基线」的前提是本机至少有一样；就绪时不渲染。 */}
        <FirstRunReadiness />
        <div className="flow-toolbar">
          <div className="list-search">
            <Icon name="search" />
            <input
              type="search"
              placeholder={t('搜索工作流名称或 ID…')}
              aria-label={t('搜索工作流')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {!listError ? (
            <span className="result-count">
              {t('{n} / {total} 个工作流', { n: visibleFlows.length, total: flows.length })}
            </span>
          ) : null}
          <div className="toolbar-spacer" />
          <div className="toolbar-group">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => openTemplates()}
            >
              <Icon name="zap" style={{ width: 14, height: 14 }} />
              {t('从模板创建')}
            </button>
            {/* 一句话生成（PRD F7）—— 与画布/聊天共用 flow-generator 单一服务 */}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setGenerateOpen(true)}
            >
              <Icon name="bot" style={{ width: 14, height: 14 }} />
              {t('一句话生成')}
            </button>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setCreateOpen(true)}
          >
            <Icon name="plus" style={{ width: 14, height: 14 }} />
            {t('新建工作流')}
          </button>
        </div>

        {/* Error banner — transient failures (e.g. a run that failed) surface
            here WITHOUT blanking the list below. */}
        {/* 运行门拒绝（2026-12-29）：是什么 + 修法 + 要改的节点 + 「去画布修」直达那个节点 */}
        {runRejection ? (
          <div className="flow-run-reject" role="alert" data-testid="run-gate-rejection">
            <div className="flow-run-reject-body">
              <span className="flow-run-reject-text">{runRejection.text}</span>
              {runRejection.hint ? <span className="flow-run-reject-line">{runRejection.hint}</span> : null}
              {runRejection.nodeText ? (
                <span className="flow-run-reject-line">{runRejection.nodeText}</span>
              ) : null}
              {runRejection.details.map((d, i) => (
                <span key={`${i}-${d}`} className="flow-run-reject-line">
                  {d}
                </span>
              ))}
              {/* 网关原文折进「技术细节」（2026-12-31 产品经理走查第 3 轮 P3-7）：此前当第二行
                  平铺——预算 402 时同一句话连出两遍、日期格式还一处带年一处不带 */}
              {runRejection.technical ? (
                <details className="flow-run-reject-tech">
                  <summary>{t('技术细节')}</summary>
                  <span className="flow-run-reject-line">{runRejection.technical}</span>
                </details>
              ) : null}
            </div>
            {runRejection.canvasHref ? (
              <Link
                href={runRejection.canvasHref}
                className="btn btn-secondary btn-sm"
                onClick={() => setRunRejection(null)}
              >
                {t('去画布修')}
              </Link>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label={t('关闭')}
              onClick={() => setRunRejection(null)}
            >
              <Icon name="close" className="ic-12" />
            </button>
          </div>
        ) : null}

        {listError && flows.length > 0 ? (
          <div
            className="agents-error"
            role="alert"
            style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-4)' }}
          >
            <span style={{ color: 'var(--danger)' }}>{listError}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setListError(null)}>
              {t('关闭')}
            </button>
          </div>
        ) : null}

        <div className="flow-cards">
          {loadingList ? (
            <SkeletonList rows={5} shape="flow-card" />
          ) : listError && flows.length === 0 ? (
            /* Initial load failed and there is nothing to show — full-state
             * error with retry. (A failure with a rendered list shows as the
             * banner above instead of blanking it.) */
            <div className="empty-state">
              <div className="h" style={{ color: 'var(--danger)' }}>{listError}</div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setReloadListTick((n) => n + 1)}
              >
                <Icon name="refresh" style={{ width: 12, height: 12 }} />
                {t('重试')}
              </button>
            </div>
          ) : visibleFlows.length === 0 ? (
            home && flows.length === 0 ? (
              /* Workflow-First 首页空态（PRD F1）：四入口（AI 组队 / 从模板
               * 开始 / 一句话生成 / 空白画布）+ 模板横滑卡。仅「真没有任何
               * Flow」时展示；筛选无结果仍走旧空态。 */
              <FlowsEmptyHero
                onFactory={() => router.push('/factory')}
                onTemplate={() => openTemplates({ initialCategory: 'team' })}
                onTemplateCard={(templateId) => openTemplates({ initialTemplateId: templateId })}
                onGenerate={() => setGenerateOpen(true)}
                onCreate={() => setCreateOpen(true)}
              />
            ) : (
            <div className="empty-state">
              <div className="empty-state-icon" aria-hidden="true"><Icon name="zap" style={{ width: 28, height: 28 }} /></div>
              <div className="h">{flows.length === 0 ? t('还没有工作流') : t('没有匹配的工作流')}</div>
              <div className="d">
                {flows.length === 0
                  ? t('创建你的第一个工作流，编排 Agent 协作。')
                  : t('试试调整筛选条件或清除搜索。')}
              </div>
              {flows.length === 0 ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setCreateOpen(true)}
                >
                  <Icon name="plus" style={{ width: 14, height: 14 }} />
                  {t('新建工作流')}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setQuery('')}
                >
                  {t('清除过滤器')}
                </button>
              )}
            </div>
            )
          ) : (
            visibleFlows.map((f, i) => {
              const expanded = expandedId === f.id
              return (
                <div key={f.id} className={`flow-card enter-rise${expanded ? ' expanded' : ''}`} data-flow-id={f.id} style={{ '--enter-i': i } as React.CSSProperties}>
                  <div
                    className="flow-card-head"
                    role="button"
                    tabIndex={0}
                    aria-expanded={expanded}
                    aria-label={t('展开 flow {name} 的运行记录', { name: f.name })}
                    data-toggle={f.id}
                    onClick={() => setExpandedId(expanded ? null : f.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setExpandedId(expanded ? null : f.id)
                      }
                    }}
                  >
                    <span className="flow-chev" aria-hidden>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                        <path d="m9 18 6-6-6-6" />
                      </svg>
                    </span>
                    <div className="flow-glyph">{flowGlyph(f.name)}</div>
                    <div className="flow-info">
                      <div className="nm">{f.name}</div>
                      {/* PX-F02：元信息（id/节点/运行数/状态/最近 run）全部归到
                          标题下方行 —— 修卡片右侧空洞，操作区窄化右对齐。 */}
                      <div className="sub">
                        <span className="mono" title={f.id}>{f.id.slice(0, 8)}</span>
                        {/* EN 复数：n=1 用单数词条（词典无复数基建，按可见场景单值处理） */}
                        <span>{f.nodeCount === 1 ? t('1 节点') : t('{n} 节点', { n: f.nodeCount })}</span>
                        {(() => {
                          /* FR-04：徽章来自批量 summary（真实状态/次数），零运行才
                             显示未触发；状态点走 shell .status+.dot 基线规范 */
                          const s = runSummaries[f.id]
                          const runCount = s?.runCount ?? f.runCount
                          const runsText =
                            runCount === 1
                              ? t('1 次运行')
                              : runCount > 1
                                ? t('{n} 次运行', { n: runCount })
                                : null
                          if (!s || s.runCount === 0) {
                            return (
                              <>
                                <span className="status idle"><span className="dot" />{t('未触发')}</span>
                                {/* 列表自带 runCount（gateway 恒 0；测试桩可非 0）——
                                    无 summary 时兜底展示 */}
                                {runsText ? <span>{runsText}</span> : null}
                                {f.latestRunId ? (
                                  <span className="chip chip-outline mono" title={f.latestRunId}>
                                    {truncateMiddle(f.latestRunId, 8)}
                                  </span>
                                ) : null}
                              </>
                            )
                          }
                          const st = s.latestStatus
                          // 与运行页同一张状态词表（lib/runs 的 runStatusBadge）：此前 partial_success /
                          // stopped / 待输入 / 预算停机全落进「已完成」绿点（挑刺客户第 4 轮）
                          const badge = runStatusBadge(st)
                          return (
                            <>
                              <span
                                className={`status ${badge.cls}`}
                                data-status={st ?? undefined}
                                data-testid="flow-card-status"
                              >
                                <span className="dot" />
                                {t(badge.label)}
                              </span>
                              {runsText ? <span>{runsText}</span> : null}
                              {f.latestRunId ? (
                                <span className="chip chip-outline mono" title={f.latestRunId}>
                                  {truncateMiddle(f.latestRunId, 8)}
                                </span>
                              ) : null}
                            </>
                          )
                        })()}
                        {(() => {
                          /* 案例账本（案例盈利轮 R5）：卡片面一眼可见的成品率与
                             每份成本——「哪条流水线在烧钱」不必展开、不必导出手算。
                             还没有已结束的运行时不显示（不把「还没跑」说成 0%）。 */
                          const e = runSummaries[f.id]?.economics
                          const rate = e ? yieldPercent(e) : null
                          if (!e || rate === null) return null
                          const unit = unitCostLabel(e)
                          const unpricedTitle = e.priced
                            ? undefined
                            : t('{n} 次运行未计价——单位成本是下限', { n: e.unpricedRuns })
                          return (
                            <>
                              <span
                                className={`flow-ledger-chip${e.yieldRate! < LOW_YIELD ? ' is-low' : ''}`}
                                data-testid="flow-card-yield"
                                title={t('成品 = 完成的运行；成品率 = 成品 ÷ 已结束运行')}
                              >
                                {t('成品率 {rate}', { rate: `${rate}%` })}
                              </span>
                              {unit ? (
                                <span
                                  className="flow-ledger-chip"
                                  data-testid="flow-card-unit-cost"
                                  title={unpricedTitle ?? t('总花销 ÷ 成品数')}
                                >
                                  {t('{cost}/份', { cost: unit })}
                                </span>
                              ) : e.costPerDeliverable != null ? (
                                // 有用量但没有一分钱是计过价的：别说「≥$0.0000」，直说没计价
                                <span
                                  className="flow-ledger-chip is-unpriced"
                                  data-testid="flow-card-unit-cost"
                                  title={unpricedTitle ?? t('有 token 用量但单价未知——成本读不出来')}
                                >
                                  {t('成本未计价')}
                                </span>
                              ) : null}
                            </>
                          )
                        })()}
                      </div>
                    </div>
                    <div className="card-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        data-action="edit"
                        data-flow-id={f.id}
                        title={t('在画布中编辑')}
                        onClick={(e) => {
                          e.stopPropagation()
                          router.push(`/workflows/${encodeURIComponent(f.id)}/canvas`)
                        }}
                      >
                        {t('编辑画布')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-accent btn-sm"
                        data-action="run"
                        data-flow-id={f.id}
                        title={t('运行此工作流')}
                        disabled={runningId === f.id}
                        onClick={(e) => {
                          e.stopPropagation()
                          // 先开输入面板（输入 + 项目目录），提交才发起异步运行
                          setRunDialogFlow({ id: f.id, name: f.name })
                        }}
                      >
                        {runningId === f.id ? t('运行中…') : t('运行')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm flow-del-icon"
                        title={t('删除此工作流')}
                        aria-label={t('删除此工作流')}
                        disabled={deletingFlowPending && deletingFlowId === f.id}
                        onClick={(e) => {
                          e.stopPropagation()
                          // 每次打开都回到缺省（勾上级联删除）
                          setDeleteRunsChoice(true)
                          setDeletingFlowId(deletingFlowId === f.id ? null : f.id)
                        }}
                      >
                        <Icon name={deletingFlowPending && deletingFlowId === f.id ? 'loader' : 'close'} className="ic-12" />
                      </button>
                    </div>
                  </div>
                  {/* 上次产出 + 下次触发（2026-12-26 首页以结果为中心）。卡头的
                      兄弟：预览是链接，不能嵌在 role="button" 的卡头里。 */}
                  <FlowCardResult
                    flowId={f.id}
                    output={runSummaries[f.id]?.latestOutput ?? null}
                    triggers={runSummaries[f.id]?.triggers ?? null}
                    awaiting={runSummaries[f.id]?.awaiting ?? null}
                  />
                  {deletingFlowId === f.id ? (
                    <div
                      className="chat-nav-chat-delete-confirm flow-delete-confirm"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span className="flow-delete-text">
                        {t('删除工作流「{name}」？此操作不可撤销。', { name: f.name })}
                      </span>
                      <label className="flow-delete-runs" title={t('运行记录只是执行轨迹；账单与审计不受影响')}>
                        <input
                          type="checkbox"
                          checked={deleteRunsChoice}
                          onChange={(e) => setDeleteRunsChoice(e.target.checked)}
                          data-testid="flow-delete-runs"
                        />
                        {(runSummaries[f.id]?.runCount ?? f.runCount) > 0
                          ? t('同时删除 {n} 条运行记录', {
                              n: runSummaries[f.id]?.runCount ?? f.runCount,
                            })
                          : t('同时删除它的运行记录')}
                      </label>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={deletingFlowPending}
                        onClick={() => void confirmDeleteFlow(f.id, deleteRunsChoice)}
                        data-testid="flow-delete-confirm"
                      >
                        {deletingFlowPending ? t('删除中…') : t('删除')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={deletingFlowPending}
                        onClick={() => setDeletingFlowId(null)}
                      >
                        {t('取消')}
                      </button>
                    </div>
                  ) : null}
                  {/* 单 Flow 运行历史（2026-08-30 打通：原为静态提示行）。
                   * 发起运行后 runsTick bump → 面板重拉新 run；running 行
                   * 由面板自身 3s 轮询收尾。slot 只是挂 border-top 的壳，
                   * 显隐与列表样式都在 FlowRunsPanel 根（.flow-runs）单源。
                   * **展开才挂载**（2026-12-28 挑刺客户评审第 1 轮）：此前每张卡片
                   * 无论展不展开都挂一个面板，各自拉运行历史与 analytics——折叠状态下
                   * 这两组请求 100% 白打（卡片面的成品率 / 每份成本来自 summary 批量口），
                   * 27 个流程开一次首页就是 100+ 请求，随流程数线性涨。 */}
                  {expanded ? (
                    <div className="flow-runs-slot">
                      <FlowRunsPanel
                        flowId={f.id}
                        refreshTick={runsTick}
                        onRerun={(input) =>
                          setRunDialogFlow({ id: f.id, name: f.name, rerunInput: input })
                        }
                      />
                    </div>
                  ) : null}
                </div>
              )
            })
          )}
        </div>
      </div>

      <CreateFlowDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={handleFlowCreated}
      />

      {/* 流程模板中心（docs/flow-templates.md）：模板库（含团队分类）/ 我的模板 */}
      <FlowTemplateGallery
        open={templateOpen}
        initialTab={templateEntry.initialTab}
        initialCategory={templateEntry.initialCategory}
        initialTemplateId={templateEntry.initialTemplateId}
        onClose={() => setTemplateOpen(false)}
      />
      <GenerateFlowDialog
        open={generateOpen}
        onClose={() => setGenerateOpen(false)}
        onCreated={() => {
          // 新流程进列表（运行摘要随 flow 集合变化重拉）；落点由对话框决定
          // ——起跑成功去运行现场页，没起来回画布。
          setReloadListTick((n) => n + 1)
        }}
      />

      {/* 运行输入对话框（对齐画布运行面板）：提交即关（画布同款），起跑成功落运行
       * 现场页（进度 / 结果在那边）；被运行门拒绝落顶部横幅（修法 + 直达节点）。 */}
      {runDialogFlow ? (
        <FlowRunDialog
          flowName={runDialogFlow.name}
          flowId={runDialogFlow.id}
          initialInput={runDialogFlow.rerunInput ?? undefined}
          directories={runDirectories}
          dirId={runDirId}
          inputHint={runDialogFlow.inputHint}
          inputExample={runDialogFlow.inputExample}
          onDirChange={rememberRunDir}
          onDirAdded={(dir) => {
            // 运行对话框里就地添加：并进清单、选中、记住（与下拉选择同一条记忆）
            setRunDirectories((prev) => [dir, ...prev.filter((d) => d.id !== dir.id)])
            rememberRunDir(dir.id)
          }}
          onCancel={() => setRunDialogFlow(null)}
          onSubmit={(input, humanAnswers) => {
            const target = runDialogFlow
            setRunDialogFlow(null)
            void runFlow(target.id, input, runDirId, humanAnswers)
          }}
        />
      ) : null}
    </PageShell>
  )
}
