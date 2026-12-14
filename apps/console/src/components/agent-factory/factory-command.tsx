'use client'

/**
 * FactoryCommand — 智能体工厂顶栏（指挥台）：任务一句话 + AI 点将 + 生成方案，
 * 常驻操作位（一屏直达，零步进）；生成中的进度文案与提示/错误条也在这里。
 * 纯渲染：状态与动作由 useAgentFactory 注入。
 */
import { useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import { useI18n } from '@/i18n'
import { EXAMPLE_TASKS, SQUAD_PRESETS, type SquadPreset } from '@/lib/agent-factory-plan'

/** 进度文案步进间隔（ms）。 */
const STEP_INTERVAL_MS = 2600

/** 点将 / 生成期间的进度文案（i18n 键，渲染处 t()）。 */
const SUGGEST_STEPS = [
  '正在盘点候选名单…',
  '正在为任务点将…',
  '点将仍在进行，CLI 实跑可能需要几十秒…',
]
const GEN_STEPS = [
  '正在理解任务与圈选名单…',
  '正在设计分工与协作策略…',
  '正在编译工作流拓扑…',
  '仍在生成，CLI 实跑可能需要 1-3 分钟…',
]

/**
 * 进度文案步进器：active 期间从第 0 步起每 STEP_INTERVAL_MS 前进一步
 * （封顶末步），inactive 时停表。
 */
function useProgressStep(active: boolean, stepCount: number): number {
  const [step, setStep] = useState(0)
  useEffect(() => {
    if (!active) return
    setStep(0)
    const timer = window.setInterval(
      () => setStep((i) => Math.min(i + 1, stepCount - 1)),
      STEP_INTERVAL_MS,
    )
    return () => window.clearInterval(timer)
  }, [active, stepCount])
  return step
}

export interface FactoryCommandProps {
  task: string
  onTaskChange: (value: string) => void
  pickedCount: number
  busy: boolean
  suggesting: boolean
  composing: boolean
  creating: boolean
  canCompose: boolean
  note: string | null
  error: string | null
  onSuggest: () => void
  onShuffle: () => void
  onApplyPreset: (preset: SquadPreset) => void
  onCompose: () => void
}

export function FactoryCommand({
  task,
  onTaskChange,
  pickedCount,
  busy,
  suggesting,
  composing,
  creating,
  canCompose,
  note,
  error,
  onSuggest,
  onShuffle,
  onApplyPreset,
  onCompose,
}: FactoryCommandProps): React.ReactElement {
  const { t } = useI18n()
  const suggestStep = useProgressStep(suggesting, SUGGEST_STEPS.length)
  const genStep = useProgressStep(composing, GEN_STEPS.length)

  // ── 顶栏：标题 + 任务 + 常驻操作（一屏直达，零步进）──
  return (
    <section className="af-command" aria-label={t('任务与点将')}>
      <div className="af-command-head">
        <div className="af-command-brand">
          <span className="af-hero-icon">
            <Icon name="lab" />
          </span>
          <div>
            <h1 className="af-hero-title">{t('智能体工厂')}</h1>
            <p className="af-hero-sub">
              {t('说清任务点将组班子，方案右侧即出——全程一屏，无需来回翻页')}
            </p>
          </div>
        </div>
        <div className="af-command-quick">
          <button
            type="button"
            className="btn btn-secondary af-btn-sm"
            disabled={busy}
            onClick={onShuffle}
            title={t('从全库随机补员')}
          >
            🎲 {t('随便点将')}
          </button>
          {SQUAD_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className="af-chip"
              disabled={busy}
              onClick={() => onApplyPreset(p)}
              title={t('一键套用阵容')}
            >
              {p.emoji} {t(p.label)}
            </button>
          ))}
        </div>
      </div>
      <div className="af-command-row">
        <textarea
          className="textarea af-task"
          value={task}
          onChange={(e) => onTaskChange(e.target.value)}
          placeholder={t('一句话描述任务：目标是什么、要哪些方面的工作（调研 / 文案 / 审查…）')}
          rows={2}
          maxLength={2000}
          disabled={busy}
        />
        <div className="af-command-actions">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={suggesting || !task.trim() || composing || creating}
            title={task.trim() ? t('按任务从全库点一批干将') : t('先写任务再点将')}
            onClick={onSuggest}
          >
            {suggesting ? (
              <>
                <span className="btn-spinner" aria-hidden="true" />
                {t('点将中…')}
              </>
            ) : (
              <>
                <Icon name="sparkles" />
                {t('AI 点将')}
              </>
            )}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canCompose}
            title={
              task.trim() && pickedCount > 0
                ? t('生成协作方案')
                : task.trim()
                  ? t('先在左侧圈选或点将')
                  : t('先写任务再点将')
            }
            onClick={onCompose}
          >
            {composing ? (
              <>
                <span className="btn-spinner" aria-hidden="true" />
                {t('设计中…')}
              </>
            ) : (
              t('生成协作方案 · {n} 员', { n: pickedCount })
            )}
          </button>
        </div>
      </div>
      {!task ? (
        <div className="af-example-row">
          <span className="af-preset-label">{t('试试这些')}</span>
          {/* 所见即所得：点示例填进任务框的就是 chip 上显示的这句（含译文）。 */}
          {EXAMPLE_TASKS.map((ex) => (
            <button
              key={ex}
              type="button"
              className="af-chip"
              disabled={busy}
              onClick={() => onTaskChange(t(ex))}
            >
              {t(ex)}
            </button>
          ))}
        </div>
      ) : null}
      {suggesting || composing ? (
        <div className="genflow-progress" role="status" aria-live="polite">
          <span className="genflow-dot" aria-hidden="true" />
          <span>{suggesting ? t(SUGGEST_STEPS[suggestStep]) : t(GEN_STEPS[genStep])}</span>
        </div>
      ) : null}
      {note ? (
        <div className="af-note af-note-ok" role="status">
          {note}
        </div>
      ) : null}
      {error ? (
        <div className="af-error" role="alert">
          {error}
        </div>
      ) : null}
    </section>
  )
}
