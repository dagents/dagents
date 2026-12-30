/**
 * Console BFF: PATCH/DELETE /api/schedules/:id —— 定时触发的改与删
 * （画布「定时」对话框，2026-11 后台工作流）。
 *
 *   PATCH  → gateway `PATCH /api/v1/schedules/:id`（任意字段子集：cron / name /
 *            timezone / input / directoryId / enabled）→ `{ schedule }`
 *   DELETE → gateway `DELETE /api/v1/schedules/:id` → `{ id, deleted }`
 *
 * 薄代理：停用即清游标（nextRunAt → null）等语义全在网关；404（调度不存在）
 * 与 400 原样透传。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const PATCH = gatewayProxy('PATCH', async (req, { params }) => {
  const { id } = await params
  void req
  return `/api/v1/schedules/${encodeURIComponent(id)}`
})

export const DELETE = gatewayProxy('DELETE', async (req, { params }) => {
  const { id } = await params
  void req
  return `/api/v1/schedules/${encodeURIComponent(id)}`
})
