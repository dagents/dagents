/**
 * Viewport matrix — 11 real screens × 9 viewports, no horizontal overflow.
 *
 * Implements the DESIGN-HANDOFF responsive contract (design/DESIGN-HANDOFF.md
 * §"Responsive contract" + §"Implementation sequence" step 5/8): every product
 * screen must render with **no horizontal scroll** across the 2025–2026
 * viewport matrix. This spec is the executable form of that contract — for
 * each (screen × viewport) cell it loads the route at that viewport, waits for
 * the shell + page to settle, and asserts `documentElement.scrollWidth -
 * clientWidth <= 0` (the plan M10.2 assertion, verbatim).
 *
 * Matrix:
 *   screens  : the 11 entries in SCREENS below — every route the app has
 *              (9; the canvas + agent detail/edit screens run on rows seeded
 *              in `beforeAll`), the deep-linkable Agent 广场 page state, and
 *              the 404 page itself (one explicit unknown route).
 *   viewports: 360×800, 390×844, 430×932, 600×960, 820×1180,
 *              1024×768, 1366×768, 1440×900, 1920×1080
 *
 * History: the plan's original SCREENS literal (§10.2 Task M10.2) named
 * `/`, `/dashboard`, `/agents`, `/agents/agent-01`, `/factory`,
 * `/flows/flow-1/edit`, `/lab`, `/workspace`, `/tasks/new`, `/settings`.
 * `/flows` became an alias of `/` and was swapped for `/factory` (2026-11);
 * the other five legacy paths had no route and only measured the 404 page
 * five times over. 2026-11（与 daemon 舰队 / 浏览器终端退役同批）它们被真实
 * 产品页面取代 —— 矩阵因此依赖运行中的 e2e 栈（`beforeAll` 种一个 flow +
 * 一个 agent + 一条 run）。
 *
 * Adding a screen = append one entry to SCREENS (a path, optionally carrying
 * `:flowId` / `:agentId`); the loops, the slug derivation and the screenshot
 * naming follow. The screen count lives in this one literal (11 屏 × 9 视口 =
 * 99 cells, the figure the README quotes).
 *
 * Test shape: one `test.describe` per viewport (9), each containing one test
 * per screen (11) → 99 cells, generated from a single `test()` call site.
 * Each cell also captures a full-page screenshot so the coverage doc can
 * list real artifact paths.
 *
 * Why per-screen tests (not one loop): a failure names the exact
 * screen×viewport cell, and Playwright's `only-on-failure` trace + the
 * captured screenshot land per-cell. `workers: 1` (config) keeps the dev
 * server's on-demand route compilation from racing itself.
 *
 * Overflow tolerance: the contract is `<= 0`. Sub-pixel rounding (devicePixelRatio,
 * fractional clamp() type) can produce a 1px phantom on some viewports; we
 * fail at `> 0` but the assertion stays `<= 0` per the plan — if a real
 * overflow appears it is multiple px and unambiguous, and a 1px phantom we
 * treat as a CSS bug to fix (e.g. `100%` vs `100vw`), not noise to mask.
 *
 * Network: routes fetch live gateway data. `beforeAll` seeding fails loudly
 * when the dev stack is down (the matrix no longer runs stack-less); a route
 * whose data fetch then 4xx/5xx renders its error/loading shell, which still
 * uses the same `.app` grid + `.page` layout, so the no-overflow assertion is
 * valid against it — the contract is geometric. `/runs` (2026-11) measures the
 * populated table too: the run it seeds is the newest row at measurement time,
 * so the widest row shape (all columns + action cluster) is on screen; below
 * 760px the table stacks into card rows (runs-view.css) instead of scrolling. We `waitForLoadState
 * ('networkidle')` so in-flight fetches settle before measuring.
 */

import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createSeedContext, seedAgent, seedFlow, type SeedContext } from './helpers/seed'
import { directReplyNode, linearFlow } from './helpers/flow-builder'

/** One matrix screen. */
export interface Screen {
  /** Route to load; `:flowId` / `:agentId` are replaced with the seeded ids. */
  path: string
}

/**
 * The 11 screens covered — every route the app has, plus the Agent 广场 page
 * state and the 404 page. To add a screen, append one entry here.
 */
const SCREENS: readonly Screen[] = [
  { path: '/' }, // Flows 工作台
  { path: '/runs' }, // 全局运行页（seeded run = 最新的宽行）
  { path: '/workflows/:flowId/canvas' }, // 画布编辑器（seeded flow）
  { path: '/agents' }, // 我的 Agents
  { path: '/agents?tab=plaza' }, // Agent 广场（深链 page state）
  { path: '/agents/:agentId' }, // Agent 详情（seeded agent）
  { path: '/agents/:agentId/edit' }, // 编辑 Agent
  { path: '/factory' }, // 智能体工厂
  { path: '/skills' }, // 技能库
  { path: '/settings' }, // 设置
  { path: '/not-a-real-route' }, // 404 页
]

/**
 * The 9 DESIGN-HANDOFF viewports: mobile compact → wide desktop. `[width,
 * height]` pairs in the order the handoff lists them.
 */
