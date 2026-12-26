/**
 * Console BFF: /api/run-events/config —— 站外 run 事件出口的状态与保存（薄代理）。
 *
 * GET 读状态；PUT 是设置页的保存入口（2026-12-26——此前出口只能改网关 .env）。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', '/api/v1/run-events/config')
export const PUT = gatewayProxy('PUT', '/api/v1/run-events/config')
