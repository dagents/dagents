/**
 * Console BFF: GET/POST /api/workflows/:id/schedules —— 流程级定时触发
 * （画布「定时」对话框，2026-11 后台工作流）。
 *
 *   GET  → gateway `GET /api/v1/workflows/:id/schedules` → `{ schedules }`
 *   POST → gateway `POST /api/v1/workflows/:id/schedules` → 201 `{ schedule }`
 *
 * 薄代理：校验（cron / 时区 / 20 条上限）与 nextRunAt 游标重算全在网关，
 * 400 的 `error` + `detail` 原样透传给对话框内联展示。路径段经 encodeURIComponent
 * （网关自己还会过 UUID 正则，这里只防路径注入）。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', async (req, { params }) => {
  const { id } = await params
  void req
  return `/api/v1/workflows/${encodeURIComponent(id)}/schedules`
})

export const POST = gatewayProxy('POST', async (req, { params }) => {
  const { id } = await params
  void req
  return `/api/v1/workflows/${encodeURIComponent(id)}/schedules`
})
