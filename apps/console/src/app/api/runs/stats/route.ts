/**
 * Console BFF: GET /api/runs/stats —— 全局 run 活动水位薄代理（2026-11）。
 *
 * 透传 gateway `GET /api/v1/runs/stats` → `{ active, awaiting }`（进行中 /
 * 待输入，排除试运行）。侧栏「进行中」角标与运行页分组计数的唯一数据源，
 * 经 lib/use-run-activity 的页面级单例 10s 轮询。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', '/api/v1/runs/stats')
