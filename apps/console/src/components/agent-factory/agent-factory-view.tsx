'use client'

/**
 * AgentFactoryView — 智能体工厂（docs/agent-factory.md）的组合根。
 *
 * 单屏高密度「指挥台」布局（零步进，一切直达）：
 *   顶栏（FactoryCommand）—— 任务一句话 + AI 点将 + 生成方案，常驻操作位；
 *   左栏（FactoryRoster + FactoryPool）—— 已点阵容（理由随行，紧凑行）+
 *            名单池（搜索 / 部门下拉 / 双源，密排行，加人即点）；
 *   右栏（FactoryPlan）—— 协作方案（策略 / 阶段 / 并行 / 验收 + 优化建议 +
 *            反馈修订 + 落库）。
 *
 * 状态与动作全部在 useAgentFactory（阵容记忆 localStorage；AI 点将 / 协作
 * 方案经 BFF → gateway routes/agent-factory.ts；落库走标准 POST /api/workflows）。
 * 本文件只做编排：哪个面板拿哪些状态、三块怎么摆。
 */
import { useI18n } from '@/i18n'
import { FactoryCommand } from './factory-command'
import { FactoryRoster } from './factory-roster'
import { FactoryPool } from './factory-pool'
import { FactoryPlan } from './factory-plan'
import { useAgentFactory } from './use-agent-factory'
import './agent-factory.css'
// flows.css 提供 .genflow-progress/.genflow-dot/.btn-spinner（生成中进度原语）；
// 均为生成对话框专属类名，无页面级副作用（与 generate-flow-dialog 同借用方式）。
import '@/styles/flows.css'

export function AgentFactoryView(): React.ReactElement {
  const { t } = useI18n()
  const factory = useAgentFactory()

  return (
    <div className="af-page">
      <FactoryCommand
        task={factory.task}
        onTaskChange={factory.setTask}
        pickedCount={factory.picked.size}
        busy={factory.busy}
        suggesting={factory.suggesting}
        composing={factory.composing}
        creating={factory.creating}
        canCompose={factory.canCompose}
        note={factory.note}
        error={factory.error}
        onSuggest={() => void factory.handleSuggest()}
        onShuffle={factory.handleShuffle}
        onApplyPreset={factory.applyPreset}
        onCompose={() => void factory.runCompose('fresh')}
      />

      {factory.loadError ? (
        <div className="af-error" role="alert">
          {factory.loadError}
        </div>
      ) : null}

      {/* ── 双栏：左 阵容+名单池 · 右 方案（同屏并列）── */}
      <div className="af-cols">
        {/* 左：阵容与名单池 */}
        <section className="af-card af-side" aria-label={t('圈选智能体')}>
          <FactoryRoster
            picked={factory.pickedList}
            suggestReasons={factory.suggestReasons}
            busy={factory.busy}
            onRemove={factory.togglePick}
            onClear={factory.clearRoster}
          />
          <FactoryPool
            library={factory.library}
            agents={factory.agentsList}
            loadError={factory.loadError}
            picked={factory.picked}
            busy={factory.busy}
            onTogglePick={factory.togglePick}
          />
        </section>

        <FactoryPlan
          result={factory.result}
          round={factory.round}
          feedback={factory.feedback}
          onFeedbackChange={factory.setFeedback}
          busy={factory.busy}
          composing={factory.composing}
          creating={factory.creating}
          canOptimize={factory.canOptimize}
          onOptimize={() => void factory.runCompose('optimize')}
          onCreate={() => void factory.createWorkflow()}
        />
      </div>
    </div>
  )
}
