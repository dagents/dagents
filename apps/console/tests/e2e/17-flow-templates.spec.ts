import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { createSeedContext, seedFlow, type SeedContext } from './helpers/seed'
import { startNode, llmNode, directReplyNode } from './helpers/flow-builder'

/**
 * Flow Templates e2e — spec-17（docs/flow-templates.md §7）。
 *
 * 覆盖：内置模板列表（10 个通用 + 9 个「团队」分类 —— 2026-11 协作收敛，
 * 原 agent-library/team-templates 独立入口的团队场景并入内置库）→
 * 纯 LLM 模板 UI 全链（零依赖，环境无关）→ 画廊双 tab（模板库 / 我的模板）
 * + 模板库分类筛选 chip 行 → 用户模板 API 全链（seedFlow → from-flow 抽取 →
 * 实例化 → 删除）→ 内置模板删除保护（405）。
 *
 * 前置与其他 spec 相同：dev stack（Postgres + gateway）在线。人格绑定/
 * 降级分支由 gateway 单测覆盖（fixture 根确定性验证），e2e 只锁零依赖路径
 * —— 本机真库与 CI 无库环境结果一致。
 */

const BUILTIN_CARD = '查看模板 内容流水线：生成 → 审校 → 发布'

/** 原「团队场景」的 9 个剧本并入内置库后的 id（builtin/team-<slug>）。 */
const TEAM_TEMPLATE_IDS = [
  'builtin/team-startup-mvp',
  'builtin/team-enterprise-feature',
  'builtin/team-marketing-launch',
  'builtin/team-paid-media-takeover',
  'builtin/team-product-discovery',
  'builtin/team-campus-twin',
  'builtin/team-landing-page-sprint',
  'builtin/team-full-agency-discovery',
  'builtin/team-book-chapter',
]

