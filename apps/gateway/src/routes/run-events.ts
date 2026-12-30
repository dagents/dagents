/**
 * run-events 路由 —— 站外 run 事件出口的配置面与自检（案例盈利轮 R3）。
 *
 * `GET /api/v1/run-events/config` —— 是否配置、目标 host、是否带签名、配置来自
 * 哪里（设置页保存的 / 环境变量）。只回 host：完整 URL 的路径段常被当凭证用，
 * 不回浏览器；签名密钥同理。
 * `PUT /api/v1/run-events/config` —— 设置页保存（2026-12-26）。此前出口只能在
 * 网关 .env 里配、改完要重启，桌面形态下用户碰不到那个文件。
 * `POST /api/v1/run-events/test` —— 向配置的端点投一条 `ping` 事件，让用户
 * 在设置页当场验证链路（未配置 409，投递失败 502）。
 *
 * 投递内核与事件形状见 lib/run-events-webhook.ts。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { createLogger } from '@dagents/shared'
import { fail, ok } from '../lib/http.js'
import { recordAudit } from '../audit.js'
import {
  InvalidRunEventsConfigError,
  runEventsWebhookStatus,
  saveRunEventsWebhookConfig,
  sendRunEventPing,
} from '../lib/run-events-webhook.js'

const log = createLogger({ svc: 'gateway:run-events' })

export const runEventsRoutes = new Hono()

/** 长度上限在此粗拦，语义校验（http(s)、与密钥的组合）在 lib。 */
const configBody = z.object({
  url: z.string().max(4096).nullable().optional(),
  secret: z.string().max(1024).nullable().optional(),
})

runEventsRoutes.get('/config', async (c) => {
  try {
    return ok(c, await runEventsWebhookStatus())
  } catch (err) {
    log.error('run events config read failed', { error: String(err) })
    return fail(c, 500, '读取站外通知配置失败')
  }
})

runEventsRoutes.put('/config', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid json body')
  }
  const parsed = configBody.safeParse(body)
  if (!parsed.success) return fail(c, 400, 'invalid body')
  try {
    const status = await saveRunEventsWebhookConfig(parsed.data)
    // 审计（挑刺客户第 4 轮）：这是带签名密钥的外发数据通道——改了地址 / 密钥要留痕
    //（status 只有 urlHost + signed + source，完整地址与密钥永不进审计）
    await recordAudit(c, {
      action: 'app_settings.run_events_update',
      target: { type: 'app_settings', id: 'run-events' },
      detail: { configured: status.configured, urlHost: status.urlHost ?? null, signed: status.signed },
    })
    return ok(c, status)
  } catch (err) {
    if (err instanceof InvalidRunEventsConfigError) return fail(c, 400, err.message)
    log.error('run events config save failed', { error: String(err) })
    return fail(c, 500, '保存站外通知配置失败')
  }
})

runEventsRoutes.post('/test', async (c) => {
  let configured: boolean
  try {
    configured = (await runEventsWebhookStatus()).configured
  } catch (err) {
    log.error('run events config read failed', { error: String(err) })
    return fail(c, 500, '读取站外通知配置失败')
  }
  if (!configured) {
    return fail(c, 409, '尚未配置站外通知地址')
  }
  try {
    const delivered = await sendRunEventPing()
    return delivered ? ok(c, { delivered: true }) : fail(c, 502, '测试事件投递失败——查看网关日志')
  } catch (err) {
    log.warn('run event ping crashed', { error: String(err) })
    return fail(c, 502, '测试事件投递失败——查看网关日志')
  }
})
