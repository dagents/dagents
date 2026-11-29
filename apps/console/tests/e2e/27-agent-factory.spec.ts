import { test, expect, type Page } from '@playwright/test'
import { createSeedContext, type SeedContext } from './helpers/seed'

/**
 * Agent Factory e2e — spec-27（docs/agent-factory.md，路由 /factory）。
 *
 * 范围 = UI 外壳。`AI 点将`（/agent-factory/suggest）与 `生成协作方案`
 * （/agent-factory/compose）都要真跑 LLM/CLI 才有可断言的结构化产出，Mock LLM
 * 栈上没有确定脚本可钉 —— 本 spec **不点这两个按钮**，只钉它们前面的壳：
 *
 *   AF-01  侧栏「工厂」可达 /factory，指挥台三块（顶栏 / 左栏 阵容+名单池 /
 *          右栏 方案）在位，导航 aria-current 落在工厂
 *   AF-02  名单池列出人格库条目：人格库 tab 选中，行数 = /api/agent-library
 *          的条目数（内置精选库随仓库分发，任何环境都非空）
 *   AF-03  点选 / 取消点选即时更新阵容（计数、行、移除钮、aria-pressed）
 *   AF-04  阵容记忆跨刷新：localStorage 键 dagents.factory.v1，刷新后恢复
 *   AF-05  「生成协作方案」闸门：空阵容或空任务时禁用；示例任务一键填入
 *
 * 前置与其他 spec 相同：dev stack（Postgres + gateway）在线。名单池内容来自
 * 真实人格库（不拦截 /api/agent-library）—— 断言用 DOM 里读到的名字，不写死
 * 某个人格，本机真库与 CI 内置库结果一致。
 */

/** 阵容记忆键（与 lib/agent-factory-plan.ts FACTORY_STORAGE_KEY 同值）。 */
const STORAGE_KEY = 'dagents.factory.v1'

let ctx: SeedContext

