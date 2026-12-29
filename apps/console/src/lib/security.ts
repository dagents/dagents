/**
 * security.ts —— 网关安全配置状态（挑刺客户第 4 轮）：密钥页的提示据此出，不靠猜。
 * 网关 `GET /api/v1/security/status` 只回两个布尔，不带任何密钥信息。
 */

export interface SecurityStatus {
  /** ENCRYPTION_KEY 已配置：新建 / 更新的密钥走 AES-256-GCM；否则只是 Base64 可逆编码。 */
  encryptionConfigured: boolean
  /** GATEWAY_API_KEY 生效（≥16 字符）：非公开路由要 bearer。本机模式缺省为 false。 */
  authRequired: boolean
}

export async function fetchSecurityStatus(): Promise<SecurityStatus> {
  return apiFetch<SecurityStatus>('/api/security/status', undefined, 'security status')
}

import { apiFetch } from '@/lib/api'
