/**
 * run-events 路由 —— 站外 run 事件出口的状态面与自检（案例盈利轮 R3）。
 *
 * `GET /api/v1/run-events/config` —— 是否配置了 `DAGENTS_RUN_WEBHOOK_URL`、
 * 目标 host、是否带签名。只回 host：完整 URL 的路径段常被当凭证用，不回浏览器。
 * `POST /api/v1/run-events/test` —— 向配置的端点投一条 `ping` 事件，让用户
 * 在设置页当场验证链路（未配置 409，投递失败 502）。
 *
 * 投递内核与事件形状见 lib/run-events-webhook.ts。
 */
import { Hono } from 'hono'
import { createLogger } from '@dagents/shared'
import { fail, ok } from '../lib/http.js'
import { runEventsWebhookStatus, sendRunEventPing } from '../lib/run-events-webhook.js'

const log = createLogger({ svc: 'gateway:run-events' })

export const runEventsRoutes = new Hono()

runEventsRoutes.get('/config', (c) => ok(c, runEventsWebhookStatus()))

runEventsRoutes.post('/test', async (c) => {
  if (!runEventsWebhookStatus().configured) {
    return fail(c, 409, '未配置 DAGENTS_RUN_WEBHOOK_URL')
  }
  try {
    const delivered = await sendRunEventPing()
    return delivered ? ok(c, { delivered: true }) : fail(c, 502, '测试事件投递失败——查看网关日志')
  } catch (err) {
    log.warn('run event ping crashed', { error: String(err) })
    return fail(c, 502, '测试事件投递失败——查看网关日志')
  }
})
