/**
 * Console BFF: GET /api/runs —— 跨 Flow 运行历史薄代理（全局运行页 `/runs`）。
 *
 * 透传 gateway `GET /api/v1/runs` 的全部查询串（limit / offset / status /
 * source / flowId —— 网关自己钳值与兜底，BFF 不改写）。会话头由
 * gatewayProxy 统一处理。无形状改写 —— 页面直接消费网关契约（信封
 * `{ success, data: RunItem[], offset, hasMore }`，data 是数组、分页信标在
 * 兄弟字段上）。
 *
 * 2026-11：从手写 fetch 改走 gatewayProxy —— 行为差异只在网关不可达时：
 * 此前 fetch 抛出变成 Next 的 500（且本端点被侧栏角标 / 运行页高频轮询），
 * 现在收敛成干净的 502 信封，客户端按普通 ApiError 处理。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', '/api/v1/runs')
