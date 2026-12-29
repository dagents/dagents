/**
 * auth-config.ts —— 启动期校验 GATEWAY_API_KEY（挑刺客户第 4 轮）。
 *
 * 鉴权只在 key ≥ 16 字符时才生效（auth.ts：短 key 一律当成「没配置」）。于是「设了但太短」
 * 是最坏的一档配置：用户以为上了锁，门其实开着，而且没有任何声音。这里在进程启动时把它
 * 判成配置错误——网关拒绝启动并说清怎么办，而不是静默敞着。
 */

export const GATEWAY_API_KEY_MIN_CHARS = 16

/** 设了但不足下限 → 返回一句「为什么 + 怎么办」；没设 / 显式空 / 合法 → null。 */
export function apiKeyMisconfiguration(env: NodeJS.ProcessEnv = process.env): string | null {
  const key = env.GATEWAY_API_KEY
  if (key === undefined || key.trim() === '') return null
  if (key.length >= GATEWAY_API_KEY_MIN_CHARS) return null
  return (
    `GATEWAY_API_KEY 已设置但只有 ${key.length} 个字符（要求至少 ${GATEWAY_API_KEY_MIN_CHARS}）——` +
    '鉴权会因此整体不生效（等于以为上了锁、门却开着），网关拒绝启动。' +
    '请换一个够长的 key（openssl rand -hex 32），或删掉这个变量明确表示本机模式不设鉴权。'
  )
}
