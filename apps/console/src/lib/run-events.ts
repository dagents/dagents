/**
 * run-events.ts —— 站外 run 事件出口（设置 → 通知 →「站外通知」）的数据层。
 *
 * 透传 gateway `GET /api/v1/run-events/config`（是否配置 / 目标 host / 是否
 * 签名）与 `POST /api/v1/run-events/test`（投一条 ping）。网关未配置
 * `DAGENTS_RUN_WEBHOOK_URL` 时 config 照常 200（configured=false），test 409。
 */
import { apiFetch } from '@/lib/api'

export interface RunEventsConfig {
  configured: boolean
  /** 只回 host——完整 URL 的路径段常被当凭证用，网关不外发。 */
  urlHost: string | null
  signed: boolean
}

/** 读出口配置（未配置不是错误）。 */
export function fetchRunEventsConfig(): Promise<RunEventsConfig> {
  return apiFetch<RunEventsConfig>('/api/run-events/config')
}

/** 向配置的端点投一条测试事件；未配置（409）或投递失败（502）抛 ApiError。 */
export async function sendRunEventsTest(): Promise<void> {
  await apiFetch<{ delivered: boolean }>('/api/run-events/test', { method: 'POST' })
}