const VIEWPORTS: ReadonlyArray<readonly [number, number]> = [
  [360, 800],
  [390, 844],
  [430, 932],
  [600, 960],
  [820, 1180],
  [1024, 768],
  [1366, 768],
  [1440, 900],
  [1920, 1080],
]

/** Screenshot output root (relative to apps/console). */
const SHOT_DIR = resolve(__dirname, 'screenshots')

// Ensure the screenshot dir exists before any cell tries to write into it.
// Playwright does not create parent dirs for page.screenshot({ path }).
mkdirSync(SHOT_DIR, { recursive: true })

// ── seeded rows for the id-addressed screens ───────────────────────────────

let ctx: SeedContext | null = null
const seeded = { flowId: '', agentId: '' }

test.beforeAll(async ({ request }) => {
  ctx = await createSeedContext()
  // 画布只渲染不运行：两个节点的线性流程即可（start → directReply）。
  seeded.flowId = await seedFlow(ctx, request, {
    name: 'e2e-viewport-matrix',
    flowData: linearFlow([directReplyNode('reply', { text: 'viewport' })]),
  })
  seeded.agentId = await seedAgent(ctx, { name: 'e2e-viewport-agent' })
  // /runs 量的是有数据的表：插一条已完成的 run（最新行 = 最宽的行形态：
  // 全部列 + 动作簇）。dispose 按 flowId 兜底清掉它。
  await ctx.db.runQuery(
    `INSERT INTO runs (identifier, pipeline_id, status, input, output, started_at, finished_at, duration_ms, source)
     VALUES ('e2e-viewport-run', $1::uuid, 'completed', '{"input":"viewport-matrix run with a reasonably long input preview"}',
             '{"content":"ok"}', NOW() - INTERVAL '2 minutes', NOW() - INTERVAL '1 minute', 60000, 'canvas')`,
    [seeded.flowId],
  )
})

test.afterAll(async () => {
  await ctx?.dispose()
})

/** Replace the seeded-row placeholders in a screen path. */
function resolveScreenPath(screen: Screen): string {
  return screen.path.replace(':flowId', seeded.flowId).replace(':agentId', seeded.agentId)
}

/**
 * Stable screenshot slug: placeholder segments are dropped, so artifact names
 * do not change with the random seeded ids. `/` → `root`.
 */
function screenSlug(screen: Screen): string {
  const slug = screen.path
    .replace(/\/:[A-Za-z]+/g, '')
    .replace(/^\//, '')
    .replace(/[^\w-]+/g, '-')
    .replace(/^-|-$/g, '')
  return slug || 'root'
}

/**
 * Assert a route renders with no horizontal overflow at the current viewport.
 *
 * Sets the viewport, navigates, waits for the network to settle (so loading
 * shells / error shells are in their terminal state), then measures
 * `documentElement.scrollWidth - clientWidth`. Captures a full-page screenshot
 * named `<w>x<h>--<slug>.png` so the coverage doc can point at real files.
 */
async function assertNoHorizontalOverflow(
  page: Page,
  path: string,
  slug: string,
  width: number,
  height: number,
): Promise<void> {
  // Real product pages hit the dev server's on-demand route compilation
  // (first visit of a route can take several seconds) — same headroom the
  // canvas specs give themselves.
  test.setTimeout(60_000)
  await page.setViewportSize({ width, height })
  await page.goto(path, { waitUntil: 'domcontentloaded' })
  // Let in-flight data fetches resolve to their terminal state — error/loading
  // shells share the same grid, so the measurement is valid regardless, but a
  // mid-fetch skeleton must finish rendering first.
  await page.waitForLoadState('networkidle').catch(() => {
    // networkidle can time out if a long-poll/WS keeps a connection open
    // (canvas run-live). That's fine — the DOM is already laid out; fall
    // through and measure.
  })
  // Give React one paint after network settles so client-rendered shells
  // (loading → error/data) have flushed their final layout.
  await page.waitForTimeout(150)

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )

  // Screenshot every cell — the coverage doc lists 9×11 paths, so we want the
  // artifacts present even on green cells. Named by viewport + route slug.
  await page.screenshot({
    path: resolve(SHOT_DIR, `${width}x${height}--${slug}.png`),
    fullPage: true,
  })

  expect(
    overflow,
    `horizontal overflow at ${width}x${height} on ${path}: scrollWidth-clientWidth=${overflow}`,
  ).toBeLessThanOrEqual(0)
}

// One describe per viewport → the coverage doc's rows. The viewport is set
// inside each test (not via project use.viewport) so a single project runs
// every cell and the screenshot filenames carry the exact dimensions.
for (const [w, h] of VIEWPORTS) {
  test.describe(`viewport ${w}×${h}`, () => {
    for (const screen of SCREENS) {
      test(`${screen.path} — no horizontal overflow`, async ({ page }) => {
        await assertNoHorizontalOverflow(page, resolveScreenPath(screen), screenSlug(screen), w, h)
      })
    }
  })
}