test.describe('Agent Factory (spec-27) — UI shell', () => {
  test.beforeAll(async () => {
    ctx = await createSeedContext()
  })

  test.afterAll(async () => {
    await ctx?.dispose()
  })

  /** 打开 /factory 并等名单池出第一行（人格库加载完成的可观察信号）。
   *  dev 模式该路由首访有冷编译（4-15s），等待放宽。 */
  async function openFactory(page: Page): Promise<void> {
    await page.goto('/factory')
    await expect(page.locator('.af-pool .af-pick').first()).toBeVisible({ timeout: 30_000 })
  }

  test('AF-01: sidebar 工厂 link lands on /factory with the three command-deck blocks', async ({
    page,
  }) => {
    await page.goto('/')
    const nav = page.getByRole('navigation', { name: '主导航' })
    const link = nav.getByRole('link', { name: '工厂', exact: true })
    await expect(link).toBeVisible({ timeout: 10_000 })

    // 客户端导航到尚未编译的路由：dev 冷编译 4-15s，放宽
    await link.click()
    await expect(page).toHaveURL(/\/factory$/, { timeout: 30_000 })
    // 导航当前页标记落在工厂（同一页上的「工作流」不再标记）
    await expect(link).toHaveAttribute('aria-current', 'page')
    await expect(nav.getByRole('link', { name: '工作流', exact: true })).not.toHaveAttribute(
      'aria-current',
      'page',
    )

    // 指挥台三块：顶栏（任务与点将）/ 左栏（圈选智能体 = 阵容 + 名单池）/ 右栏（协作方案）
    await expect(page.getByRole('heading', { name: '智能体工厂' })).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.getByRole('region', { name: '任务与点将' })).toBeVisible()
    await expect(page.getByRole('region', { name: '圈选智能体' })).toBeVisible()
    await expect(page.getByRole('region', { name: '协作方案' })).toBeVisible()
    // 空阵容起步（每个用例独立浏览器上下文，localStorage 干净）
    await expect(page.locator('.af-basket-empty')).toBeVisible()
    await expect(page.locator('.af-plan-empty')).toBeVisible()
  })

  test('AF-02: the pool lists library personas (人格库 tab selected, one row per entry)', async ({
    page,
    request,
  }) => {
    const res = await request.get('/api/agent-library')
    expect(res.ok()).toBe(true)
    const entries = ((await res.json()) as { data: { entries: { name: string }[] } }).data.entries
    // 内置精选库随仓库分发 —— 空库是环境问题，直接亮出来而不是静默跳过。
    expect(entries.length, 'agent library should not be empty').toBeGreaterThan(0)

    await openFactory(page)
    await expect(page.getByRole('tab', { name: /^人格库/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    const pool = page.locator('.af-pool')
    await expect(pool.locator('.af-pick')).toHaveCount(entries.length)
    // 池里的名字与目录一致（集合相等：顺序由目录决定，这里不钉）
    const shown = (await pool.locator('.af-pick-name').allTextContents()).map((s) => s.trim())
    expect(shown.sort()).toEqual(entries.map((e) => e.name).sort())
  })

  test('AF-03: picking and unpicking a pool row updates the roster immediately', async ({
    page,
  }) => {
    await openFactory(page)
    const pool = page.locator('.af-pool')
    const firstPick = pool.locator('.af-pick').first()
    const name = ((await firstPick.locator('.af-pick-name').textContent()) ?? '').trim()
    expect(name).toBeTruthy()

    // 空阵容 → 不可生成
    const compose = page.getByRole('button', { name: /生成协作方案/ })
    await expect(page.locator('.af-count')).toHaveText('0 / 12')
    await expect(compose).toBeDisabled()

    // 点选：行高亮（aria-pressed）+ 阵容出现同名行 + 计数 1/12
    await expect(firstPick).toHaveAttribute('aria-pressed', 'false')
    await firstPick.click()
    await expect(firstPick).toHaveAttribute('aria-pressed', 'true')
    const row = page.locator('.af-lineup-row').filter({ hasText: name })
    await expect(row).toHaveCount(1)
    await expect(page.locator('.af-count')).toHaveText('1 / 12')
    await expect(page.getByRole('button', { name: `移除 ${name}` })).toBeVisible()
    await expect(page.locator('.af-basket-empty')).toHaveCount(0)

    // 取消点选（再点同一行）→ 阵容回空
    await firstPick.click()
    await expect(firstPick).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.af-lineup-row')).toHaveCount(0)
    await expect(page.locator('.af-basket-empty')).toBeVisible()

    // 阵容行的移除钮同样生效（点选 → 用 × 移除）
    await firstPick.click()
    await expect(row).toHaveCount(1)
    await page.getByRole('button', { name: `移除 ${name}` }).click()
    await expect(page.locator('.af-lineup-row')).toHaveCount(0)
    await expect(firstPick).toHaveAttribute('aria-pressed', 'false')
  })

  test('AF-04: the roster survives a reload (localStorage dagents.factory.v1)', async ({
    page,
  }) => {
    await openFactory(page)
    const picks = page.locator('.af-pool .af-pick')
    const names: string[] = []
    // 点前两行（不足两行时有一行点一行）
    const take = Math.min(2, await picks.count())
    for (let i = 0; i < take; i++) {
      const pick = picks.nth(i)
      names.push(((await pick.locator('.af-pick-name').textContent()) ?? '').trim())
      await pick.click()
      await expect(pick).toHaveAttribute('aria-pressed', 'true')
    }
    expect(names.every((n) => n.length > 0)).toBe(true)
    await expect(page.locator('.af-lineup-row')).toHaveCount(take)

    // 落盘形状：{ task, picked[] }
    const persisted = await page.evaluate((key) => {
      const raw = window.localStorage.getItem(key)
      return raw ? (JSON.parse(raw) as { task: string; picked: { name: string }[] }) : null
    }, STORAGE_KEY)
    expect(persisted?.picked.map((p) => p.name)).toEqual(names)
    await expect(page.locator('.af-count')).toHaveText(`${take} / 12`)

    // 刷新后恢复（首帧空态与服务端一致，挂载后从记忆恢复 —— 断言自动等待）
    await page.reload()
    await expect(page.locator('.af-lineup-row')).toHaveCount(take, { timeout: 15_000 })
    for (const name of names) {
      await expect(page.locator('.af-lineup-row').filter({ hasText: name })).toHaveCount(1)
    }
    await expect(page.locator('.af-count')).toHaveText(`${take} / 12`)
    // 名单池里的选中态随记忆恢复
    for (let i = 0; i < take; i++) {
      await expect(picks.nth(i)).toHaveAttribute('aria-pressed', 'true')
    }
  })

  test('AF-05: 生成协作方案 is disabled with an empty roster or an empty task', async ({
    page,
  }) => {
    await openFactory(page)
    const compose = page.getByRole('button', { name: /生成协作方案/ })
    const task = page.locator('textarea.af-task')

    // 双空 → 禁用；有任务无阵容 → 仍禁用
    await expect(compose).toBeDisabled()
    await task.fill('为一款新 SaaS 产品做发布策划')
    await expect(compose).toBeDisabled()

    // 有任务 + 一员 → 可点（只验闸门，不点：compose 要真跑 LLM/CLI）
    const firstPick = page.locator('.af-pool .af-pick').first()
    await firstPick.click()
    await expect(page.locator('.af-lineup-row')).toHaveCount(1)
    await expect(compose).toBeEnabled()

    // 有阵容 + 清空任务 → 回到禁用
    await task.fill('')
    await expect(compose).toBeDisabled()

    // 示例任务一键填入（所见即所得：chip 上的句子就是填进任务框的句子）
    const example = page.getByRole('button', {
      name: /把一份粗糙的产品想法打磨成可执行的 MVP 方案/,
    })
    await expect(example).toBeVisible()
    await example.click()
    await expect(task).toHaveValue('把一份粗糙的产品想法打磨成可执行的 MVP 方案')
    await expect(compose).toBeEnabled()
  })
})
