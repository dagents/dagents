/**
 * Console BFF: GET /api/security/status —— 网关安全配置的两个布尔（薄代理，挑刺客户第 4 轮）。
 *
 * 透传 gateway `GET /api/v1/security/status` → `{ encryptionConfigured, authRequired }`。
 * 设置「密钥」页据此提示「API Key 以可逆编码存库」/「鉴权未开启」；读不到就什么都不说。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', '/api/v1/security/status')
