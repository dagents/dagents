/**
 * Console BFF: /api/budget —— 全局花费上限的状态与保存（薄代理）。
 *
 * GET 读上限与今日 / 本月已花；PUT 是设置页「用量与成本」的保存入口。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', '/api/v1/budget')
export const PUT = gatewayProxy('PUT', '/api/v1/budget')
