'use client'

/**
 * CanvasTriggerButtons —— 画布顶栏的「定时 / Webhook」两个后台触发入口
 * （2026-11 后台工作流）。
 *
 * 两个人值守触发源各一个按钮 + 一个对话框（schedule-dialog / webhook-dialog）。
 * 按钮上有启用指示点：该流程存在启用中的调度 / Webhook 时亮 ——
 * useFlowTriggerIndicators 挂载时两个轻量 GET，对话框里增删改后 `onChanged`
 * bump 重拉。
 *
 * 独立成组件而不是摊进 canvas-kit-page 的 renderHeader：那是个 1400 行的
 * useCallback（deps 数组手维护），两个对话框的开合态 / 指示点 / 变更回调都
 * 收在这里，宿主只需渲染一行。
 */

import { useCallback, useState } from 'react'
import { ScheduleDialog } from '@/components/canvas/schedule-dialog'
import { WebhookDialog } from '@/components/canvas/webhook-dialog'
import { useI18n } from '@/i18n'
import { useFlowTriggerIndicators } from '@/lib/use-flow-trigger-indicators'
import './canvas-trigger-buttons.css'

export function CanvasTriggerButtons({
  flowId,
  flowName,
  initialDialog = null,
}: {
  flowId: string
  flowName: string
  /** ?dialog=schedule|webhook：挂载即打开那个对话框（首页卡片「上次没起来」的深链）。 */
  initialDialog?: 'schedule' | 'webhook' | null
}): React.ReactElement {
  const { t } = useI18n()
  const [scheduleOpen, setScheduleOpen] = useState(initialDialog === 'schedule')
  const [webhookOpen, setWebhookOpen] = useState(initialDialog === 'webhook')
  const [tick, setTick] = useState(0)
  const flags = useFlowTriggerIndicators(flowId, tick)
  const bump = useCallback((): void => setTick((n) => n + 1), [])

  return (
    <>
      <button
        type="button"
        className="canvas-save-tpl-btn canvas-trigger-btn"
        data-testid="canvas-schedule-btn"
        aria-haspopup="dialog"
        title={flags.schedule ? t('有启用中的定时配置') : t('配置 cron 定时在后台起跑')}
        onClick={() => setScheduleOpen(true)}
      >
        {flags.schedule ? <span className="canvas-trigger-dot" aria-hidden="true" /> : null}
        {t('定时')}
      </button>
      <button
        type="button"
        className="canvas-save-tpl-btn canvas-trigger-btn"
        data-testid="canvas-webhook-btn"
        aria-haspopup="dialog"
        title={flags.webhook ? t('Webhook 已启用') : t('配置入站 Webhook 地址')}
        onClick={() => setWebhookOpen(true)}
      >
        {flags.webhook ? <span className="canvas-trigger-dot" aria-hidden="true" /> : null}
        {t('Webhook')}
      </button>

      <ScheduleDialog
        open={scheduleOpen}
        onClose={() => setScheduleOpen(false)}
        flowId={flowId}
        flowName={flowName}
        onChanged={bump}
      />
      <WebhookDialog
        open={webhookOpen}
        onClose={() => setWebhookOpen(false)}
        flowId={flowId}
        flowName={flowName}
        onChanged={bump}
      />
    </>
  )
}
