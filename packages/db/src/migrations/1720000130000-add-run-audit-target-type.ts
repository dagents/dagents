import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 审计目标类型加 `run`（2026-12-26）：运行页可以删除运行记录了
 * （DELETE /runs/:id、/runs/orphans、删流程级联），「谁删了哪次运行」要能按
 * 目标查——借 workflow 目标把 runId 塞进 detail 查不出来。约束词表同时与
 * 实体类型对齐（agent / chat 是已移除路径留下的历史行，此前只在库里、不在
 * 类型里）。
 */
export class AddRunAuditTargetType1720000130000 implements MigrationInterface {
  name = 'AddRunAuditTargetType1720000130000'

  async up(qr: QueryRunner): Promise<void> {
    await qr.query(`
      ALTER TABLE "audit_log"
        DROP CONSTRAINT IF EXISTS "audit_log_target_type_chk",
        ADD CONSTRAINT "audit_log_target_type_chk"
          CHECK ("target_type" IN ('token','pipeline_version','llm_provider','workflow','agent','chat','run'))
    `)
  }

  async down(qr: QueryRunner): Promise<void> {
    // 回滚前先把 run 目标行改挂到 workflow 上（删不删审计行是另一个决定，这里不替人做）
    await qr.query(`UPDATE "audit_log" SET "target_type" = 'workflow' WHERE "target_type" = 'run'`)
    await qr.query(`
      ALTER TABLE "audit_log"
        DROP CONSTRAINT IF EXISTS "audit_log_target_type_chk",
        ADD CONSTRAINT "audit_log_target_type_chk"
          CHECK ("target_type" IN ('token','pipeline_version','llm_provider','workflow','agent','chat'))
    `)
  }
}
