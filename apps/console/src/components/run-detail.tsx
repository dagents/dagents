'use client'

/**
 * RunDetail —— 运行现场页 `/runs/:runId`（2026-12-26，说需求 → 直接出结果）。
 *
 * 此前「一次运行的家」只有画布旁观（`canvas?run=`）——那是给搭流程的人看的：
 * 节点徽章、连线、结果面板。从「一句话生成」进来的人要的是结果，不该先学会
 * 读一张图。这里是同一事件的另一个投影：运行中看直播终端，结束后结果在上、
 * 过程折叠在下；停止 / 再跑一次 / 查看是怎么做的（回画布旁观）。
 *
 * 数据三条线（都是画布旁观已经在用的端点，只新增了单行读取）：
 *   - `GET /api/runs/:id`   元信息（问的是什么、状态、错误、耗时、成本）；
 *   - node-spans 轮询（900ms，页面可见时）—— 终态判据 + 直播不可用时终端的回放源；
 *   - useRunLive（SSE）     直播终端；收尾后内容保留，历史运行走 journal 回放。
 * 终态时一次性拉 `GET /api/runs/:id/result`（终稿 + 产出清单，与运行页展开行
 * 同一组件 RunResultDetail）。
 *
 * 内层按 runId 作 key：「再跑一次 / 从这里继续」落到同一路由的另一个 id，
 * 不重挂的话上一条运行的状态会串过来。
 *
 * 不在本页：应答挂起的 HumanInput、运行中插话 —— 都回画布（画布有完整的
 * 应答与 stdin 面板），这里只给出明确的入口。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Icon } from '@/components/icon'
import { PageShell } from '@/components/page-shell'
import { DirectoryOpenButton } from '@/components/directory-open-button'
import { RunFeedback } from '@/components/run-feedback'
import { RunFiles } from '@/components/run-files'
import { useDirectories } from '@/components/use-directories'
import { RunTerminal } from '@/components/run-terminal'
import { RunResultDetail, type LoadedRunResult } from '@/components/runs-result-detail'
import { useToast } from '@/components/toast'
import { gatewayErrorText } from '@/lib/gateway-error-explain'
import { useI18n } from '@/i18n'
import { ApiError } from '@/lib/api'
import { formatDateTime, formatDuration } from '@/lib/format'
import { explainRunError } from '@/lib/run-error-explain'
import { RunAwaitingAnswer } from '@/components/run-awaiting-answer'
import { fetchRunNodeSpans, type RunNodeSpansResult } from '@/lib/node-spans'
import { isTerminalRunStatus, stoppedStatusLabel } from '@/lib/run-status'
import {
  cancelRun,
  fetchRunCheckpoint,
  fetchRunItem,
  fetchRunResult,
  isLiveRun,
  isResumeCandidate,
  rerunRunWarm,
  resumeRun,
  runCanvasHref,
  runCostLabel,
  runPageHref,
  runSourceLabel,
  runStatusLabel,
  runStatusTone,
  takeReviseNote,
  type ReviseNote,
  type RunItem,
} from '@/lib/runs'
import {
  mergeSectionsWithSpans,
  spanToTerminalSection,
  type TerminalSection,
} from '@/lib/run-terminal-format'
import { usePolling } from '@/lib/use-polling'
import { useRunLive } from '@/lib/use-run-live'
// 产出区复用运行页展开行的样式（.runs-detail*），本页自己的样式在 run-detail.css
import './runs-view.css'
import './run-detail.css'

/** node-spans 轮询间隔（画布旁观同值）。 */
const POLL_MS = 900
/** node-spans 连续读不到这么多次就停轮询（约 7 秒）——不让人对着永远「加载中」。 */
export const SPAN_FAIL_LIMIT = 8

/** 这些终态要给用户看「为什么没跑成」（已停止 / 已取消是用户自己的决定，不算失败）。 */
const FAILURE_STATUSES: ReadonlySet<string> = new Set([
  'failed',
  'partial_success',
  'budget_exceeded',
])

