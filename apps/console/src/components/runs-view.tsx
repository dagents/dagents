'use client'

/**
 * RunsView —— 全局运行页 `/runs`（2026-11 后台工作流）。
 *
 * 跨工作流的运行总表：最新在前，列 = 时间 / 工作流 / 触发源 / 状态 / 耗时 /
 * 输入预览 / 错误摘要 / 行内动作；筛选 = 状态分组（全部 / 进行中 / 待输入 /
 * 已完成 / 失败）× 来源（手动 / 定时 / Webhook / 试运行 / 续跑 / 历史）× 工作流。
 *
 * 数据：`lib/runs.ts`（gateway `GET /api/v1/runs` 的类型化客户端；「续跑」
 * 来源是 resume ∪ answer 的客户端归并）。分页是「加载更多」：页大小 50，
 * `hasMore` 取自网关信封。
 *
 * 实时刷新（三条触发线，全部落到同一个 `refreshLoaded` —— 重拉「已加载范围」
 * 整表替换，不追加）：
 *   1. WS 通配帧：`useRunActivity` 的 `tick`（任意 run 的 run-updated 帧防抖
 *      300ms 后 +1）→ 立即重拉；
 *   2. WS 重连成功 → 补拉一次，盖住断流窗口；
 *   3. WS 未连通期间 → 10s 轮询兜底（`usePolling`，页面隐藏时暂停）。
 * 刷新失败静默保留现有行；刷新在途时列表被「加载更多」加长，则按新长度重拉，
 * 不截掉刚加载的页。
 *
 * 行内动作（全部走既有 BFF 路由，不新增端点）：
 *   打开 / 去应答 = 运行现场页 `/runs/:runId`（终稿 / 产出清单 / 应答框都在那里，
 *   画布旁观是现场页上「查看是怎么做的」的票——挑刺客户第 3 轮：此前四个入口全落
 *   画布，专门为看结果建的现场页只有首页一条路）；续跑 = checkpoint
 *   为 resumable 才出现（对候选行逐个 GET /checkpoint 探测）→ POST resume →
 *   跳新 run；重跑 = 暖缓存重跑（`warmFromRunId`）→ 跳新 run；取消 = POST cancel。
 *
 * 行内看产出（2026-12-26 产品走查）：行首的展开钮在行下摊开「这次运行交了
 * 什么」——终稿 + 按节点折叠的产出清单（runs-result-detail.tsx，数据
 * `GET /runs/:id/result`，展开时按需取、取过即缓存：已收尾的运行产出不会变）。
 * 此前想看产出只能进画布。只有已收尾的行可展开。
 *
 * 删除运行记录（同批）：已收尾的行有「删除」（网关对在途回 409）；页首
 * 「清除已删除流程的记录」清掉流程已不在的孤儿行。只删执行轨迹，账单保留。
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { PageShell } from '@/components/page-shell'
import { Icon } from '@/components/icon'
import { RunResultDetail, type LoadedRunResult } from '@/components/runs-result-detail'
import { useToast } from '@/components/toast'
import { useI18n } from '@/i18n'
import { formatDuration, timeAgo, timeTitle } from '@/lib/format'
import { RunErrorTitle } from '@/components/run-error-title'
import {
  RUNS_PAGE_SIZE,
  RUN_SOURCE_FILTERS,
  RUN_STATUS_GROUPS,
  buildRunsFilter,
  canCancelRun,
  cancelRun,
  deleteOrphanRuns,
  deleteRun,
  fetchOrphanRunCount,
  fetchRunCheckpoint,
  fetchRunResult,
  fetchRunsPage,
  fetchRunsTop,
  isAwaitingRun,
  isLiveRun,
  isResumeCandidate,
  isSettledRun,
  rerunRunWarm,
  resumeRun,
  runPageHref,
  runCostLabel,
  runSourceLabel,
  runStatusLabel,
  runStatusTone,
  type RunItem,
  type RunSourceFilter,
  type RunStatusGroupKey,
} from '@/lib/runs'
import { gatewayErrorText } from '@/lib/gateway-error-explain'
import { STOP_REASON_LABEL } from '@/lib/run-status'
import { usePolling } from '@/lib/use-polling'
import { useRunActivity } from '@/lib/use-run-activity'
import { rememberFlowNames } from '@/lib/use-task-notification'
import './runs-view.css'

/** WS 断线时的列表轮询间隔（与水位轮询同节拍）。 */
const RUNS_POLL_MS = 10_000
/** checkpoint 探测的并发上限（候选行逐个 GET，限流防突发）。 */
const RESUME_PROBE_CONCURRENCY = 6

