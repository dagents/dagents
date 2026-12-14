import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * `flow_schedules` + `flow_webhooks` —— 后台工作流的两个无人值守触发源（2026-11）。
 *
 * 此前 run 只能由人点出来（画布 / 运行对话框 / 续跑 / 试运行）。「后台工作流」
 * 的缺口正是：没有人盯着的时候谁来起跑。
 *  - `flow_schedules`：流程级 cron 调度。`next_run_at` 是调度器的游标（绝对
 *    时刻，由 croner 按 `cron` + `timezone` 推算）；认领靠
 *    `UPDATE … WHERE next_run_at = $expected` 的原子性（见 flow-triggers.repo），
 *    进程内单 ticker 之外再开一个网关实例也不会重复起跑。
 *  - `flow_webhooks`：每流程至多一个入站钩子。只存 token 的 sha-256——
 *    明文只在创建/轮换那一刻返回一次；`token_hash` 上的唯一索引即入站查询路径。
 *
 * `runs.source` 列沿用（词表无 CHECK，迁移 1720000106000 的设计）：调度起跑
 * 记 `schedule`，钩子起跑记 `webhook`，运行页按来源筛选即以此为据。
 * `directory_id` 不设外键——与 `runs.directory_id` 同口径（目录可先于引用它的
 * 行被删，读侧按「查不到 → 网关进程 cwd」兜底）。
 */
export class FlowSchedulesAndWebhooks1720000112000 implements MigrationInterface {
  async up(qr: QueryRunner): Promise<void> {
    await qr.query(`
      CREATE TABLE "flow_schedules" (
        "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        "flow_id"       UUID NOT NULL,
        "name"          TEXT NOT NULL DEFAULT '',
        "cron"          TEXT NOT NULL,
        "timezone"      TEXT NOT NULL DEFAULT '',
        "input"         JSONB NOT NULL DEFAULT '{}'::jsonb,
        "directory_id"  UUID,
        "enabled"       BOOLEAN NOT NULL DEFAULT true,
        "next_run_at"   TIMESTAMPTZ,
        "last_run_at"   TIMESTAMPTZ,
        "last_run_id"   UUID,
        "last_status"   TEXT,
        "last_error"    TEXT,
        "created_at"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updated_at"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT "fk_flow_schedules_flow" FOREIGN KEY ("flow_id")
          REFERENCES "flows" ("id") ON DELETE CASCADE
      )
    `)
    await qr.query(`
      CREATE INDEX "idx_flow_schedules_due"
        ON "flow_schedules" ("enabled", "next_run_at")
    `)
    await qr.query(`
      CREATE INDEX "idx_flow_schedules_flow"
        ON "flow_schedules" ("flow_id")
    `)

    await qr.query(`
      CREATE TABLE "flow_webhooks" (
        "id"                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        "flow_id"           UUID NOT NULL,
        "token_hash"        TEXT NOT NULL,
        "enabled"           BOOLEAN NOT NULL DEFAULT false,
        "directory_id"      UUID,
        "last_triggered_at" TIMESTAMPTZ,
        "created_at"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updated_at"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT "fk_flow_webhooks_flow" FOREIGN KEY ("flow_id")
          REFERENCES "flows" ("id") ON DELETE CASCADE,
        CONSTRAINT "uq_flow_webhooks_token_hash" UNIQUE ("token_hash"),
        CONSTRAINT "uq_flow_webhooks_flow" UNIQUE ("flow_id")
      )
    `)
  }

  async down(qr: QueryRunner): Promise<void> {
    await qr.query(`DROP TABLE IF EXISTS "flow_webhooks"`)
    await qr.query(`DROP INDEX IF EXISTS "idx_flow_schedules_flow"`)
    await qr.query(`DROP INDEX IF EXISTS "idx_flow_schedules_due"`)
    await qr.query(`DROP TABLE IF EXISTS "flow_schedules"`)
  }
}