/** 没跑成时给用户看的原因：run 级错误优先（零 span 的整体失败只有它），其次首个
 *  失败节点，最后回落元信息里的错误摘要。导出供测试直测。 */
export function pickRunError(spans: RunNodeSpansResult | null, run: RunItem | null): string | null {
  return (
    spans?.runError ??
    spans?.spans.find((s) => s.status === 'failed' && s.error)?.error ??
    run?.error ??
    null
  )
}

/** 要不要显示「这次给的输入」：一句话生成的流程名就是那句话的前 60 字，原样
 *  重复一遍是噪音——只在输入与流程名不同（被截断的长句 / 模板与定时给的输入）
 *  时显示。导出供测试直测。 */
export function shouldShowInput(
  input: string | null | undefined,
  flowName: string | null,
): boolean {
  const text = input?.trim()
  if (!text) return false
  return text !== (flowName ?? '').trim()
}

function errMsg(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

export function RunDetail({ runId }: { runId: string }): React.ReactElement {
  return <RunDetailBody key={runId} runId={runId} />
}

type MetaState = 'loading' | 'ready' | 'missing' | 'error'

function RunDetailBody({ runId }: { runId: string }): React.ReactElement {
  const router = useRouter()
  const { t } = useI18n()
  const toast = useToast()

  const [run, setRun] = useState<RunItem | null>(null)
  const [metaState, setMetaState] = useState<MetaState>('loading')
  const [metaTick, setMetaTick] = useState(0)
  const [spans, setSpans] = useState<RunNodeSpansResult | null>(null)
  const [polling, setPolling] = useState(true)
  const [pollFailed, setPollFailed] = useState(false)
  const [result, setResult] = useState<LoadedRunResult | null>(null)
  const [resumable, setResumable] = useState(false)
  // 挂起载荷读不到（旧网关 / checkpoint 端点出错）：退回「去画布应答」的车票
  const [awaitingUnavailable, setAwaitingUnavailable] = useState(false)
  // 「按意见修改并重跑」跳过来时，上一页留给这条运行的交代（读一次即清）
  const [reviseNote, setReviseNote] = useState<ReviseNote | null>(null)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const failStreak = useRef(0)

  const live = useRunLive(runId || null)
  // 这次运行的项目目录：名称 / 路径给页头，id 给「打开目录」。目录清单是另一个请求——
  // 读不到就少显示一个标签，主流程不受影响（测试里的桩对它一律 404）。
  const { directories, loading: dirsLoading, error: dirsError } = useDirectories()

  // sessionStorage 只在浏览器有：放 effect 里读，服务端渲染与首帧客户端一致（不闪
  // hydrated 警告）。留言读一次即清——所以**读到才设置**：开发模式会把 effect
  // 跑两遍，第二遍读到空若也 set，就把第一遍读到的交代又抹掉了（e2e 抓到）。
  useEffect(() => {
    const note = runId ? takeReviseNote(runId) : null
    if (note) setReviseNote(note)
  }, [runId])

  // 元信息：只在打开与收尾时各读一次（中间态靠 node-spans 的 runStatus）。
  useEffect(() => {
    if (!runId) {
      setMetaState('missing')
      return
    }
    const controller = new AbortController()
    void fetchRunItem(runId, controller.signal)
      .then((item) => {
        if (controller.signal.aborted) return
        setRun(item)
        setMetaState('ready')
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setMetaState(err instanceof ApiError && err.status === 404 ? 'missing' : 'error')
      })
    return () => controller.abort()
  }, [runId, metaTick])

  // 过程轮询：终态即停；待输入不是终态，继续等（应答回流是同一个 runId 原地续跑）。
  const tick = useCallback(async (): Promise<boolean> => {
    const r = await fetchRunNodeSpans(runId)
    setSpans(r)
    if (!r.ok) {
      failStreak.current += 1
      if (failStreak.current < SPAN_FAIL_LIMIT) return true
      setPolling(false)
      setPollFailed(true)
      return false
    }
    failStreak.current = 0
    setPollFailed(false)
    if (isTerminalRunStatus(r.runStatus)) {
      setPolling(false)
      return false
    }
    return true
  }, [runId])
  usePolling(runId && polling ? tick : null, {
    intervalMs: POLL_MS,
    visibilityPause: true,
    restartKey: runId,
  })

  const status = spans?.runStatus ?? run?.status ?? null
  const isLive = status != null && isLiveRun({ status })
  const isAwaiting = status === 'awaiting_input'
  const terminalStatus = status != null && isTerminalRunStatus(status) ? status : null
  const flowId = run?.flowId || ''
  const flowGone = run != null && !run.flowName
  const runDirectory = run?.directoryId
    ? (directories.find((d) => d.id === run.directoryId) ?? null)
    : null
  // 目录清单读到了、里面却没有这次运行的目录 id：这条登记已经被删了
  const runDirectoryGone = !!run?.directoryId && !dirsLoading && !dirsError && !runDirectory

  // 运行中每秒走表（已用时长）；收尾后停。
  useEffect(() => {
    if (!isLive) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [isLive])

  // 收尾：元信息重读（最终错误 / 耗时 / 成本）、拉产出、探一次断点（「从这里继续」）。
  useEffect(() => {
    if (!terminalStatus || !runId) return
    let cancelled = false
    void fetchRunItem(runId)
      .then((item) => {
        if (!cancelled) setRun(item)
      })
      .catch(() => {
        /* 重读失败就用手上的旧值——产出与状态另有来源 */
      })
    setResult({ state: 'loading' })
    void fetchRunResult(runId)
      .then((r) => {
        if (!cancelled) setResult({ state: 'ready', result: r })
      })
      .catch((err: unknown) => {
        if (!cancelled) setResult({ state: 'error', error: errMsg(err, t('未知错误')) })
      })
    return () => {
      cancelled = true
    }
  }, [terminalStatus, runId, t])

  // 断点（「从这里继续」）：元信息行上带 hasResumableCheckpoint（网关 2026-12-28 起）
  // 就直接用，不探 GET /checkpoint——失败的运行多半没有 checkpoint，每打开一次现场页
  // 网络面板里就是一个 404。字段缺席（旧网关 / 元信息读不到）才探。元信息还没到时
  // 先等它：到了多半就不用探了。
  const knownResumable = run?.hasResumableCheckpoint ?? null
  useEffect(() => {
    if (!terminalStatus || !runId) return
    if (!isResumeCandidate({ status: terminalStatus })) {
      setResumable(false)
      return
    }
    if (knownResumable != null) {
      setResumable(knownResumable)
      return
    }
    if (metaState === 'loading') return
    let cancelled = false
    void fetchRunCheckpoint(runId)
      .then((cp) => {
        if (!cancelled) setResumable(cp?.status === 'resumable')
      })
      .catch(() => {
        /* checkpoint 不可达 = 不可续跑（诚实不假承诺） */
      })
    return () => {
      cancelled = true
    }
  }, [terminalStatus, runId, knownResumable, metaState])

  // 直播可用就用直播段（帧流驱动、保真）；否则用 node-spans 摘要级回放。
  // 收尾后再和 spans 合一次：回放帧只有过程没有产出（journal 的结构帧不带 output、
  // 非流式节点也没有 delta），不合并的话历史运行的终端每段都是「（无产出）」，与
  // 同一运行在画布里的终端两个说法。
  const liveSections = live.sections
  const sections: TerminalSection[] = useMemo(
    () =>
      liveSections.length > 0
        ? terminalStatus
          ? mergeSectionsWithSpans(liveSections, spans?.spans)
          : liveSections
        : (spans?.spans ?? []).map(spanToTerminalSection),
    [liveSections, spans, terminalStatus],
  )

  const stopReason = run?.stopReason ?? spans?.runStopReason ?? null
  const statusLabel =
    terminalStatus === 'stopped' && stopReason === 'interrupted'
      ? stoppedStatusLabel(stopReason, resumable)
      : runStatusLabel(status ?? 'pending', stopReason)
  const tone = runStatusTone(status ?? 'pending')
  const costLabel = run ? runCostLabel(run) : null
  const startedMs = run?.startedAt ? Date.parse(run.startedAt) : NaN
  const elapsedMs = isLive && Number.isFinite(startedMs) ? Math.max(0, now - startedMs) : null
  const durationLabel = elapsedMs ?? run?.durationMs ?? spans?.runDurationMs ?? null
  const errorText = pickRunError(spans, run)
  const showFailure =
    terminalStatus != null && FAILURE_STATUSES.has(terminalStatus) && errorText != null
  // 人话层（2026-12-28）：机器错 → 是什么问题 / 怎么办 / 去哪儿修；原文折叠在
  // 「技术细节」里。认不出来的错误照旧原文直出。
  const explanation = showFailure ? explainRunError(errorText) : null
  // 没跑成且什么都没留下：失败原因已经把话说完，不再叠一块「没有留下产出」
  const emptyResult =
    result?.state === 'ready' &&
    result.result.final == null &&
    result.result.deliverables.length === 0
  const runningLabels = (spans?.spans ?? [])
    .filter((s) => s.status === 'running')
    .map((s) => s.nodeLabel || s.nodeId)
  const doneCount =
    spans?.spans.filter((s) => s.status === 'done' || s.status === 'cached').length ?? 0
  const canvasHref = flowId && runId ? runCanvasHref(flowId, runId) : null
  // 哪个节点出的问题（2026-12-29 产品经理走查第 1 轮 P2-5）：首个带错误的失败 span——数据
  // 就在同一个信封里（「查看过程」早就渲染了它），此前却让人跳到画布自己找标红的节点。
  // 零 span 的运行级错误（成环 / 起跑即挂）没有失败 span，自然落到 null，只留画布链接。
  // 注意 runError（checkpoint 的 failedAt）对节点级失败也有值，不能拿它当「没有节点」的判据。
  const failedNode = spans?.spans.find((s) => s.status === 'failed' && s.error) ?? null
  const failedNodeHref =
    canvasHref && failedNode ? `${canvasHref}&node=${encodeURIComponent(failedNode.nodeId)}` : null

  const onCancel = useCallback(async (): Promise<void> => {
    if (busy) return
    if (!window.confirm(t('取消这次运行？正在执行的节点会被中止。'))) return
    setBusy(true)
    try {
      await cancelRun(runId)
      toast.info(t('已请求停止，等待运行收敛…'), 4000)
    } catch (err) {
      toast.error(gatewayErrorText(err, t) || t('停止失败'), 6000)
    } finally {
      setBusy(false)
    }
  }, [busy, runId, toast, t])

  const onRerun = useCallback(async (): Promise<void> => {
    if (busy || !run || !flowId) return
    setBusy(true)
    try {
      const newRunId = await rerunRunWarm(flowId, {
        input: run.input,
        directoryId: run.directoryId,
        warmFromRunId: run.runId,
      })
      router.push(runPageHref(newRunId))
    } catch (err) {
      toast.error(t('重跑失败：{reason}', { reason: errMsg(err, t('未知错误')) }), 8000)
      setBusy(false)
    }
  }, [busy, run, flowId, router, toast, t])

  const onResume = useCallback(async (): Promise<void> => {
    if (busy || !run) return
    setBusy(true)
    try {
      const newRunId = await resumeRun(run.runId)
      toast.info(t('已从断点继续'), 4000)
      router.push(runPageHref(newRunId))
    } catch (err) {
      // 断点已被消费 / 失效：撤掉入口，如实回执
      setResumable(false)
      toast.error(t('续跑失败：{reason}', { reason: errMsg(err, t('未知错误')) }), 8000)
      setBusy(false)
    }
  }, [busy, run, router, toast, t])

  if (metaState === 'missing') {
    return (
      <PageShell>
        <div className="empty-state rd-empty" data-testid="run-detail-missing">
          <div className="h">{t('找不到这次运行')}</div>
          <div className="d">{t('它可能已被删除，或链接不对。')}</div>
          <Link href="/runs" className="btn btn-secondary btn-sm">
            {t('去运行页')}
          </Link>
        </div>
      </PageShell>
    )
  }

  return (
    <PageShell>
      <div
        className="rd"
        data-testid="run-detail"
        data-run-id={runId}
        data-status={status ?? 'unknown'}
        data-meta={metaState}
      >
        <header className="rd-head">
          <div className="rd-head-main">
            <Link href="/runs" className="rd-back" aria-label={t('回到运行页')}>
              <Icon name="chevronLeft" className="ic-12" aria-hidden="true" />
              {t('运行页')}
            </Link>
            <h1 className="rd-title" data-testid="run-detail-title">
              {run ? (run.flowName ?? t('（已删除的工作流）')) : t('运行')}
            </h1>
            <span
              className={`runs-status rd-status runs-st-${tone}`}
              data-testid="run-detail-status"
            >
              <span className={`runs-dot${isLive ? ' breathe' : ''}`} aria-hidden="true" />
              {statusLabel}
            </span>
          </div>
          <div className="rd-meta tnum">
            {run ? (
              <>
                <span>{runSourceLabel(run.source)}</span>
                <span title={run.startedAt ?? run.createdAt}>
                  {formatDateTime(run.startedAt ?? run.createdAt)}
                </span>
              </>
            ) : null}
            {runDirectory ? (
              <span className="rd-dir" title={runDirectory.path} data-testid="run-detail-directory">
                <Icon name="folder" className="ic-12" aria-hidden="true" />
                {runDirectory.name}
              </span>
            ) : runDirectoryGone ? (
              <span className="rd-dir rd-dir-gone" data-testid="run-detail-directory">
                {t('项目目录已删除')}
              </span>
            ) : null}
            {durationLabel != null ? <span>{formatDuration(durationLabel)}</span> : null}
            {costLabel ? (
              <span title={costLabel.unpriced ? t('有 token 用量但单价未知') : undefined}>
                {costLabel.unpriced ? t(costLabel.text) : costLabel.text}
              </span>
            ) : null}
          </div>
          <div className="rd-actions">
            {/* 目录登记已删就不再给按钮（点了也只会是 404）；目录还在磁盘上与否由网关点开时判断 */}
            {run?.directoryId && !runDirectoryGone ? (
              <DirectoryOpenButton directoryId={run.directoryId} />
            ) : null}
            {canvasHref ? (
              <Link
                className="btn btn-ghost btn-sm"
                href={canvasHref}
                data-testid="run-detail-canvas"
              >
                {t('查看是怎么做的')}
              </Link>
            ) : null}
            {isLive || isAwaiting ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => void onCancel()}
                data-testid="run-detail-cancel"
              >
                <Icon name="stop" className="ic-12" aria-hidden="true" />
                {t('停止')}
              </button>
            ) : null}
            {terminalStatus ? (
              <>
                {resumable && flowId ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() => void onResume()}
                    data-testid="run-detail-resume"
                  >
                    {t('从这里继续')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy || !flowId}
                  title={t('同样的输入再跑一遍；没变的节点直接复用上次的结果')}
                  onClick={() => void onRerun()}
                  data-testid="run-detail-rerun"
                >
                  {busy ? t('提交中…') : t('再跑一次')}
                </button>
              </>
            ) : null}
          </div>
        </header>

        {reviseNote ? (
          <div className="rd-banner" role="status" data-testid="run-revise-note">
            <Icon name="sparkles" className="ic-14" aria-hidden="true" />
            <span>
              {t('已按你的意见修改了流程：{changes}', { changes: reviseNote.changes.join('；') })}
              {reviseNote.changedNodeIds.length > 0
                ? t('（改动了 {n} 个节点，其余复用了上次的结果）', {
                    n: reviseNote.changedNodeIds.length,
                  })
                : ''}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm rd-banner-close"
              onClick={() => setReviseNote(null)}
            >
              {t('知道了')}
            </button>
          </div>
        ) : null}

        {shouldShowInput(run?.input, run?.flowName ?? null) ? (
          <div className="rd-ask" data-testid="run-detail-input">
            <div className="rd-ask-label">{t('这次给的输入')}</div>
            <pre className="rd-ask-text">{run?.input}</pre>
          </div>
        ) : null}

        {isAwaiting ? (
          // 挂起应答（2026-12-28 挑刺客户评审第 1 轮 #4）：现场页直接答，不再只给一张
          // 「去画布」的车票——定时 / Webhook 触发的运行，人是从通知点进来的。
          // 读不到挂起载荷（旧网关 / checkpoint 端点出错）才退回车票。
          flowGone ? (
            // 流程已删：应答 / 续跑都会被网关拒（flow not found）——不给按不动的按钮
            <div className="rd-banner" role="status" data-testid="run-detail-awaiting">
              <Icon name="info" className="ic-14" aria-hidden="true" />
              <span>{t('流程在等你的输入，但它所属的流程已被删除——没法在这里应答。')}</span>
            </div>
          ) : awaitingUnavailable ? (
            <div className="rd-banner" role="status" data-testid="run-detail-awaiting">
              <Icon name="info" className="ic-14" aria-hidden="true" />
              <span>{t('流程在等你的输入——到画布里应答，它会接着跑。')}</span>
              {canvasHref ? (
                <Link className="btn btn-primary btn-sm" href={canvasHref}>
                  {t('去应答')}
                </Link>
              ) : null}
            </div>
          ) : (
            <div className="rd-awaiting-wrap" data-testid="run-detail-awaiting">
              <RunAwaitingAnswer
                key={runId}
                runId={runId}
                onAnswered={() => setMetaTick((n) => n + 1)}
                onUnavailable={() => setAwaitingUnavailable(true)}
              />
              {canvasHref ? (
                <div className="rd-awaiting-alt muted">
                  <Link href={canvasHref}>{t('也可以去画布里应答（还能插话）')}</Link>
                </div>
              ) : null}
            </div>
          )
        ) : null}

        {metaState === 'error' && !spans?.ok ? (
          <div className="rd-banner rd-banner-danger" role="alert">
            <Icon name="alertCircle" className="ic-14" aria-hidden="true" />
            <span>{t('这次运行读不出来——网关可能暂时不可用。')}</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setMetaState('loading')
                setMetaTick((n) => n + 1)
              }}
            >
              {t('刷新')}
            </button>
          </div>
        ) : null}

        {!terminalStatus ? (
          <section className="rd-live" aria-label={t('运行过程')}>
            <div className="rd-live-head">
              <span className="rd-pulse" aria-hidden="true" />
              {runningLabels.length > 0 ? (
                <span data-testid="run-detail-running-nodes">
                  {t('正在跑：{nodes}', { nodes: runningLabels.join('、') })}
                </span>
              ) : (
                <span>{t('正在启动，等第一个节点开始…')}</span>
              )}
              {doneCount > 0 ? (
                <span className="muted">{t('已完成 {n} 个节点', { n: doneCount })}</span>
              ) : null}
            </div>
            {sections.length > 0 ? (
              <RunTerminal sections={sections} running ariaLabel={t('运行过程')} />
            ) : (
              <div className="rd-wait muted">
                {t('还没有输出——节点一开始工作，这里就会滚动显示。')}
              </div>
            )}
          </section>
        ) : null}

        {pollFailed && !terminalStatus ? (
          <div className="rd-banner rd-banner-danger" role="alert">
            <Icon name="alertCircle" className="ic-14" aria-hidden="true" />
            <span>{t('过程读取失败——运行可能还在后台跑。')}</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                failStreak.current = 0
                setPollFailed(false)
                setPolling(true)
              }}
            >
              {t('重试')}
            </button>
          </div>
        ) : null}

        {terminalStatus ? (
          <div className="rd-settled" data-testid="run-detail-settled">
            {showFailure ? (
              <div className="rd-error" role="alert" data-testid="run-detail-error">
                <div className="rd-error-head">
                  <Icon name="alertCircle" className="ic-14" aria-hidden="true" />
                  {terminalStatus === 'partial_success'
                    ? t('有节点没跑成，其余产出如下')
                    : terminalStatus === 'budget_exceeded'
                      ? t('花费超出这次运行的预算，已停机')
                      : t('运行没跑成')}
                </div>
                {explanation ? (
                  <div className="rd-error-why">
                    <div className="rd-error-title" data-testid="run-detail-error-title">
                      {t(explanation.title, explanation.params)}
                    </div>
                    {explanation.hint ? (
                      <div className="rd-error-hint">{t(explanation.hint, explanation.params)}</div>
                    ) : null}
                    {explanation.action ? (
                      <Link href={explanation.action.href} className="btn btn-secondary btn-sm">
                        {t(explanation.action.label)}
                      </Link>
                    ) : null}
                    <details className="rd-error-raw">
                      <summary>{t('技术细节')}</summary>
                      <pre className="rd-error-text">{errorText}</pre>
                    </details>
                  </div>
                ) : (
                  <pre className="rd-error-text">{errorText}</pre>
                )}
                {failedNode ? (
                  <div className="rd-error-node" data-testid="run-detail-error-node">
                    <span>
                      {t('出错节点：{name}', { name: failedNode.nodeLabel || failedNode.nodeId })}
                    </span>
                    {failedNodeHref ? (
                      <Link href={failedNodeHref} className="btn btn-secondary btn-sm">
                        {t('去画布改这个节点')}
                      </Link>
                    ) : null}
                  </div>
                ) : canvasHref ? (
                  <div className="rd-error-hint muted">
                    {t('是哪个节点出的问题，在「查看是怎么做的」里能看到。')}
                  </div>
                ) : null}
              </div>
            ) : null}
            {result && !(showFailure && emptyResult) ? (
              <div className="rd-result">
                <RunResultDetail
                  loaded={result}
                  flowId={flowId}
                  flowName={run?.flowName ?? null}
                  runId={runId}
                  hideOpenLink
                  markdown
                />
              </div>
            ) : null}
            {/* Agent 写进项目目录的文件：产出之后、意见框之前（试运行不落盘，不出这一节） */}
            {run?.directoryId && !runDirectoryGone && run.source !== 'trial' ? (
              <RunFiles
                runId={runId}
                directoryId={run.directoryId}
                directoryPath={runDirectory?.path ?? null}
              />
            ) : null}
            {flowId && run?.flowName && run.source !== 'trial' ? (
              <RunFeedback
                runId={runId}
                flowId={flowId}
                input={run.input}
                directoryId={run.directoryId}
                failed={terminalStatus !== 'completed' && terminalStatus !== 'partial_success'}
              />
            ) : null}
            <details className="rd-process" data-testid="run-detail-process">
              <summary className="rd-process-summary">
                <Icon name="chevronRight" className="ic-12 rd-process-chevron" aria-hidden="true" />
                <span>{t('查看过程')}</span>
                {sections.length > 0 ? (
                  <span className="rd-process-meta muted">
                    {t('{n} 个节点', { n: sections.length })}
                    {durationLabel != null ? ` · ${formatDuration(durationLabel)}` : ''}
                  </span>
                ) : null}
              </summary>
              <div className="rd-process-body">
                {sections.length > 0 ? (
                  <RunTerminal sections={sections} ariaLabel={t('运行过程')} />
                ) : (
                  <p className="muted rd-process-empty">{t('没有留下过程记录')}</p>
                )}
              </div>
            </details>
            {flowGone ? (
              <p className="rd-note muted">
                {t('这个流程已经被删除——产出还在，但没法再跑或查看过程。')}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </PageShell>
  )
}

export default RunDetail