type LoadState = 'loading' | 'ready' | 'error'

interface FlowOption {
  id: string
  name: string
}

function errorMessage(err: unknown): string | null {
  return err instanceof Error && err.message ? err.message : null
}

/** 运行行的归属时刻：起跑时刻优先，未起跑（排队）用创建时刻。 */
function runTime(run: RunItem): string {
  return run.startedAt ?? run.createdAt
}

export function RunsView(): React.ReactElement {
  const { t } = useI18n()
  const toast = useToast()
  const router = useRouter()
  const activity = useRunActivity()
  const { connected, tick } = activity

  // ── 过滤条件（纯数据；filter 身份变化 = 重拉首屏） ──
  const [group, setGroup] = useState<RunStatusGroupKey>('all')
  const [source, setSource] = useState<RunSourceFilter>('all')
  const [flowFilter, setFlowFilter] = useState('')
  const filter = useMemo(
    () => buildRunsFilter({ group, source, flowId: flowFilter }),
    [group, source, flowFilter],
  )

  // ── 列表状态 ──
  const [rows, setRows] = useState<RunItem[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const [busyRunId, setBusyRunId] = useState<string | null>(null)

  // ── 行内看产出：展开的行 + 取过的结果（缓存到换表为止）──
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [results, setResults] = useState<Record<string, LoadedRunResult>>({})
  // ── 已删流程留下的运行记录条数（> 0 才在页首露出清除入口）──
  const [orphanCount, setOrphanCount] = useState(0)

  /** 请求序号：过滤条件变化 / 手动刷新时 +1，在途响应一律按序号判废。 */
  const seqRef = useRef(0)
  /** 最新快照 —— 异步回调与轮询 fetcher 读 ref，避开闭包过期。 */
  const filterRef = useRef(filter)
  filterRef.current = filter
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const loadStateRef = useRef(loadState)
  loadStateRef.current = loadState

  // 首屏：过滤条件变化 / 手动刷新时清表重拉第一页
  useEffect(() => {
    const my = ++seqRef.current
    const controller = new AbortController()
    setLoadState('loading')
    setLoadError(null)
    setMoreError(null)
    setRows([])
    setHasMore(false)
    void fetchRunsPage(filter, RUNS_PAGE_SIZE, 0, controller.signal)
      .then((page) => {
        if (my !== seqRef.current) return
        setRows(page.rows)
        setHasMore(page.hasMore)
        setLoadState('ready')
        // 行里带着流程名：预热通知正文的流程名缓存（后台运行收尾时通知说流程名，不是 runId 短码）
        rememberFlowNames(page.rows.map((r) => ({ id: r.flowId ?? '', name: r.flowName })))
      })
      .catch((err: unknown) => {
        if (my !== seqRef.current) return
        setLoadError(errorMessage(err))
        setLoadState('error')
      })
    return () => controller.abort()
  }, [filter, reloadTick])

  /**
   * 重拉「已加载范围」整表替换（live 刷新的唯一实现）。空表（真没有运行 / 筛选
   * 无命中）也要能被新起的运行点亮 —— 那就重拉第一页：定时 / Webhook 在没有人
   * 盯着时起跑，空态页面是这种运行最该浮现出来的地方。
   */
  const refreshRef = useRef<() => Promise<void>>(async () => {})
  const refreshLoaded = useCallback(async (): Promise<void> => {
    if (loadStateRef.current !== 'ready') return
    const my = seqRef.current
    const count = rowsRef.current.length
    try {
      const top =
        count === 0
          ? await fetchRunsPage(filterRef.current, RUNS_PAGE_SIZE, 0)
          : await fetchRunsTop(filterRef.current, count)
      if (my !== seqRef.current) return
      // 在途期间「加载更多」把列表加长了：按新长度重拉，不截掉刚加载的页
      if (rowsRef.current.length !== count) {
        void refreshRef.current()
        return
      }
      setRows(top.rows)
      setHasMore(top.hasMore)
    } catch {
      // live 刷新失败静默：保留现有行，下一个触发点（帧 / 轮询 / 手动刷新）再试
    }
  }, [])
  refreshRef.current = refreshLoaded

  const loadMore = useCallback(async (): Promise<void> => {
    if (loadingMore) return
    const my = seqRef.current
    setLoadingMore(true)
    setMoreError(null)
    try {
      const page = await fetchRunsPage(filterRef.current, RUNS_PAGE_SIZE, rowsRef.current.length)
      if (my !== seqRef.current) return
      // 按 runId 去重：live 刷新可能已把新 run 挤进本页窗口
      setRows((prev) => {
        const seen = new Set(prev.map((r) => r.runId))
        return [...prev, ...page.rows.filter((r) => !seen.has(r.runId))]
      })
      setHasMore(page.hasMore)
    } catch (err: unknown) {
      if (my === seqRef.current) setMoreError(errorMessage(err))
    } finally {
      setLoadingMore(false)
    }
  }, [loadingMore])

  // 实时刷新三条线：帧 tick / 重连 / 断线期间的 10s 轮询
  useEffect(() => {
    void refreshLoaded()
  }, [tick, refreshLoaded])
  useEffect(() => {
    if (connected) void refreshLoaded()
  }, [connected, refreshLoaded])
  const pollRefresh = useCallback(async (): Promise<boolean> => {
    await refreshRef.current()
    return true
  }, [])
  usePolling(connected ? null : pollRefresh, {
    intervalMs: RUNS_POLL_MS,
    visibilityPause: true,
  })

  // ── 「续跑」入口：候选终态行有没有 resumable checkpoint ──
  // 行上带 hasResumableCheckpoint（网关 2026-12-28 起）就直接判，不发请求——此前每个
  // 失败 / 中止行都探一次 GET /checkpoint，而失败的运行多半没有 checkpoint，网络面板
  // 里一排 404。字段缺席（旧网关）才逐个探。
  const [resumable, setResumable] = useState<Record<string, boolean>>({})
  const probedRef = useRef(new Set<string>())
  useEffect(() => {
    // Set 的引用在本 effect 内取一次（cleanup 里读 ref.current 是 React 的反模式告警）
    const probed = probedRef.current
    const candidates = rows.filter(
      (r) => isResumeCandidate(r) && r.source !== 'trial' && !probed.has(r.runId),
    )
    if (candidates.length === 0) return
    const queue = candidates.filter((r) => r.hasResumableCheckpoint == null).map((r) => r.runId)
    const known = candidates.filter((r) => r.hasResumableCheckpoint != null)
    for (const id of queue) probed.add(id)
    for (const r of known) probed.add(r.runId)
    if (known.length > 0) {
      const yes = known.filter((r) => r.hasResumableCheckpoint === true).map((r) => r.runId)
      if (yes.length > 0) {
        setResumable((prev) => {
          const next = { ...prev }
          for (const id of yes) next[id] = true
          return next
        })
      }
    }
    if (queue.length === 0) return
    let cancelled = false
    const inFlight = new Set<string>()
    const worker = async (): Promise<void> => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        inFlight.add(id)
        let ok = false
        try {
          ok = (await fetchRunCheckpoint(id))?.status === 'resumable'
        } catch {
          ok = false // checkpoint 不可达 = 不可续跑（诚实不假承诺）
        }
        inFlight.delete(id)
        if (cancelled) return
        if (ok) setResumable((prev) => ({ ...prev, [id]: true }))
      }
    }
    const workers = Array.from({ length: Math.min(RESUME_PROBE_CONCURRENCY, queue.length) }, () =>
      worker(),
    )
    void Promise.all(workers)
    return () => {
      // 中途换表：未探完的行退回队列，下一轮 rows 变化时重探
      cancelled = true
      for (const id of [...queue, ...inFlight]) probed.delete(id)
    }
  }, [rows])

  // ── 工作流清单（流程筛选项）；拉不到就不渲染该筛选，其余照常 ──
  const [flows, setFlows] = useState<FlowOption[] | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const res = await fetch('/api/workflows', { cache: 'no-store', signal: controller.signal })
        const json = (await res.json().catch(() => null)) as {
          success?: boolean
          data?: unknown
        } | null
        if (!res.ok || !json?.success) return
        const data = json.data as { flows?: unknown } | unknown[] | undefined
        const list = (
          Array.isArray(data) ? data : Array.isArray(data?.flows) ? data.flows : []
        ) as Array<{
          id?: unknown
          name?: unknown
        }>
        setFlows(
          list
            .flatMap((f) =>
              typeof f.id === 'string' && f.id
                ? [
                    {
                      id: f.id,
                      name: typeof f.name === 'string' && f.name ? f.name : f.id,
                    },
                  ]
                : [],
            )
            .sort((a, b) => a.name.localeCompare(b.name)),
        )
      } catch {
        // 流程清单失败不影响运行列表
      }
    })()
    return () => controller.abort()
  }, [])

  /** 展开的行里还没有结果的 → 取一次（失败也缓存成 error，收起再展开不重试到点刷新）。 */
  useEffect(() => {
    for (const runId of expanded) {
      if (results[runId]) continue
      setResults((prev) => ({ ...prev, [runId]: { state: 'loading' } }))
      void fetchRunResult(runId)
        .then((result) => setResults((prev) => ({ ...prev, [runId]: { state: 'ready', result } })))
        .catch((err: unknown) =>
          setResults((prev) => ({
            ...prev,
            [runId]: { state: 'error', error: errorMessage(err) ?? t('未知错误') },
          })),
        )
    }
  }, [expanded, results, t])

  const loadOrphanCount = useCallback(async (): Promise<void> => {
    try {
      setOrphanCount(await fetchOrphanRunCount())
    } catch {
      // 条数拿不到就不露出清除入口（下次刷新再试）
    }
  }, [])
  useEffect(() => {
    if (loadState === 'ready') void loadOrphanCount()
  }, [loadState, reloadTick, loadOrphanCount])

  const toggleExpanded = useCallback((runId: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(runId)) next.delete(runId)
      else next.add(runId)
      return next
    })
  }, [])

  // ── 行内动作 ──
  const openRun = useCallback(
    (runId: string): void => {
      router.push(runPageHref(runId))
    },
    [router],
  )

  const onCancel = useCallback(
    async (run: RunItem): Promise<void> => {
      if (busyRunId) return
      if (!window.confirm(t('取消这次运行？正在执行的节点会被中止。'))) return
      setBusyRunId(run.runId)
      try {
        await cancelRun(run.runId)
        toast.info(t('已请求停止，等待运行收敛…'), 4000)
      } catch (err: unknown) {
        // 已知 code（no_active_execution 等）出本地化人话；其余保留原文
        toast.error(gatewayErrorText(err, t) || t('停止失败'), 6000)
      } finally {
        setBusyRunId(null)
        void refreshLoaded()
      }
    },
    [busyRunId, toast, t, refreshLoaded],
  )

  const onResume = useCallback(
    async (run: RunItem): Promise<void> => {
      if (busyRunId) return
      setBusyRunId(run.runId)
      try {
        const newRunId = await resumeRun(run.runId)
        toast.info(t('已从断点继续'), 4000)
        openRun(newRunId)
      } catch (err: unknown) {
        // 断点已被消费 / 失效：撤掉入口（不再重复探测），如实回执
        setResumable((prev) => {
          const next = { ...prev }
          delete next[run.runId]
          return next
        })
        toast.error(
          t('续跑失败：{reason}', { reason: gatewayErrorText(err, t) || t('未知错误') }),
          8000,
        )
        void refreshLoaded()
      } finally {
        setBusyRunId(null)
      }
    },
    [busyRunId, toast, t, openRun, refreshLoaded],
  )

  const onRerun = useCallback(
    async (run: RunItem): Promise<void> => {
      if (busyRunId) return
      setBusyRunId(run.runId)
      try {
        const newRunId = await rerunRunWarm(run.flowId, {
          input: run.input,
          directoryId: run.directoryId,
          warmFromRunId: run.runId,
        })
        openRun(newRunId)
      } catch (err: unknown) {
        toast.error(
          t('重跑失败：{reason}', { reason: gatewayErrorText(err, t) || t('未知错误') }),
          8000,
        )
      } finally {
        setBusyRunId(null)
      }
    },
    [busyRunId, toast, t, openRun],
  )

  const onDelete = useCallback(
    async (run: RunItem): Promise<void> => {
      if (busyRunId) return
      if (!window.confirm(t('删除这条运行记录？执行轨迹会一并删除，账单保留；此操作不可撤销。')))
        return
      setBusyRunId(run.runId)
      try {
        await deleteRun(run.runId)
        setRows((prev) => prev.filter((r) => r.runId !== run.runId))
        setExpanded((prev) => {
          if (!prev.has(run.runId)) return prev
          const next = new Set(prev)
          next.delete(run.runId)
          return next
        })
        setResults((prev) => {
          if (!(run.runId in prev)) return prev
          const next = { ...prev }
          delete next[run.runId]
          return next
        })
        setResumable((prev) => {
          if (!(run.runId in prev)) return prev
          const next = { ...prev }
          delete next[run.runId]
          return next
        })
        toast.info(t('已删除运行记录'), 4000)
      } catch (err: unknown) {
        toast.error(
          t('删除运行记录失败：{reason}', { reason: gatewayErrorText(err, t) || t('未知错误') }),
          8000,
        )
      } finally {
        setBusyRunId(null)
      }
    },
    [busyRunId, toast, t],
  )

  const onCleanOrphans = useCallback(async (): Promise<void> => {
    if (orphanCount <= 0) return
    if (
      !window.confirm(
        t('清除 {n} 条已删除流程的运行记录？账单保留；此操作不可撤销。', { n: orphanCount }),
      )
    )
      return
    try {
      const deleted = await deleteOrphanRuns()
      toast.info(t('已清除 {n} 条运行记录', { n: deleted }), 4000)
      setOrphanCount(0)
      void refreshLoaded()
    } catch (err: unknown) {
      toast.error(t('清除失败：{reason}', { reason: errorMessage(err) ?? t('未知错误') }), 8000)
    }
  }, [orphanCount, toast, t, refreshLoaded])

  const hasActiveFilter = group !== 'all' || source !== 'all' || flowFilter !== ''
  // 分组计数是全局水位（不含试运行）——只在无其它筛选时展示，避免与列表口径打架。
  // 四档都有数（旧网关只回 active / awaiting：缺的两档不显示计数），页头不再把这两个数
  // 重复一遍——挑刺客户第 5 轮：同一组数字此前在一屏里出现两遍，而「已完成 / 失败」永远没数
  const showCounts = activity.loaded && source === 'all' && !flowFilter
  const groupCount = (key: RunStatusGroupKey): number | null => {
    if (!showCounts) return null
    switch (key) {
      case 'active':
        return activity.stats.active
      case 'awaiting':
        return activity.stats.awaiting
      case 'completed':
        return activity.stats.completed ?? null
      case 'failed':
        return activity.stats.failed ?? null
      default:
        return null
    }
  }

  return (
    <PageShell>
      <section className="runs-page" aria-label={t('全部运行')}>
        <div className="runs-head">
          <div className="runs-head-text">
            <h1 className="runs-title">{t('全部运行')}</h1>
            <p className="runs-subtitle">
              {t('跨工作流的全部运行 —— 手动、定时、Webhook 触发的都在这里，状态实时刷新。')}
            </p>
          </div>
          <div className="runs-head-meta">
            {/* 调度「昨晚没跑」在运行页原本毫无痕迹（没有 run 行可显示）——页头给一条水位，
                点回首页（卡片的「上次没起来」标签带详情深链） */}
            {activity.loaded && activity.stats.scheduleIssues > 0 ? (
              <Link className="runs-watermark-issue" href="/" data-testid="runs-schedule-issues">
                {t('{n} 条定时上次没起来', { n: activity.stats.scheduleIssues })}
              </Link>
            ) : null}
            <span
              className={`runs-live${connected ? ' on' : ''}`}
              title={
                connected
                  ? t('实时连接已建立 —— 任意运行状态变化会立即刷新')
                  : t('实时连接断开 —— 每 10 秒轮询刷新')
              }
            >
              <span className="runs-live-dot" aria-hidden="true" />
              {connected ? t('实时') : t('轮询')}
            </span>
            {orphanCount > 0 ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm runs-clean-orphans"
                onClick={() => void onCleanOrphans()}
                data-testid="runs-clean-orphans"
                title={t('流程已经删了、运行记录还留着的行')}
              >
                {t('清除已删除流程的记录（{n}）', { n: orphanCount })}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setReloadTick((n) => n + 1)}
              aria-label={t('刷新')}
            >
              <Icon name="refresh" className="ic-14" />
              {t('刷新')}
            </button>
          </div>
        </div>

        {/* ── 筛选条 ── */}
        <div className="runs-filters">
          <div className="scope-tabs runs-group-tabs" role="tablist" aria-label={t('状态筛选')}>
            {RUN_STATUS_GROUPS.map((g) => {
              const count = groupCount(g.key)
              return (
                <button
                  key={g.key}
                  type="button"
                  role="tab"
                  aria-selected={group === g.key}
                  data-group={g.key}
                  onClick={() => setGroup(g.key)}
                >
                  {t(g.label)}
                  {count != null ? <span className="cnt">{count}</span> : null}
                </button>
              )
            })}
          </div>
          <div className="runs-source-chips" role="group" aria-label={t('来源筛选')}>
            {RUN_SOURCE_FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                className="filter-chip"
                aria-pressed={source === f.value}
                data-source-filter={f.value}
                onClick={() => setSource(f.value)}
              >
                {t(f.label)}
              </button>
            ))}
          </div>
          {flows ? (
            <label className="runs-flow-filter">
              <span className="runs-filter-label">{t('所属工作流')}</span>
              <select
                className="select runs-flow-select"
                aria-label={t('按工作流筛选')}
                value={flowFilter}
                onChange={(e) => setFlowFilter(e.target.value)}
              >
                <option value="">{t('全部工作流')}</option>
                {flowFilter && !flows.some((f) => f.id === flowFilter) ? (
                  <option value={flowFilter}>{flowFilter}</option>
                ) : null}
                {flows.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {loadState === 'ready' && rows.length > 0 ? (
            <span className="result-count runs-count">
              {t('已加载 {n} 条', { n: rows.length })}
            </span>
          ) : null}
        </div>

        {/* ── 列表 ── */}
        {loadState === 'loading' ? (
          <div
            className="table-wrap runs-table-wrap"
            aria-busy="true"
            aria-label={t('加载运行历史…')}
          >
            <div className="runs-skeleton" role="status">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="skeleton runs-skeleton-row" />
              ))}
              <span className="t-xs muted">{t('加载运行历史…')}</span>
            </div>
          </div>
        ) : loadState === 'error' ? (
          <div className="empty-state runs-empty" role="alert">
            <div className="runs-empty-icon runs-empty-icon-danger" aria-hidden="true">
              <Icon name="alertCircle" />
            </div>
            <div className="h">{t('加载失败')}</div>
            {loadError ? <div className="d">{loadError}</div> : null}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setReloadTick((n) => n + 1)}
            >
              {t('重试')}
            </button>
          </div>
        ) : rows.length === 0 ? (
          hasActiveFilter ? (
            <div className="empty-state runs-empty">
              <div className="h">{t('没有匹配的运行')}</div>
              <div className="d">{t('试试调整筛选条件，或清除筛选。')}</div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setGroup('all')
                  setSource('all')
                  setFlowFilter('')
                }}
              >
                {t('清除过滤器')}
              </button>
            </div>
          ) : (
            <div className="empty-state runs-empty" data-testid="runs-empty">
              <div className="runs-empty-icon" aria-hidden="true">
                <Icon name="play" />
              </div>
              <div className="h">{t('还没有运行记录')}</div>
              <div className="d">{t('运行有三种来源 —— 任选其一开始：')}</div>
              <div className="runs-ways">
                <Link href="/" className="runs-way">
                  <span className="runs-way-title">{t('手动运行')}</span>
                  <span className="runs-way-desc">
                    {t('在工作流页或画布上点「运行」，输入任务后立即起跑。')}
                  </span>
                </Link>
                <Link href="/" className="runs-way">
                  <span className="runs-way-title">{t('定时')}</span>
                  <span className="runs-way-desc">
                    {t('在画布顶栏「定时」里配一条 cron，到点自动在后台起跑。')}
                  </span>
                </Link>
                <Link href="/" className="runs-way">
                  <span className="runs-way-title">{t('Webhook')}</span>
                  <span className="runs-way-desc">
                    {t('在画布顶栏「Webhook」里拿到一个地址，让外部系统 POST 来触发。')}
                  </span>
                </Link>
              </div>
              <Link href="/" className="btn btn-primary btn-sm">
                {t('去工作流')}
              </Link>
            </div>
          )
        ) : (
          <>
            <div className="table-wrap runs-table-wrap">
              <table className="data runs-table">
                <thead>
                  <tr>
                    <th className="runs-col-expand" aria-label={t('产出')} />
                    <th className="runs-col-time">{t('时间')}</th>
                    <th>{t('所属工作流')}</th>
                    <th className="runs-col-source">{t('触发源')}</th>
                    <th className="runs-col-status">{t('状态')}</th>
                    <th className="runs-col-duration">{t('耗时 / 成本')}</th>
                    <th>{t('输入预览')}</th>
                    <th className="runs-col-error">{t('错误')}</th>
                    <th className="runs-col-actions">{t('操作')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((run) => {
                    const live = isLiveRun(run)
                    const awaiting = isAwaitingRun(run)
                    const tone = runStatusTone(run.status)
                    const label = runStatusLabel(run.status, run.stopReason)
                    const sourceLabel = runSourceLabel(run.source)
                    const flowGone = !run.flowName
                    const href = runPageHref(run.runId)
                    const timeStr = runTime(run)
                    const isResumed = run.source === 'resume' || run.source === 'answer'
                    // 暖缓存谱系（R2.5）：source 仍是 canvas/chat，谱系指向被重跑 run
                    const warmFrom =
                      run.resumedFromRunId && !isResumed ? run.resumedFromRunId : null
                    const stopLabel = run.stopReason ? STOP_REASON_LABEL[run.stopReason] : undefined
                    // 成本（案例盈利轮）：没有记账行 = 不渲染；有 token 但单价
                    // 未知 = 标「未计价」（不冒充 $0）
                    const costLabel = runCostLabel(run)
                    const busy = busyRunId === run.runId
                    const settled = isSettledRun(run)
                    const isExpanded = expanded.has(run.runId)
                    return (
                      <Fragment key={run.runId}>
                        <tr
                          className={`runs-row${run.status === 'failed' ? ' is-failed' : ''}${
                            isExpanded ? ' is-expanded' : ''
                          }`}
                          data-run-id={run.runId}
                          data-status={run.status}
                          data-source={run.source}
                        >
                          <td className="runs-cell runs-cell-expand">
                            {/* 在途 / 待输入的行没有「交了什么」可看，不给展开钮 */}
                            {settled ? (
                              <button
                                type="button"
                                className="runs-expand"
                                aria-expanded={isExpanded}
                                aria-label={
                                  isExpanded ? t('收起这次运行的产出') : t('展开这次运行的产出')
                                }
                                title={t('产出')}
                                data-testid="runs-expand"
                                onClick={() => toggleExpanded(run.runId)}
                              >
                                <Icon
                                  name={isExpanded ? 'chevronDown' : 'chevronRight'}
                                  className="ic-12"
                                />
                              </button>
                            ) : null}
                          </td>
                          <td className="runs-cell runs-cell-time">
                            <span className="runs-time tnum" title={timeTitle(timeStr)}>
                              {timeAgo(timeStr, t)}
                            </span>
                            <span className="runs-id mono" title={run.runId}>
                              {run.runId.slice(0, 8)}
                            </span>
                          </td>
                          <td
                            className="runs-cell runs-cell-flow"
                            title={run.flowName ?? undefined}
                          >
                            {flowGone ? (
                              <span className="runs-flow-name">{t('（已删除的工作流）')}</span>
                            ) : (
                              <Link className="runs-flow-link" href={href}>
                                {run.flowName}
                              </Link>
                            )}
                            {warmFrom ? (
                              <span
                                className="chip chip-outline runs-lineage"
                                title={t('暖缓存自：{id}', { id: warmFrom.slice(0, 8) })}
                              >
                                ⚡ {t('暖缓存自 {id}', { id: warmFrom.slice(0, 8) })}
                              </span>
                            ) : null}
                          </td>
                          <td className="runs-cell runs-cell-source">
                            <span
                              className="chip chip-outline runs-source"
                              data-source={run.source}
                              title={
                                run.resumedFromRunId && isResumed
                                  ? t('从断点续跑：{id}', { id: run.resumedFromRunId.slice(0, 8) })
                                  : undefined
                              }
                            >
                              {t(sourceLabel)}
                            </span>
                          </td>
                          <td className="runs-cell runs-cell-status">
                            <span
                              className={`runs-status runs-st-${tone}`}
                              data-status={run.status}
                              title={stopLabel ? t(stopLabel) : undefined}
                            >
                              <span
                                className={`runs-dot${live ? ' breathe' : ''}`}
                                aria-hidden="true"
                              />
                              {t(label)}
                            </span>
                          </td>
                          <td className="runs-cell runs-cell-duration tnum">
                            {run.durationMs != null
                              ? formatDuration(run.durationMs)
                              : live
                                ? t('进行中…')
                                : '—'}
                            {costLabel ? (
                              <span
                                className={`runs-cost${costLabel.unpriced ? ' unpriced' : ''}`}
                                data-testid="runs-cost"
                                title={
                                  costLabel.unpriced
                                    ? t('有 token 用量但单价未知')
                                    : t('成本按厂商上报金额或内置价格表估算')
                                }
                              >
                                {costLabel.unpriced ? t(costLabel.text) : costLabel.text}
                              </span>
                            ) : null}
                          </td>
                          <td className="runs-cell runs-cell-input">
                            <span
                              className="runs-preview"
                              title={run.input ?? run.inputPreview ?? undefined}
                            >
                              {run.inputPreview ?? '—'}
                            </span>
                          </td>
                          <td
                            className={`runs-cell runs-cell-error${run.error ? ' has-error' : ''}`}
                          >
                            {run.error ? (
                              // 用户自己按的停止不是故障：错误列不摆引擎内部串（挑刺客户第 3 轮）
                              run.status === 'stopped' && run.stopReason === 'user' ? (
                                <span
                                  className="muted"
                                  title={run.error}
                                  data-testid="runs-stopped-by-user"
                                >
                                  {t('已按你的要求停止')}
                                </span>
                              ) : (
                                <span className="runs-error" title={run.error}>
                                  {/* 人话结论领头（2026-12-28），原文放悬停；认不出来照旧原文 */}
                                  <RunErrorTitle error={run.error} fallback={run.error} />
                                </span>
                              )
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                          <td className="runs-cell runs-cell-actions">
                            <div className="runs-actions">
                              {/* 流程已删 = 画布 404、重跑/续跑被网关拒 —— 不给死入口 */}
                              {flowGone ? null : awaiting ? (
                                <Link className="btn btn-secondary btn-sm runs-action" href={href}>
                                  {t('去应答')}
                                </Link>
                              ) : (
                                <Link className="btn btn-ghost btn-sm runs-action" href={href}>
                                  {t('打开')}
                                </Link>
                              )}
                              {flowGone || live || awaiting ? null : (
                                <>
                                  {resumable[run.runId] ? (
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm runs-action"
                                      disabled={busy}
                                      onClick={() => void onResume(run)}
                                    >
                                      {t('续跑')}
                                    </button>
                                  ) : null}
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm runs-action"
                                    disabled={busy}
                                    onClick={() => void onRerun(run)}
                                  >
                                    {t('重跑')}
                                  </button>
                                </>
                              )}
                              {canCancelRun(run) ? (
                                <button
                                  type="button"
                                  className="btn btn-danger btn-sm runs-action"
                                  disabled={busy}
                                  onClick={() => void onCancel(run)}
                                >
                                  {t('取消')}
                                </button>
                              ) : null}
                              {settled ? (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm runs-action runs-action-delete"
                                  disabled={busy}
                                  onClick={() => void onDelete(run)}
                                  data-testid="runs-delete"
                                >
                                  {t('删除')}
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                        {isExpanded ? (
                          <tr
                            className="runs-detail-row"
                            data-testid="runs-detail-row"
                            data-run-detail={run.runId}
                          >
                            <td className="runs-detail-cell" colSpan={9}>
                              <RunResultDetail
                                loaded={results[run.runId] ?? { state: 'loading' }}
                                flowId={run.flowId}
                                flowName={run.flowName}
                                runId={run.runId}
                              />
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div className="runs-foot">
              {moreError ? (
                <span className="runs-more-error" role="alert">
                  {t('加载更多失败：{msg}', { msg: moreError })}
                </span>
              ) : null}
              {hasMore ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm runs-load-more"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? t('加载中…') : t('加载更多')}
                </button>
              ) : (
                <span className="runs-end-hint muted">{t('已加载全部')}</span>
              )}
            </div>
          </>
        )}
      </section>
    </PageShell>
  )
}