test.describe('Flow Templates (spec-17)', () => {
  let ctx: SeedContext | null = null
  const seededTemplateIds: string[] = []
  const instantiatedFlowIds: string[] = []

  test.beforeAll(async () => {
    ctx = await createSeedContext()
  })

  test.afterAll(async () => {
    if (ctx) {
      if (seededTemplateIds.length > 0) {
        await ctx.db.runQuery(`DELETE FROM flow_templates WHERE id = ANY($1::uuid[])`, [seededTemplateIds])
      }
      if (instantiatedFlowIds.length > 0) {
        await ctx.db.runQuery(`DELETE FROM flows WHERE id = ANY($1::uuid[])`, [instantiatedFlowIds])
      }
      await ctx.dispose()
    }
  })

  test('catalogue lists the builtin templates (10 general + case template + 9 team ones)', async ({
    request,
  }) => {
    const res = await request.get('/api/flow-templates')
    expect(res.ok()).toBe(true)
    const json = (await res.json()) as {
      data: { templates: { id: string; source: string; category: string; nodeCount: number }[] }
    }
    const builtin = json.data.templates.filter((t) => t.source === 'builtin')
    expect(builtin).toHaveLength(20) // 10 通用 + 9 团队剧本 + 1 案例模板（R5）

    // 原有 10 个通用内置模板顺序与分类不变；案例模板（R5）排在通用模板末尾。
    const general = builtin.filter((t) => t.category !== 'team')
    expect(general.map((t) => t.id)).toEqual([
      'builtin/dev-three-step', 'builtin/research-fanout', 'builtin/content-pipeline',
      'builtin/code-review-chain', 'builtin/refactor-plan', 'builtin/bug-triage',
      'builtin/tech-comparison', 'builtin/docs-readme', 'builtin/translate-localize',
      'builtin/release-checklist', 'builtin/case-weekly-deliverable',
    ])
    expect(general.map((t) => t.category)).toEqual([
      'dev', 'research', 'content', 'dev', 'dev', 'dev', 'research', 'content', 'content', 'ops',
      'content',
    ])

    // 团队场景并入：id = builtin/team-<slug>、分类 team、与其余内置同列表同形状。
    const team = builtin.filter((t) => t.category === 'team')
    expect([...team.map((t) => t.id)].sort()).toEqual([...TEAM_TEMPLATE_IDS].sort())
    expect(builtin.every((t) => t.nodeCount >= 3)).toBe(true)
  })

  test('UI journey: instantiate a pure-LLM builtin and land on canvas', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: '从模板创建' }).click()

    const dialog = page.getByRole('dialog', { name: '从模板创建工作流' })
    await expect(dialog).toBeVisible()
    // 双 tab（2026-11 协作收敛）：内置模板 → 模板库，原「虚拟团队」tab 并入
    // 模板库的「团队」分类筛选。
    await expect(dialog.getByRole('tab', { name: '模板库' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(dialog.getByRole('tab', { name: '虚拟团队' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: BUILTIN_CARD })).toBeVisible()

    await dialog.getByRole('button', { name: BUILTIN_CARD }).click()
    // 2026-12-28：不再无条件说「零依赖开箱即跑」——本机有可用的模型服务时说「用你配好的
    // 模型服务就能跑」，皆无时改说缺什么 + 「去设置」（e2e 栈有 Mock Provider → 就绪）
    await expect(dialog.getByText('纯 LLM 模板：不需要 Agent，用你配好的模型服务就能跑。')).toBeVisible()
    await expect(dialog.getByText('ftpl-not-ready')).toHaveCount(0)
    await dialog.getByRole('button', { name: '创建工作流', exact: true }).click()

    // 落地带首跑引导（?created=1 —— 与画布页 firstRunHint 同一契约）
    await page.waitForURL(/\/workflows\/[0-9a-f-]{36}\/canvas\?created=1$/, {
      timeout: 30_000,
    })
    const flowId = page.url().match(/\/workflows\/([0-9a-f-]{36})\/canvas/)?.[1] ?? ''
    expect(flowId, 'should land on the created flow canvas').toBeTruthy()
    instantiatedFlowIds.push(flowId)

    const { records } = await ctx!.db.runQuery<{ name: string; status: string }>(
      `SELECT name, status FROM flows WHERE id = $1::uuid`,
      [flowId],
    )
    expect(records[0].status).toBe('draft')
    expect(records[0].name).toContain('内容流水线')
  })

  test('user template API loop: extract → list → instantiate → delete', async ({ request }) => {
    // 1. 造一条纯 LLM flow（start → llm → reply）。
    const flowId = await seedFlow(ctx!, request, {
      name: 'spec17 源流程',
      flowData: {
        nodes: [
          startNode('node_1'),
          llmNode('node_2', { systemPrompt: 'spec17 任务' }),
          directReplyNode('node_3', { text: 'done' }),
        ],
        edges: [
          { id: 'e1', source: 'node_1', target: 'node_2' },
          { id: 'e2', source: 'node_2', target: 'node_3' },
        ],
      },
    })

    // 2. from-flow 抽取（0 个 agent 引用）。
    const extract = await request.post(`/api/flow-templates/from-flow/${flowId}`, {
      data: { name: 'spec17 用户模板', icon: '🧪' },
    })
    expect(extract.ok(), await extract.text()).toBe(true)
    const tplId = ((await extract.json()) as { data: { id: string } }).data.id
    seededTemplateIds.push(tplId)

    // 3. 列表可见（user 源）。
    const list = await request.get('/api/flow-templates')
    const listJson = (await list.json()) as {
      data: { templates: { id: string; source: string; name: string }[] }
    }
    const mine = listJson.data.templates.find((t) => t.id === tplId)
    expect(mine).toMatchObject({ source: 'user', name: 'spec17 用户模板' })

    // 4. 实例化 → draft flow（节点结构透传）。
    const inst = await request.post(`/api/flow-templates/${tplId}/instantiate`, { data: {} })
    expect(inst.ok(), await inst.text()).toBe(true)
    const instJson = (await inst.json()) as { data: { flowId: string; members: unknown[] } }
    instantiatedFlowIds.push(instJson.data.flowId)
    expect(instJson.data.members).toEqual([])
    const { records } = await ctx!.db.runQuery<{ flow_data: { nodes: unknown[] } }>(
      `SELECT flow_data FROM flows WHERE id = $1::uuid`,
      [instJson.data.flowId],
    )
    expect(records[0].flow_data.nodes).toHaveLength(3)

    // 5. 删除 → 再删 404。
    const del = await request.delete(`/api/flow-templates/${tplId}`)
    expect(del.ok()).toBe(true)
    seededTemplateIds.length = 0
    expect((await request.delete(`/api/flow-templates/${tplId}`)).status()).toBe(404)
  })

  test('builtin templates are delete-protected', async ({ request }) => {
    const res = await request.delete('/api/flow-templates/builtin/content-pipeline')
    expect(res.status()).toBe(405)
  })

  // ── 测试工程师补口：画布另存为模板 UI 全链 + 画廊分类筛选（团队分类） ────

  test('canvas save-as-template journey: topbar → dialog → saved into My templates', async ({ page, request }) => {
    // 1. 造一条纯 LLM flow 并打开其画布（canvas 页含 vendor 组件，等顶栏出现即可）。
    const flowId = await seedFlow(ctx!, request, {
      name: 'spec17 另存源',
      flowData: {
        nodes: [startNode('node_1'), llmNode('node_2', { systemPrompt: 'x' }), directReplyNode('node_3', { text: 'ok' })],
        edges: [
          { id: 'e1', source: 'node_1', target: 'node_2' },
          { id: 'e2', source: 'node_2', target: 'node_3' },
        ],
      },
    })
    await page.goto(`/workflows/${flowId}/canvas`)
    await page.getByRole('button', { name: '另存为模板' }).waitFor({ state: 'visible', timeout: 30_000 })

    // 2. 打开另存对话框（默认名 = 流程名（模板）），直接保存。
    await page.getByRole('button', { name: '另存为模板' }).click()
    const dialog = page.getByRole('dialog', { name: '另存为模板' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel(/名称/)).toHaveValue('spec17 另存源（模板）')
    await dialog.getByRole('button', { name: '保存模板', exact: true }).click()
    await expect(page.getByText(/已保存为模板/)).toBeVisible({ timeout: 10_000 })

    // 3. 从 toast 无法直接拿模板 id —— 经 DB 反查 source_flow_id，画廊「我的模板」可见。
    const { records } = await ctx!.db.runQuery<{ id: string }>(
      `SELECT id FROM flow_templates WHERE source_flow_id = $1::uuid`,
      [flowId],
    )
    expect(records).toHaveLength(1)
    seededTemplateIds.push(records[0].id)

    await page.goto('/')
    await page.getByRole('button', { name: '从模板创建' }).click()
    const gallery = page.getByRole('dialog', { name: '从模板创建工作流' })
    await gallery.getByRole('tab', { name: '我的模板' }).click()
    const card = gallery.getByRole('button', { name: '查看模板 spec17 另存源（模板）' })
    await expect(card).toBeVisible()

    // 4. 我的模板可删除（两步确认：第一次点击武装「确认删除？」，第二次执行）。
    const deleteBtn = page.getByRole('button', { name: '删除模板 spec17 另存源（模板）' })
    await deleteBtn.click()
    await expect(deleteBtn).toHaveText(/确认删除/)
    await deleteBtn.click()
    await expect(page.getByText(/已删除模板/)).toBeVisible({ timeout: 10_000 })
    seededTemplateIds.length = 0
    await expect(card).toHaveCount(0)
  })

  // 模板库 tab 的分类筛选 chip 行。成员可解析性取决于挂载的库（本机真库 vs
  // CI 无库），断言只锁环境无关的渲染结构：chip 行、每类的卡片数、卡片 meta
  // 行自报分类、团队模板确认步的成员清单（原 spec-16 团队场景断言迁到这里）。
  test('gallery 模板库 tab: category chip row filters builtins (团队 = former team scenarios)', async ({
    page,
  }) => {
    await page.goto('/')
    await page.getByRole('button', { name: '从模板创建' }).click()
    const gallery = page.getByRole('dialog', { name: '从模板创建工作流' })
    const chips = gallery.getByRole('tablist', { name: '模板分类' })
    const cards = gallery.locator('.ftpl-card')
    const metas = async (): Promise<string[]> => gallery.locator('.ftpl-card-meta').allTextContents()

    // 默认落在 模板库·全部；chip 行 = 全部 / 开发 / 调研 / 内容 / 运维 / 团队
    await expect(gallery.getByRole('tab', { name: '模板库' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(chips.getByRole('tab', { name: /^全部/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    for (const label of ['开发', '调研', '内容', '运维', '团队']) {
      await expect(chips.getByRole('tab', { name: new RegExp(`^${label}`) })).toBeVisible()
    }
    await expect(cards).toHaveCount(20)

    // 每类卡片数与目录一致，卡片 meta 行自报所属分类
    const expected: Array<[string, number]> = [
      ['开发', 4],
      ['调研', 2],
      ['内容', 4],
      ['运维', 1],
      ['团队', 9],
    ]
    for (const [label, count] of expected) {
      await chips.getByRole('tab', { name: new RegExp(`^${label}`) }).click()
      await expect(cards).toHaveCount(count)
      expect((await metas()).every((m) => m.endsWith(label))).toBe(true)
    }

    // 团队模板走与其它内置模板同一条确认步：成员 chips + 成员清单（创业 MVP 7 人格）
    await chips.getByRole('tab', { name: /^团队/ }).click()
    const card = gallery.getByRole('button', { name: '查看模板 创业 MVP 构建' })
    await expect(card).toBeVisible()
    await expect(card.locator('.alib-member-chip', { hasText: 'Backend Architect' })).toBeVisible()

    await card.click()
    await expect(gallery.getByText('可解析的人格将绑定真实 Agent；未解析的节点自动降级为 LLM（任务指令照常执行）。')).toBeVisible()
    const members = gallery.locator('.alib-team-member')
    await expect(members).toHaveCount(7)
    await expect(members.filter({ hasText: 'Backend Architect' })).toBeVisible()

    // 返回后筛选位置保留（chip 是 tab 内的二级筛选）
    await gallery.getByRole('button', { name: '返回', exact: true }).click()
    await expect(chips.getByRole('tab', { name: /^团队/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(cards).toHaveCount(9)
  })
})
