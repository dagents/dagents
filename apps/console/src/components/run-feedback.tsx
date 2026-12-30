'use client'

/**
 * RunFeedback —— 运行现场页的「对结果提意见」（2026-12-26，说需求 → 直接出结果
 * → 对结果提意见）。
 *
 * 此前对结果不满意只有两条路：回画布自己改节点（得先看懂那张图），或者原样再跑
 * 一遍（结果还是那样）。这里把「说一句哪里不对」变成：网关按意见修改**这个
 * 流程**（旧结构先存版本快照，可回滚）→ 用同一个输入 + 暖缓存重跑（没改的节点
 * 复用这次的结果，只有受意见影响的节点重新执行）→ 落到新运行的现场页，页头留
 * 一条「已按你的意见修改了流程：…」的交代。
 *
 * 三个如实分支：
 *   - 模型判断不用改 → 不起跑（暖缓存重跑只会原样再来一遍），请用户把意见说具体；
 *   - 修改失败（校验不过 / 模型挂了 / 流程太大）→ 流程一字不动，原因留在框下；
 *   - 改好了但起跑被运行门拒绝（预算 402…）→ 说清「流程已改好、只是没起来」，
 *     页头的「再跑一次」是暖缓存的，照样只重跑受影响的节点。
 */
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Icon } from '@/components/icon'
import { useI18n } from '@/i18n'
import { reviseFlow, ReviseError } from '@/lib/flow-revise'
import { runPageHref, saveReviseNote, startRun } from '@/lib/runs'
import { gatewayErrorText } from '@/lib/gateway-error-explain'
import { explainGenerateFailure, type GenerateFailure } from '@/lib/generate-failure-explain'
import { fetchModelReadiness } from '@/lib/use-model-readiness'
import './run-feedback.css'

type Phase = 'idle' | 'revising' | 'starting'

const FEEDBACK_MAX = 2000

export function RunFeedback({
  runId,
  flowId,
  input,
  directoryId,
  failed,
}: {
  runId: string
  flowId: string
  /** 与上一次相同的输入（重跑用）。 */
  input: string | null
  directoryId: string | null
  /** 这次运行没跑成——文案从「对结果提意见」换成「说说哪里不对」。 */
  failed: boolean
}): React.ReactElement {
  const router = useRouter()
  const { t } = useI18n()
  const [text, setText] = useState('')
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState<string | null>(null)
  /** 模型没答上来时的人话层（怎么办 + 去设置；2026-12-31 产品经理走查第 3 轮 P1）——
   *  与一句话生成共用 lib/generate-failure-explain；validation / too_large 另有文案。 */
  const [failure, setFailure] = useState<GenerateFailure | null>(null)
  const [unchanged, setUnchanged] = useState(false)
  const mounted = useRef(true)
  // 离开页面（跳到别的运行）后不再 setState
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const busy = phase !== 'idle'
  const canSubmit = text.trim().length > 0 && !busy

  const submit = async (): Promise<void> => {
    if (!canSubmit) return
    const feedback = text.trim()
    setPhase('revising')
    setError(null)
    setFailure(null)
    setUnchanged(false)
    try {
      const outcome = await reviseFlow(flowId, { feedback, basedOnRunId: runId })
      if (!mounted.current) return
      if (outcome.status === 'unchanged') {
        setUnchanged(true)
        setPhase('idle')
        return
      }
      setPhase('starting')
      try {
        const newRunId = await startRun(flowId, { input, directoryId, warmFromRunId: runId })
        saveReviseNote(newRunId, {
          fromRunId: runId,
          changes: outcome.changes,
          changedNodeIds: outcome.changedNodeIds,
        })
        router.push(runPageHref(newRunId))
      } catch (err) {
        if (!mounted.current) return
        setError(
          t('流程已按你的意见改好了，但没能起跑：{reason}', { reason: gatewayErrorText(err, t) }),
        )
        setPhase('idle')
      }
    } catch (err) {
      if (!mounted.current) return
      if (err instanceof ReviseError && err.kind === 'validation') {
        setError(
          t('改出来的流程没通过校验（已自动修复一轮）：{errors}', {
            errors: err.validationErrors.join('；') || err.reason,
          }),
        )
      } else {
        setError(
          t('没能按意见修改：{reason}', {
            reason:
              err instanceof ReviseError
                ? err.reason
                : err instanceof Error
                  ? err.message
                  : String(err),
          }),
        )
        // 模型这一跳没成（engine = 网关 502）：复用生成失败的人话层——「根本没模型」
        // 与「这次没答上来」分开说，前者给「去设置」；此前只有一段原文、没有去处
        if (err instanceof ReviseError && err.kind === 'engine') {
          const report = await fetchModelReadiness().catch(() => null)
          if (!mounted.current) return
          setFailure(
            explainGenerateFailure({
              status: err.status,
              body: { error: err.reason, stage: err.stage ?? 'llm' },
              readiness: report
                ? report.hasCli || report.hasProvider
                  ? 'ready'
                  : 'missing'
                : null,
              t,
            }),
          )
        }
      }
      setPhase('idle')
    }
  }

  return (
    <section className="rd-feedback" data-testid="run-feedback" aria-label={t('对结果提意见')}>
      <div className="rd-feedback-head">
        <Icon name="sparkles" className="ic-14" aria-hidden="true" />
        <span className="rd-feedback-title">
          {failed
            ? t('没跑成？说说哪里不对，我改了流程再跑一遍')
            : t('结果不满意？说一句，我改了流程再跑一遍')}
        </span>
      </div>
      <textarea
        className="rd-feedback-input"
        rows={2}
        maxLength={FEEDBACK_MAX}
        value={text}
        disabled={busy}
        placeholder={
          failed
            ? t('例如：第二步总失败，换一种做法')
            : t('例如：太长了，压到 500 字以内；再加一节「风险提示」')
        }
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            void submit()
          }
        }}
        data-testid="run-feedback-input"
      />
      {error ? (
        <div className="rd-feedback-error" role="alert" data-testid="run-feedback-error">
          {error}
        </div>
      ) : null}
      {failure?.hint ? (
        <div className="rd-feedback-note" role="status" data-testid="run-feedback-hint">
          {failure.hint}
        </div>
      ) : null}
      {failure?.action ? (
        <Link
          href={failure.action.href}
          className="btn btn-secondary btn-sm rd-feedback-action"
          data-testid="run-feedback-action"
        >
          {failure.action.label}
        </Link>
      ) : null}
      {unchanged ? (
        <div className="rd-feedback-note" role="status" data-testid="run-feedback-unchanged">
          {t(
            '看过意见后判断流程不用改。把意见说得更具体些（改哪一部分、改成什么样），或直接点「再跑一次」。',
          )}
        </div>
      ) : null}
      <div className="rd-feedback-foot">
        <span className="rd-feedback-hint">
          {t('只改受意见影响的节点，其余节点复用这次的结果；上一版可在画布的版本历史里回滚')}
        </span>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={!canSubmit}
          onClick={() => void submit()}
          data-testid="run-feedback-submit"
        >
          {busy
            ? phase === 'revising'
              ? t('正在按意见修改…')
              : t('改好了，正在起跑…')
            : t('按意见修改并重跑')}
        </button>
      </div>
    </section>
  )
}

export default RunFeedback
