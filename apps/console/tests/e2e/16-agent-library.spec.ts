import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { createSeedContext, type SeedContext } from './helpers/seed'

/**
 * Agent Library e2e — spec-16（docs/agent-library.md §5 测试策略）。
 *
 * 覆盖「浏览 → 启用 → agents 行落库 → drift」全链路：
 *   1. API：挂载 fixture 目录后目录/详情可见（divisions.json 元数据 + 三档预览）
 *   2. UI 旅程：/agents → 从人格库启用 → 搜索 → 卡片 → 确认步 → 启用 →
 *      跳转 agent 详情页，DB 断言 slim 编译 + 语言包络 + library_meta 溯源
 *   3. API：drift 清单包含刚启用的人格且状态 up-to-date
 *
 * 与其他 spec 相同的前置：dev stack（Postgres :15432 + gateway :8080）须在线，
 * playwright webServer 只管 console dev + mock LLM。fixture 目录经 POST
 * /api/v1/agent-library/roots 挂载（写真实 ~/.agents/agent-library-dirs.json，
 * afterAll 移除），启用的 agent 行 push 进 ctx.agentIds 由 dispose FK-safe 清理。
 */

const FIXTURE_DIR = join(__dirname, 'fixtures', 'agent-library')
const LIB_ID = 'e2elib/e2e-persona-one'
const PERSONA_NAME = 'E2E Persona One'

test.describe('Agent Library (spec-16)', () => {
  let ctx: SeedContext | null = null
  let instantiatedAgentId = ''

  test.beforeAll(async ({ request }) => {
    ctx = await createSeedContext()
    // 上次失败的运行可能残留挂载 —— 先尽力移除再挂载，保证 from-scratch。
    await request.delete(`/api/agent-library/roots?dir=${encodeURIComponent(FIXTURE_DIR)}`)
    const res = await request.post('/api/agent-library/roots', { data: { dir: FIXTURE_DIR } })
    expect(res.ok(), `mount fixture root: ${await res.text()}`).toBe(true)
  })

  test.afterAll(async ({ request }) => {
    await request.delete(`/api/agent-library/roots?dir=${encodeURIComponent(FIXTURE_DIR)}`)
    await ctx?.dispose()
  })

  test('catalogue lists the fixture division + entry with three profile previews', async ({
    request,
  }) => {
    const listRes = await request.get(`/api/agent-library?division=e2elib`)
    expect(listRes.ok()).toBe(true)
    const list = (await listRes.json()) as {
      data: {
        divisions: { key: string; label: string }[]
        entries: { id: string; name: string; emoji: string | null }[]
      }
    }
    expect(list.data.divisions.find((d) => d.key === 'e2elib')?.label).toBe('E2E Library')
    const entry = list.data.entries.find((e) => e.id === LIB_ID)
    expect(entry?.name).toBe(PERSONA_NAME)
    expect(entry?.emoji).toBe('🧪')

    const detailRes = await request.get(`/api/agent-library/e2elib/e2e-persona-one`)
    expect(detailRes.ok()).toBe(true)
    const detail = (await detailRes.json()) as {
      data: { previews: { profile: string }[]; instantiated: unknown }
    }
    expect(detail.data.previews.map((p) => p.profile)).toEqual(['full', 'slim', 'minimal'])
    expect(detail.data.instantiated).toBeNull()
  })

  test('UI journey: browse → enable → lands on the new agent with slim persona', async ({
    page,
  }) => {
    // 2026-10-04 广场 IA（commit 4470a3b）：人格库从 modal 升格一等页面
    // tab——spec 随新 IA 对齐（旧「从人格库启用」按钮已不存在）。
    // 2026-11 协作入口收敛：广场只剩人格（原「团队场景」tab 退役，多人格协作
    // 模板并入流程模板库的「团队」分类，见 17-flow-templates.spec.ts）。
    await page.goto('/agents?tab=plaza')
    await expect(page.getByRole('tab', { name: '团队场景' })).toHaveCount(0)
    await expect(page.getByLabel('搜索人格库')).toBeVisible()

    await page.getByLabel('搜索人格库').fill(PERSONA_NAME)

    // 人格卡是整卡可点的 div，卡上「启用」按钮走 openDetail 确认步。
    const card = page.locator('.atg-card.alib-card', { hasText: PERSONA_NAME })
    await expect(card).toBeVisible()
    await card.locator('button', { hasText: '启用' }).click()

    // 确认步：三档单选 + slim 默认选中，直接启用（scope 到 .alib-confirm，
    // 卡片列表里也有同名「启用」按钮）。
    await expect(page.getByText('导入档位（systemPrompt 体积）')).toBeVisible()
    await page
      .locator('.alib-confirm-actions')
      .getByRole('button', { name: '启用', exact: true })
      .click()

    await page.waitForURL(/\/agents\/[0-9a-f-]{36}$/, { timeout: 15_000 })
    instantiatedAgentId = page.url().split('/').pop() ?? ''

    // DB 断言：slim 编译（剥 Deliverables）+ 语言包络 + library_meta 溯源。
    const { records } = await ctx!.db.runQuery<{
      name: string
      kind: string
      instructions: string
      library_meta: { id: string; profile: string }
    }>(`SELECT name, kind, instructions, library_meta FROM agents WHERE id = $1::uuid`, [
      instantiatedAgentId,
    ])
    const row = records[0]
    expect(row.name).toBe(PERSONA_NAME)
    expect(row.kind).toBe('claude')
    expect(row.instructions).toContain('E2E Persona One')
    expect(row.instructions).not.toContain('Technical Deliverables')
    expect(row.instructions).toContain('respond in Chinese')
    expect(row.library_meta.id).toBe(LIB_ID)
    expect(row.library_meta.profile).toBe('slim')

    // 注册清理（dispose 按 FK 安全顺序删 agents）。
    ctx!.agentIds.push(instantiatedAgentId)
  })

  test('drift lists the enabled persona as up-to-date', async ({ request }) => {
    const res = await request.get('/api/agent-library/drift')
    expect(res.ok()).toBe(true)
    const json = (await res.json()) as {
      data: { items: { libraryId: string; state: string }[] }
    }
    const mine = json.data.items.find((i) => i.libraryId === LIB_ID)
    expect(mine?.state).toBe('up-to-date')
  })

  // ── 测试工程师补口（2026-08-20）────────────────────────────────────────

  // 顺序依赖：上方 UI journey 已启用 E2E Persona One（spec 内按序执行）。
  test('enabled persona carries its drift badge on the card', async ({ page }) => {
    await page.goto('/agents?tab=plaza')
    await page.getByLabel('搜索人格库').fill('E2E Persona One')
    const card = page.locator('.atg-card.alib-card', { hasText: 'E2E Persona One' })
    await expect(card.locator('.alib-badge-up-to-date')).toHaveText('已启用')
  })
})
