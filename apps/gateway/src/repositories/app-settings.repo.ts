/**
 * app-settings.repo.ts —— `app_settings` 表的数据访问层（应用级键值设置）。
 *
 * 设置分两半存：`value`（非敏感，JSONB）与 `secret`（整体加密后的一行）。
 * 带密钥的配置（如站外通知的地址 + 签名密钥）把整份配置放进 `secret`，
 * `value` 只留「有没有配」这类可以给浏览器看的元信息——完整地址与密钥永不回传。
 * 写是整行 upsert：`secret` 传 null 即清除。
 *
 * 现有键（单处登记，避免拼写漂移）：
 *  - `run_events_webhook`：站外 run 事件出口（lib/run-events-webhook.ts）
 *  - `budget`：全局花费预算（lib/run-budget.ts）
 */
import { runQuery } from '@dagents/db'
import { decryptSecret, encodeSecret } from '../crypto.js'

export const SETTING_KEYS = {
  runEventsWebhook: 'run_events_webhook',
  budget: 'budget',
} as const

export type SettingKey = (typeof SETTING_KEYS)[keyof typeof SETTING_KEYS]

interface AppSettingRow {
  key: string
  value: unknown
  secret: string | null
  updated_at: Date
}

export interface AppSetting<T = unknown> {
  value: T
  /** 解密后的密钥部分；未设置或未配置密钥时为 null。 */
  secret: string | null
  updatedAt: Date
}

/** 读一条设置；不存在返回 null。密钥部分已解密。 */
export async function getSetting<T = unknown>(key: SettingKey): Promise<AppSetting<T> | null> {
  const { records } = await runQuery<AppSettingRow>(
    `SELECT key, value, secret, updated_at FROM app_settings WHERE key = $1`,
    [key],
  )
  const row = records[0]
  if (!row) return null
  return {
    value: row.value as T,
    secret: row.secret == null ? null : decryptSecret(row.secret),
    updatedAt: row.updated_at,
  }
}

/**
 * 整行 upsert。`secret` 传 null 表示这一行没有密钥部分（覆盖时同时清除旧值）；
 * `secret !== null` 时走加密存储。
 */
export async function setSetting(
  key: SettingKey,
  value: unknown,
  secret: string | null,
): Promise<void> {
  await runQuery(
    `INSERT INTO app_settings (key, value, secret, created_at, updated_at)
     VALUES ($1, $2::jsonb, $3, NOW(), NOW())
     ON CONFLICT (key) DO UPDATE SET
       value = EXCLUDED.value,
       secret = EXCLUDED.secret,
       updated_at = NOW()`,
    [key, JSON.stringify(value ?? {}), secret === null ? null : encodeSecret(secret)],
  )
}

export async function deleteSetting(key: SettingKey): Promise<void> {
  await runQuery(`DELETE FROM app_settings WHERE key = $1`, [key])
}
