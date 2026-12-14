'use client'

/**
 * useFlowTriggerIndicators —— 画布顶栏「定时 / Webhook」按钮的启用指示点
 * （2026-11 后台工作流）。
 *
 * 「这个流程有没有在后台自己跑？」是打开画布时最该一眼看到的事：任一启用中的
 * 调度 / 启用中的 Webhook → 对应按钮亮一个小点。数据是两个轻量 GET
 * （流程的调度清单 + 钩子），挂载时拉一次；对话框里增删改后调用方 bump `tick`
 * 重拉。没有批量端点，也不随 WS 帧重拉 —— 触发源配置只可能从本对话框改。
 * 失败静默按「无」处理（指示点是增强，不阻塞入口）。
 */

import { useEffect, useState } from 'react'
import { getWebhook, hasEnabledSchedule, listSchedules } from '@/lib/flow-triggers'

export interface FlowTriggerIndicators {
  /** 至少一条启用中的定时配置。 */
  schedule: boolean
  /** 入站 Webhook 已配置且启用。 */
  webhook: boolean
}

const NONE: FlowTriggerIndicators = { schedule: false, webhook: false }

export function useFlowTriggerIndicators(flowId: string, tick: number = 0): FlowTriggerIndicators {
  const [flags, setFlags] = useState<FlowTriggerIndicators>(NONE)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const [schedules, webhook] = await Promise.all([
        listSchedules(flowId).catch(() => null),
        getWebhook(flowId).catch(() => null),
      ])
      if (cancelled) return
      setFlags({
        schedule: schedules !== null && hasEnabledSchedule(schedules),
        webhook: webhook !== null && webhook.enabled,
      })
    })()
    return () => {
      cancelled = true
    }
  }, [flowId, tick])

  return flags
}
