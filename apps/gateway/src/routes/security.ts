/**
 * security.ts —— 安全配置状态（只读、两个布尔；挑刺客户第 4 轮）。
 *
 *   GET /api/v1/security/status → { encryptionConfigured, authRequired }
 *
 * 给设置页「密钥」用：ENCRYPTION_KEY 没配时新存的 API Key 只是 Base64 可逆编码（README 写了，
 * 但用户贴 key 的那个界面一个字没提）；鉴权未开启在本机模式是正常的，但要让人知道。
 * 只回布尔，不回任何密钥信息。
 */
import { Hono } from 'hono'
import { encryptionConfigured } from '../crypto.js'
import { requireAuth } from '../auth.js'
import { ok } from '../lib/http.js'

export const securityRoutes = new Hono()

securityRoutes.get('/status', (c) =>
  ok(c, { encryptionConfigured: encryptionConfigured(), authRequired: requireAuth() }),
)
