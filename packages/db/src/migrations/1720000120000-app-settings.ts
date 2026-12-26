import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * `app_settings` —— 应用级键值设置（2026-12-26）。
 *
 * 此前网关的运行时配置只有两个去处：环境变量（改完要重启）或各自专用的表。
 * 于是「站外通知出口」「花费预算」这类本该让用户在设置页改的东西只能靠手改
 * .env——桌面形态下用户根本碰不到网关进程的环境，等于这项能力不可配置。
 *
 * 一张最朴素的表：`key` 唯一；`value` 是非敏感部分（JSONB）；`secret` 是一行
 * 加密后的整体（AES-GCM，未配 ENCRYPTION_KEY 时回落 Base64，口径同
 * `llm_providers.api_key`），读侧永不把解密结果回给浏览器。没有外键、没有
 * 级联——设置的生命周期与任何业务行无关。
 */
export class AppSettings1720000120000 implements MigrationInterface {
  async up(qr: QueryRunner): Promise<void> {
    await qr.query(`
      CREATE TABLE "app_settings" (
        "key"         TEXT PRIMARY KEY,
        "value"       JSONB NOT NULL DEFAULT '{}'::jsonb,
        "secret"      TEXT,
        "created_at"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updated_at"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)
  }

  async down(qr: QueryRunner): Promise<void> {
    await qr.query(`DROP TABLE IF EXISTS "app_settings"`)
  }
}
