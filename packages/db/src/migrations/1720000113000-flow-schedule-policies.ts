import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * `flow_schedules` 的两条交付策略（2026-12-14，案例盈利轮 R4「准时」）。
 *
 * 调度器对「按周期交付」有两个致命缺口，都源于本机产品的运行环境：
 *  - **电脑会休眠**。合盖过一夜，早上的那次触发迟到超过宽限窗就被记成
 *    「停机期间错过，不补跑」——交付静默丢失，下一次要等整整一个周期。
 *    `catch_up`：`skip`（缺省，旧行为）/ `run_once`（恢复后立即补跑一次，
 *    距原定时刻 7 天内）。
 *  - **上一轮没跑完，下一轮照常起跑**。慢流程 + 高频 cron 会堆出并行的
 *    重复交付与双倍成本，直到撞上全局并发闸把后续触发全部拒掉。
 *    `overlap`：`skip`（缺省，上一轮仍在进行则跳过本次）/ `allow`（旧行为）。
 *
 * `overlap` 的缺省与旧行为不同（存量行取缺省）：并行重复交付对任何周期
 * 交付都没有意义，真需要并行的调度显式改 `allow`。
 */
export class FlowSchedulePolicies1720000113000 implements MigrationInterface {
  async up(qr: QueryRunner): Promise<void> {
    await qr.query(
      `ALTER TABLE "flow_schedules" ADD COLUMN IF NOT EXISTS "catch_up" TEXT NOT NULL DEFAULT 'skip'`,
    )
    await qr.query(
      `ALTER TABLE "flow_schedules" ADD COLUMN IF NOT EXISTS "overlap" TEXT NOT NULL DEFAULT 'skip'`,
    )
    await qr.query(
      `ALTER TABLE "flow_schedules" ADD CONSTRAINT "flow_schedules_catch_up_chk"
         CHECK ("catch_up" IN ('skip', 'run_once'))`,
    )
    await qr.query(
      `ALTER TABLE "flow_schedules" ADD CONSTRAINT "flow_schedules_overlap_chk"
         CHECK ("overlap" IN ('skip', 'allow'))`,
    )
  }

  async down(qr: QueryRunner): Promise<void> {
    await qr.query(
      `ALTER TABLE "flow_schedules" DROP CONSTRAINT IF EXISTS "flow_schedules_overlap_chk"`,
    )
    await qr.query(
      `ALTER TABLE "flow_schedules" DROP CONSTRAINT IF EXISTS "flow_schedules_catch_up_chk"`,
    )
    await qr.query(`ALTER TABLE "flow_schedules" DROP COLUMN IF EXISTS "overlap"`)
    await qr.query(`ALTER TABLE "flow_schedules" DROP COLUMN IF EXISTS "catch_up"`)
  }
}
