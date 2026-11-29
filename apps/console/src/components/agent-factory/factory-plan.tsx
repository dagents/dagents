'use client'

/**
 * FactoryPlan — 右栏：协作方案（策略 / 阶段 / 并行分组 / 人工验收 + 优化建议
 * + 反馈修订 + 落库）。方案未生成时是空态引导。纯渲染：结果与动作由
 * useAgentFactory 注入。
 */
import { useMemo } from 'react'
import { Icon } from '@/components/icon'
import { useI18n } from '@/i18n'
import type { ComposeResponse } from '@/lib/agent-factory'

export interface FactoryPlanProps {
  result: ComposeResponse | null
  /** 优化轮次（0 = 初版）。 */
  round: number
  feedback: string
  onFeedbackChange: (value: string) => void
  busy: boolean
  composing: boolean
  creating: boolean
  canOptimize: boolean
  onOptimize: () => void
  onCreate: () => void
}

export function FactoryPlan({
  result,
  round,
  feedback,
  onFeedbackChange,
  busy,
  composing,
  creating,
  canOptimize,
  onOptimize,
  onCreate,
}: FactoryPlanProps): React.ReactElement {
  const { t } = useI18n()

  const memberByKey = useMemo(() => {
    const map = new Map<string, ComposeResponse['members'][number]>()
    result?.members.forEach((m) => map.set(m.key, m))
    return map
  }, [result])

  /** 相邻同 parallelGroup 的并行组规模（渲染「并行 ×N」角标）。 */
  const parallelSizes = useMemo(() => {
    if (!result) return new Map<number, number>()
    const sizes = new Map<number, number>()
    for (const s of result.plan.stages) {
      if (s.parallelGroup != null) sizes.set(s.parallelGroup, (sizes.get(s.parallelGroup) ?? 0) + 1)
    }
    return sizes
  }, [result])

  // 右栏：协作方案（与阵容同屏，生成即见）
  return (
    <section className="af-card af-plan" aria-label={t('协作方案')}>
      {result ? (
        <>
          <div className="af-card-head">
            <h2 className="af-side-title">{t('协作方案')}</h2>
            <span className="af-plan-meta">
              {round > 0 ? t('第 {n} 轮优化', { n: round }) : t('初版')}
              {' · '}
              {t('{n} 名成员 · {m} 个阶段', {
                n: result.members.length,
                m: result.plan.stages.length,
              })}
            </span>
          </div>

          <h3 className="af-plan-title">{result.plan.title}</h3>
          <p className="af-plan-strategy">{result.plan.strategy}</p>

          {result.unusedAgents.length > 0 ? (
            <div className="af-note af-note-warn" role="status">
              {t('方案未用到：{names}（可优化时点名安排，或从圈选中移除）', {
                names: result.unusedAgents.map((u) => u.name).join('、'),
              })}
            </div>
          ) : null}

          {result.warnings.length > 0 ? (
            <div className="af-note af-note-info" role="status">
              {result.warnings.map((w, i) => (
                <div key={i}>{w.message}</div>
              ))}
            </div>
          ) : null}

          <ol className="af-stages">
            {result.plan.stages.map((s, i) => {
              const m = memberByKey.get(s.agentKey)
              const pSize = s.parallelGroup != null ? (parallelSizes.get(s.parallelGroup) ?? 1) : 1
              return (
                <li key={`${s.agentKey}-${i}`} className="af-stage">
                  <span className="af-stage-idx">{i + 1}</span>
                  <div className="af-stage-body">
                    <div className="af-stage-head">
                      <span className="af-stage-label">{s.label}</span>
                      <span className="af-stage-member">
                        <span className="af-basket-emoji">{m?.emoji ?? '🤖'}</span>
                        {m?.name ?? s.agentKey}
                        {m && !m.enabledBefore ? (
                          <span className="af-stage-new">{t('新启用')}</span>
                        ) : null}
                      </span>
                      {pSize > 1 ? (
                        <span className="af-stage-parallel">{t('并行 ×{n}', { n: pSize })}</span>
                      ) : null}
                    </div>
                    <div className="af-stage-role">{s.role}</div>
                    <div className="af-stage-task">{s.task}</div>
                  </div>
                </li>
              )
            })}
            {result.plan.reviewGate ? (
              <li className="af-stage af-stage-gate">
                <span className="af-stage-idx">
                  <Icon name="user" />
                </span>
                <div className="af-stage-body">
                  <div className="af-stage-head">
                    <span className="af-stage-label">{t('人工验收')}</span>
                  </div>
                  <div className="af-stage-role">{result.plan.reviewGate.question}</div>
                </div>
              </li>
            ) : null}
          </ol>

          {/* 优化建议：点击直接填入反馈框 */}
          {result.plan.optimizations.length > 0 ? (
            <div className="af-opts">
              <div className="af-opts-label">{t('系统优化建议（点击采纳）')}</div>
              <div className="af-opts-list">
                {result.plan.optimizations.map((o, i) => (
                  <button
                    key={i}
                    type="button"
                    className="af-opt-chip"
                    onClick={() => onFeedbackChange(o)}
                    disabled={busy}
                    title={t('填入优化反馈')}
                  >
                    <Icon name="sparkles" />
                    {o}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* 反馈修订（不断优化） */}
          <div className="af-feedback">
            <textarea
              className="textarea af-feedback-input"
              value={feedback}
              onChange={(e) => onFeedbackChange(e.target.value)}
              placeholder={t('优化意见，例如：让「Writer」也参与最后复审；前两步可以并行…')}
              rows={2}
              maxLength={1000}
              disabled={busy}
            />
            <div className="af-feedback-row">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={!canOptimize}
                onClick={onOptimize}
              >
                {composing ? t('优化中…') : t('按反馈优化方案')}
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={onCreate}>
                {creating ? (
                  <>
                    <span className="btn-spinner" aria-hidden="true" />
                    {t('创建中…')}
                  </>
                ) : (
                  t('创建专属工作流')
                )}
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="af-plan-empty">
          <Icon name="sparkles" />
          <p>
            {t(
              '点将后点「生成协作方案」，方案在这里即时呈现——分工、并行与验收一屏可见，可反复优化',
            )}
          </p>
        </div>
      )}
    </section>
  )
}
