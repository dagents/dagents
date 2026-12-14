/**
 * run-triggers.ts —— 无人值守触发源（调度 / Webhook）起跑时的进程内信任凭据。
 *
 * 调度器与 Webhook 入口都经进程内 `app.request()` 走与手动运行**完全相同**的
 * 入口（`POST /workflows/:id/run?async=1`）：权限预检 / 运行前拓扑预检 /
 * 并发闸 / 审计零重复。触发源需要把自己的 `source` 标到 run 行上（运行页按
 * 来源筛选的依据），而 source 不该是外部调用方能随意写的标签——所以运行入口
 * 只在请求携带**本进程启动时随机生成的内部口令**时才采信触发源头。
 *
 * 口令只存在于本进程内存：调度器 / Webhook 路由自己拼请求时带上，外部请求
 * 无从得知。`GATEWAY_API_KEY` 配置时内部请求同样过鉴权中间件——调用方
 * 自带 bearer。
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'

export type TriggerSource = 'schedule' | 'webhook'

const TRIGGER_SECRET_HEADER = 'x-dagents-internal-trigger'
const TRIGGER_SOURCE_HEADER = 'x-dagents-run-source'

/** 本进程的内部触发口令（启动时铸造，重启即换）。 */
const INTERNAL_TRIGGER_SECRET: string = randomUUID()

/** 调度器 / Webhook 路由发起进程内起跑请求时附带的请求头。 */
export function internalTriggerHeaders(source: TriggerSource): Record<string, string> {
  return {
    [TRIGGER_SECRET_HEADER]: INTERNAL_TRIGGER_SECRET,
    [TRIGGER_SOURCE_HEADER]: source,
  }
}

/**
 * 运行入口侧：请求是否来自可信的内部触发源？是则返回触发源，否则 undefined
 * （按普通手动运行处理）。
 */
export function trustedRunSource(req: {
  header(name: string): string | undefined
}): TriggerSource | undefined {
  if (req.header(TRIGGER_SECRET_HEADER) !== INTERNAL_TRIGGER_SECRET) return undefined
  const source = req.header(TRIGGER_SOURCE_HEADER)
  return source === 'schedule' || source === 'webhook' ? source : undefined
}

/** 入站 webhook token → 库内存储的 sha-256（hex）。 */
export function hashWebhookToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** 铸造一个新的 webhook token：32 字节随机 → base64url（无填充，43 字符）。 */
export function generateWebhookToken(): string {
  return randomBytes(32).toString('base64url')
}
