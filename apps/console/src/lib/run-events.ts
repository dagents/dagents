/**
 * run-events.ts —— 站外 run 事件出口（设置 → 通知 →「站外通知」）的数据层。
 *
 * 透传 gateway：
 *   - `GET /api/v1/run-events/config`：是否配置 / 目标 host / 是否签名 / 配置来源
 *     （db = 设置页保存的；env = 网关环境变量）。完整地址与密钥永不回浏览器。
 *   - `PUT /api/v1/run-events/config`：设置页保存（2026-12-26——此前出口只能在
 *     网关 .env 里配，桌面形态下用户碰不到那个文件）。`url` 空串 = 清除保存的
 *     配置；`secret` 省略 = 保持现有。
 *   - `POST /api/v1/run-events/test`：投一条 ping。
 *
 * 网关两头都没配置时 config 照常 200（configured=false），test 409。
 */
import { apiFetch } from '@/lib/api'

export interface RunEventsConfig {
  configured: boolean
  /** 只回 host——完整 URL 的路径段常被当凭证用，网关不外发。 */
  urlHost: string | null
  signed: boolean
  /** db = 设置页保存的；env = 网关环境变量；null = 未配置。 */
  source: 'db' | 'env' | null
}

export interface RunEventsConfigInput {
  /** 新地址；空串 = 清除保存的配置。 */
  url?: string | null
  /** 新签名密钥；省略 = 保持现有，空串 = 不签名。 */
  secret?: string | null
}

/** 读出口配置（未配置不是错误）。 */
export function fetchRunEventsConfig(): Promise<RunEventsConfig> {
  return apiFetch<RunEventsConfig>('/api/run-events/config')
}

/**
 * 保存出口配置，返回保存后的状态。地址不合法时网关回 400，抛 ApiError——
 * 消息形如 `save run events config failed (400): <原因>`。
 */
export function saveRunEventsConfig(input: RunEventsConfigInput): Promise<RunEventsConfig> {
  return apiFetch<RunEventsConfig>(
    '/api/run-events/config',
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
    'save run events config',
  )
}

/** 向配置的端点投一条测试事件；未配置（409）或投递失败（502）抛 ApiError。 */
export async function sendRunEventsTest(): Promise<void> {
  await apiFetch<{ delivered: boolean }>('/api/run-events/test', { method: 'POST' })
}

/**
 * 从 ApiError 里取出给用户看的原因（网关信封的 error 字段，如「地址必须以
 * http:// 或 https:// 开头」）；取不到时回落调用方给的默认文案。
 */
export function apiReason(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback
  const sep = err.message.indexOf('): ')
  return sep === -1 ? err.message : err.message.slice(sep + 3) || fallback
}
