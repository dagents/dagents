'use client'

/**
 * RunAwaitingAnswer —— 运行现场页的挂起应答（2026-12-28 产品走查）。
 *
 * 流程跑到 humanInput 节点停下来等人，此前现场页只给一张「去画布」的车票——
 * 定时 / Webhook 触发的运行，人是从通知点进现场页的，到了之后还得再跳一次。
 * 这里直接应答：读 checkpoint 的 awaiting 载荷（问题 / 输入类型 / 选项）→ 填 →
 * POST answer → 同 runId 原地续跑，页面自己的轮询与直播接着走。
 *
 * 选项是可点的卡片，不是下拉（2026-12-29，用户反馈「用户很懒的尽量提供选项，再提供
 * 其他可输入的输入框」）：节点自带 options → 摆成卡片；没有 options → 按需生成几条
 * 推荐回答（useAnswerSuggestions）。输入框始终在场：点一条填进去可改，不点就自己写。
 *
 * 读不到载荷（旧网关 / checkpoint 端点出错）→ `unavailable`，调用方退回车票。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useToast } from '@/components/toast'
import { useI18n } from '@/i18n'
import { fetchRunCheckpoint, type RunCheckpointInfo } from '@/lib/runs'
import { formatDateTime } from '@/lib/format'
import { explainGatewayRejection } from '@/lib/gateway-error-explain'
import { AnswerSuggestionChips, useAnswerSuggestions } from '@/components/answer-suggestions'
import './run-awaiting-answer.css'

type Awaiting = NonNullable<RunCheckpointInfo['awaiting']>

export interface RunAwaitingAnswerProps {
  runId: string
  /** 应答被网关接受：调用方据此重读元信息 / 提示。 */
  onAnswered?: () => void
  /** 载荷读不到（旧网关 / 出错）：调用方退回「去画布应答」的车票。 */
  onUnavailable?: () => void
}

export function RunAwaitingAnswer({
  runId,
  onAnswered,
  onUnavailable,
}: RunAwaitingAnswerProps): React.ReactElement | null {
  const { t } = useI18n()
  const toast = useToast()
  const [awaiting, setAwaiting] = useState<Awaiting | null>(null)
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  /** 已提交：状态还是 awaiting_input 的那几秒里不把输入框再摆出来。 */
  const [sent, setSent] = useState(false)
  // 可点的选项 / 推荐回答（节点自带 options 立刻给；没有就按需生成）
  const {
    suggestions,
    loading: suggestionsLoading,
    source: suggestionsSource,
  } = useAnswerSuggestions(runId, awaiting)

  // 回调用 ref 转一手：调用方每次渲染给新函数也不至于重读 checkpoint
  const onUnavailableRef = useRef(onUnavailable)
  onUnavailableRef.current = onUnavailable

  useEffect(() => {
    let cancelled = false
    void fetchRunCheckpoint(runId)
      .then((cp) => {
        if (cancelled) return
        if (cp?.status === 'awaiting_input' && cp.awaiting?.prompt) setAwaiting(cp.awaiting)
        else onUnavailableRef.current?.()
      })
      .catch(() => {
        if (!cancelled) onUnavailableRef.current?.()
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在 runId 变化时读一次
  }, [runId])

  const submit = useCallback(async (): Promise<void> => {
    const value = answer.trim()
    if (!value || busy) return
    setBusy(true)
    try {
      const res = await fetch(`/api/workflows/runs/${encodeURIComponent(runId)}/answer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answer: value }),
      })
      const json = (await res.json().catch(() => null)) as {
        success?: boolean
        error?: string
        code?: string
        budget?: unknown
      } | null
      if (!res.ok || !json?.success) {
        // 已知 code（预算 402 等）出本地化人话（lib/gateway-error-explain）
        toast.error(
          explainGatewayRejection(
            { status: res.status, code: json?.code, error: json?.error, data: json?.budget },
            t,
          ).text,
          6000,
        )
        return
      }
      setSent(true)
      setAnswer('')
      toast.info(t('已提交，流程接着跑…'), 4000)
      onAnswered?.()
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('提交答案失败'), 6000)
    } finally {
      setBusy(false)
    }
  }, [answer, busy, runId, toast, t, onAnswered])

  if (!awaiting) return null
  if (sent) {
    return (
      <div className="rd-awaiting" data-testid="run-awaiting-sent" role="status">
        <span className="rd-awaiting-prompt">{awaiting.prompt}</span>
        <span className="muted">{t('已提交，等待流程继续…')}</span>
      </div>
    )
  }

  const options = awaiting.options ?? []
  const placeholder = options.length > 0 ? t('其他（自己写）…') : t('输入答案后继续')
  return (
    <div className="rd-awaiting" data-testid="run-awaiting-answer">
      <div className="rd-awaiting-head">
        <span className="rd-awaiting-badge">{t('等待你的输入')}</span>
        {awaiting.deadlineAt && (
          <span className="rd-awaiting-deadline muted" data-testid="run-awaiting-deadline">
            {t('应答窗将于 {time} 关闭，过期自动结束', {
              time: formatDateTime(awaiting.deadlineAt),
            })}
          </span>
        )}
      </div>
      <div className="rd-awaiting-prompt">{awaiting.prompt}</div>
      <AnswerSuggestionChips
        suggestions={suggestions}
        active={answer.trim()}
        onPick={(text) => setAnswer(text)}
        disabled={busy}
        loading={suggestionsLoading}
        source={suggestionsSource}
      />
      <textarea
        className="input rd-awaiting-input"
        value={answer}
        placeholder={placeholder}
        rows={options.length > 0 ? 2 : 3}
        onChange={(e) => setAnswer(e.target.value)}
        onKeyDown={(e) => {
          // Ctrl/⌘+Enter 提交：纯 Enter 留给多行回答
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit()
        }}
        aria-label={awaiting.prompt}
        disabled={busy}
      />
      <div className="rd-awaiting-actions">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => void submit()}
          disabled={busy || !answer.trim()}
        >
          {t('继续运行')}
        </button>
        <span className="rd-awaiting-hint muted">{t('回答后流程会从这里接着跑。')}</span>
      </div>
    </div>
  )
}

export default RunAwaitingAnswer
