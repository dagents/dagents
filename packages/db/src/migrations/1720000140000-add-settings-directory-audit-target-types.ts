import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 审计目标类型加 `app_settings` 与 `directory`（2026-12-29，挑刺客户第 4 轮）：审计页
 * 自称「平台全部写操作」，实际只有流程 / Provider / 运行三类在写。补齐写面的头一批是
 * 平台级设置（花费上限、站外通知配置——带签名密钥的外发通道）与项目目录（Agent 读写
 * 的地方）：它们不属于任何流程，借 workflow 目标塞 detail 查不出来，各自成一类。
 */
export class AddSettingsDirectoryAuditTargetTypes1720000140000 implements MigrationInterface {
  name = 'AddSettingsDirectoryAuditTargetTypes1720000140000'

  async up(qr: QueryRunner): Promise<void> {
    await qr.query(`
      ALTER TABLE "audit_log"
        DROP CONSTRAINT IF EXISTS "audit_log_target_type_chk",
        ADD CONSTRAINT "audit_log_target_type_chk"
          CHECK ("target_type" IN ('token','pipeline_version','llm_provider','workflow','agent','chat','run','app_settings','directory'))
    `)
  }

  async down(qr: QueryRunner): Promise<void> {
    // 回滚前把新类型的行改挂到 workflow 上（审计行不删）
    await qr.query(
      `UPDATE "audit_log" SET "target_type" = 'workflow' WHERE "target_type" IN ('app_settings','directory')`,
    )
    await qr.query(`
      ALTER TABLE "audit_log"
        DROP CONSTRAINT IF EXISTS "audit_log_target_type_chk",
        ADD CONSTRAINT "audit_log_target_type_chk"
          CHECK ("target_type" IN ('token','pipeline_version','llm_provider','workflow','agent','chat','run'))
    `)
  }
}
