'use client'

/**
 * useRunEventNotifications —— 任何 run 的完成 / 失败 / 等待输入都走通知链
 * （案例盈利轮 R3「值守」）。
 *
 * 此前通知链挂在画布页，只订阅**正在旁观的那一个 run**：定时 / Webhook
 * 触发的运行没人打开画布就永远不会有桌面通知——「后台工作流」在没人盯着
 * 时其实是静默的。本 hook 挂在应用壳（挂一次），持有一条 WS 通配订阅
 * （`runId: '*'`），把所有 `run-updated` 帧交给 `notifyOnRunUpdated`
 * （终态 + 等待输入；superseded 过滤、跨标签页 claim、通知设置都在那里）。
 *
 * 只要应用开着——哪怕停在列表页、窗口在后台——任何运行出事都会说话。
 * 应用没开的时候靠网关的站外出口（DAGENTS_RUN_WEBHOOK_URL，见
 * gateway lib/run-events-webhook.ts）。
 */

import { useCallback, useEffect } from 'react'
import type { ConsoleWsFrame } from '@dagents/contracts'
import { WILDCARD_RUN_ID, subscribeRun, unsubscribeRun, useWsFrame } from './ws-client'
import { useTaskNotification } from './use-task-notification'

export function useRunEventNotifications(): void {
  const { notifyOnRunUpdated } = useTaskNotification()

  const handle = useCallback(
    (frame: ConsoleWsFrame): void => {
      if (frame.type !== 'run-updated') return
      notifyOnRunUpdated(frame)
    },
    [notifyOnRunUpdated],
  )

  // 帧监听（ws-client 按引用计数保活同一条 socket）
  useWsFrame(handle)

  // 通配订阅：任何 run 的 run-updated 帧都会送达
  useEffect(() => {
    subscribeRun(WILDCARD_RUN_ID)
    return () => unsubscribeRun(WILDCARD_RUN_ID)
  }, [])
}
