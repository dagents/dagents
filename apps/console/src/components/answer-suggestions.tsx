'use client'

/**
 * AnswerSuggestions —— 挂起应答的可点选项 / 推荐回答（2026-12-29，用户反馈「等待你的输入
 * 这个弹窗为什么没有推荐的选项？用户很懒的尽量提供选项，再提供其他可输入的输入框」）。
 *
 * 两种来源，同一个长相：
 *   - 节点自带 options（选择型问题）→ 直接摆成卡片，不调模型；
 *   - 没有 options（一句话生成 / 工厂产出的节点多半如此，问题是一段自由文本）→
 *     `GET /runs/:runId/answer-suggestions` 按需生成几条**完整的、可直接提交**的回答
 *     （网关存进 checkpoint，之后走缓存）。
 * 点一张卡片 = 把它填进输入框（仍可改）；输入框始终在场，不想点就自己写。
 *
 * 现场页（run-awaiting-answer）与画布应答条（canvas-results-panel）共用。
 * 生成失败 / 旧网关 / 不在等输入 → 没有卡片，输入框照常（fail-open）。
 */
import { useEffect, useState } from 'react'
import { useI18n } from '@/i18n'
import { fetchAnswerSuggestions, type AnswerSuggestionSource } from '@/lib/runs'
import './answer-suggestions.css'

export interface UseAnswerSuggestionsResult {
  /** 摆成卡片的文字（options 或生成的推荐）；空 = 不摆。 */
  suggestions: string[]
  loading: boolean
  source: AnswerSuggestionSource | null
}

/**
 * 挂起载荷 → 卡片清单。节点自带 options 时立刻就是它们；已生成过的推荐（checkpoint
 * 里带着）也立刻给；其余在挂载时按需拉一次。`awaiting` 为 null = 不在等输入，什么都不做。
 */
export function useAnswerSuggestions(
  runId: string | null,
  awaiting: { options: string[]; suggestions?: string[] } | null,
): UseAnswerSuggestionsResult {
  const options = awaiting?.options ?? []
  const stored = awaiting?.suggestions ?? []
  const needFetch = !!runId && !!awaiting && options.length === 0 && stored.length === 0
  const [fetched, setFetched] = useState<{
    runId: string
    suggestions: string[]
    source: AnswerSuggestionSource
  } | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!needFetch) return
    const controller = new AbortController()
    setLoading(true)
    void fetchAnswerSuggestions(runId!, controller.signal)
      .then((res) => {
        if (res) setFetched({ runId: runId!, suggestions: res.suggestions, source: res.source })
      })
      .catch(() => {
        /* 中断 / 网络抖动：没有推荐而已，输入框照常 */
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在 runId / 载荷变化时拉一次
  }, [runId, needFetch])

  if (options.length > 0) return { suggestions: options, loading: false, source: 'options' }
  if (stored.length > 0) return { suggestions: stored, loading: false, source: 'cached' }
  if (fetched && fetched.runId === runId) {
    return { suggestions: fetched.suggestions, loading: false, source: fetched.source }
  }
  return { suggestions: [], loading, source: null }
}

export interface AnswerSuggestionChipsProps {
  suggestions: string[]
  /** 当前输入框里的值（与卡片一致 → 高亮）。 */
  active: string
  onPick: (text: string) => void
  disabled?: boolean
  /** 还在生成：出一行「正在准备…」，让人知道有东西要来。 */
  loading?: boolean
  source: AnswerSuggestionSource | null
}

export function AnswerSuggestionChips({
  suggestions,
  active,
  onPick,
  disabled,
  loading = false,
  source,
}: AnswerSuggestionChipsProps): React.ReactElement | null {
  const { t } = useI18n()
  if (suggestions.length === 0 && !loading) return null
  const isOptions = source === 'options'
  return (
    <div className="ans-suggestions" data-testid="answer-suggestions" data-source={source ?? ''}>
      <div className="ans-suggestions-head">
        <span className="ans-suggestions-label">{isOptions ? t('选项') : t('推荐回答')}</span>
        <span className="ans-suggestions-hint muted">
          {loading
            ? t('正在准备几个推荐回答…')
            : isOptions
              ? t('点一个填入，也可在下面自己写')
              : t('点一条填入，可再改')}
        </span>
      </div>
      {suggestions.length > 0 ? (
        <div className="ans-chips">
          {suggestions.map((text) => {
            const isActive = text === active
            return (
              <button
                key={text}
                type="button"
                className={`ans-chip${isActive ? ' active' : ''}`}
                aria-pressed={isActive}
                title={text}
                disabled={disabled}
                onClick={() => onPick(text)}
                data-testid="answer-suggestion"
              >
                <span className="ans-chip-dot" aria-hidden="true" />
                <span className="ans-chip-text">{text}</span>
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
