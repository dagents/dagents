import { SettingsView } from '@/components/settings-view'

/**
 * 设置页 (P1.10.T8 / M5a.4).
 *
 * Seven tabs grouped 密钥/模型/治理/账户: LLM Provider 管理 / 默认模型 /
 * 预算配额 / 通知 / 账户团队 / 危险区. The LLM Provider tab is the only
 * one with live CRUD (browser → /api/llm-providers → gateway); the
 * other five are faithful read-only shells of design/settings.html, surfaced
 * so all six tabs are available, with their data wiring deferred per the
 * coverage analysis (docs/superpowers/specs/2026-07-08-prototype-coverage-
 * analysis.md §2.2/2.3).
 */
export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>
}): Promise<React.ReactElement> {
  // ?tab= 深链（2026-12-28）：运行失败的「去设置」直达某个 tab（CLI 运行时 /
  // LLM Provider）。合法性由 SettingsView 按 tab 清单校验，乱填回落到缺省。
  const { tab } = await searchParams
  return <SettingsView initialTab={tab} />
}
