/**
 * Console BFF: POST /api/schedules/preview —— cron 表达式的即时预览
 * （画布「定时」对话框输入框的在线反馈，2026-11）。
 *
 * 透传 gateway `POST /api/v1/schedules/preview` body `{ cron, timezone? }` →
 * `{ valid, next: string[], error }`。非法 cron 网关回 HTTP 200 + `valid:false`
 * （带可读 `error`）—— 预览是校验面不是失败面，对话框据此内联报错。
 * 静态段 `preview` 优先于同级的 `[id]` 动态段（与网关挂载结构一致）。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const POST = gatewayProxy('POST', '/api/v1/schedules/preview')
