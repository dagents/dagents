/**
 * `app_settings`（2026-12-26）：应用级键值设置的读写与密钥落库。
 *
 * 打真库 dagents_gw_test（globalSetup 供给），自插自清。钉住三件事：value 与
 * secret 整行往返一致；库里的 secret 列不是明文（配了 ENCRYPTION_KEY 是
 * `enc:v1:`，没配是 Base64——两种都不得等于原文）；覆盖写时 secret 传 null
 * 会清掉旧密钥，而不是把上一版的密钥留在行里。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { AppDataSource, runQuery } from '@dagents/db'
import { encryptionConfigured } from '../crypto.js'
import { deleteSetting, getSetting, setSetting } from '../repositories/app-settings.repo.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'

const KEY = 'run_events_webhook' as const

async function rawSecret(key: string): Promise<string | null> {
  const { records } = await runQuery<{ secret: string | null }>(
    `SELECT secret FROM app_settings WHERE key = $1`,
    [key],
  )
  return records[0]?.secret ?? null
}

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  await deleteSetting(KEY)
})

afterAll(async () => {
  await deleteSetting(KEY)
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('app-settings.repo', () => {
  it('不存在的键返回 null', async () => {
    expect(await getSetting(KEY)).toBeNull()
  })

  it('整行往返：value 逐字段一致，secret 解密后是原文，库里不是明文', async () => {
    const plain = 'https://hooks.example.test/x?token=s3cr3t|signing-key'
    await setSetting(KEY, { configured: true, note: '给浏览器看的元信息' }, plain)

    const got = await getSetting<{ configured: boolean; note: string }>(KEY)
    expect(got?.value).toEqual({ configured: true, note: '给浏览器看的元信息' })
    expect(got?.secret).toBe(plain)
    expect(got?.updatedAt).toBeInstanceOf(Date)

    const stored = await rawSecret(KEY)
    expect(stored).not.toBeNull()
    expect(stored).not.toContain('s3cr3t')
    expect(stored).not.toContain('signing-key')
    if (encryptionConfigured()) expect(stored?.startsWith('enc:v1:')).toBe(true)
  })

  it('覆盖写：secret 传 null 清除旧密钥，value 换成新版', async () => {
    await setSetting(KEY, { v: 1 }, 'old-secret')
    await setSetting(KEY, { v: 2 }, null)

    const got = await getSetting<{ v: number }>(KEY)
    expect(got?.value).toEqual({ v: 2 })
    expect(got?.secret).toBeNull()
    expect(await rawSecret(KEY)).toBeNull()
  })

  it('deleteSetting 之后读不到', async () => {
    await setSetting(KEY, { v: 3 }, null)
    await deleteSetting(KEY)
    expect(await getSetting(KEY)).toBeNull()
  })
})
