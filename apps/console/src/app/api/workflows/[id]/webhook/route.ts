/**
 * Console BFF: GET/PUT/DELETE /api/workflows/:id/webhook —— 入站 Webhook 触发
 * （每流程至多一个，画布「Webhook」对话框，2026-11 后台工作流）。
 *
 *   GET    → gateway `GET /api/v1/workflows/:id/webhook` → `{ webhook | null }`
 *   PUT    → gateway `PUT /api/v1/workflows/:id/webhook` body
 *            `{ enabled, directoryId?, rotate? }` → `{ webhook }`
 *   DELETE → gateway `DELETE /api/v1/workflows/:id/webhook`（未配置时 404）
 *
 * 管理面走这里；**入站触发面不走 console** —— 外部系统直接打网关
 * `POST <gateway>/api/v1/hooks/<token>`（token 即凭证，公开路径）。token 明文
 * 只在首次配置 / `rotate:true` 的 PUT 回包里出现一次，BFF 原样透传不落日志。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', async (req, { params }) => {
  const { id } = await params
  void req
  return `/api/v1/workflows/${encodeURIComponent(id)}/webhook`
})

export const PUT = gatewayProxy('PUT', async (req, { params }) => {
  const { id } = await params
  void req
  return `/api/v1/workflows/${encodeURIComponent(id)}/webhook`
})

export const DELETE = gatewayProxy('DELETE', async (req, { params }) => {
  const { id } = await params
  void req
  return `/api/v1/workflows/${encodeURIComponent(id)}/webhook`
})
