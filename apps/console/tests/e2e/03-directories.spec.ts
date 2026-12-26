import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createSeedContext, seedDirectory, type SeedContext } from './helpers/seed'

/**
 * Directories module e2e — UC-DIR-01 ~ UC-DIR-04.
 *
 * Module: 项目目录管理。2026-11 Chat 会话面退役后，目录的添加 / 改名 / 删除从
 * 侧栏会话树回迁到设置页 `/settings`「项目目录」tab（`DirectoriesTab`，
 * apps/console/src/components/directories-tab.tsx）；数据仍经 console 薄代理
 * `/api/directories` → gateway `/api/v1/directories`（Hono routes in
 * `apps/gateway/src/routes/directories.ts`）读写 `directories` 表。
 *
 * UC range & status (from gap-analysis §3):
 *   - UC-DIR-01  列出所有项目目录 ............... ✅ implemented（API + 设置页列表）
 *   - UC-DIR-02  添加新项目目录 ................... ✅ implemented（API；UI 走 pick → POST）
 *   - UC-DIR-03  编辑目录名称 ..................... ✅ implemented（API + 行内改名）
 *                （settings JSON 的编辑 UI 仍缺 —— 见下方 fixme）
 *   - UC-DIR-04  删除目录 ......................... ✅ implemented（API + 二次确认弹窗）
 *   - UC-DIR-05  （已删）「查看目录下对话列表」—— 会话面退役，无对话可列；
 *                目录作为运行属性（run body `directoryId`）由画布 / 运行对话框
 *                的目录选择覆盖，不在本 spec 范围
 *
 * Each implemented case asserts BOTH visible DOM state (`page`) AND the HTTP
 * contract (`request` fixture against the console proxy, which forwards to the
 * gateway). UC-DIR-03 splits into real `test()` for the working name-edit half
 * and a `test.fixme()` for the missing settings UI — the gateway `PATCH /:id`
 * already accepts `settings`, only the UI is absent.
 *
 * ## 为什么「添加目录」的 UI 用例要拦 /api/directories/pick
 *
 * 「+ 添加目录」会让网关拉起系统原生的文件夹选择框（osascript / zenity /
 * PowerShell）—— e2e 里没有人去点它，真放行只会挂到 60s 超时。用例把
 * `/api/directories/pick` 拦成固定路径，钉住 UI 的 pick → POST → 新行出现
 * 这段接线；真实系统选择框属手工验收项。
 *
 * ## Prerequisites
 *
 * The dev stack must be up so the console proxy resolves upstream:
 *   - Postgres :15432  (compose remaps 5432→15432; `POSTGRES_URL` default in
 *                       helpers/seed.ts points here)
 *   - gateway  :8080   (owns `/api/v1/directories/*`)
 * The `playwright.config.ts` webServer only owns the Next dev process
 * (baseURL, :3000 by default — override with `E2E_PORT`). `beforeAll` seeds
 * directories via `@dagents/db` `runQuery` (same layer gateway uses);
 * `afterAll` calls `ctx.dispose()` which deletes seeded rows.
 *
 * ## Selector notes（DirectoriesTab）
 *
 * `/settings` 默认开「LLM Provider」tab —— 先点 `getByRole('tab', { name: '项目目录' })`。
 * 表格 `.settings-directories tbody tr`（按目录名 filter）；行内按钮的可访问名
 * 带目录名（`重命名目录「<name>」` / `删除目录「<name>」`，多行时屏幕阅读器
 * 可辨）；改名输入框 `getByLabel('目录名称')`；删除确认是 `role="alertdialog"`
 * （标题「删除目录」，初始焦点落在「取消」）。Locators prefer `getByRole` /
 * `getByText`; 稳定类名只在 ARIA 不足处使用。
 */

// ── API response shapes (console proxy passes the gateway envelope through) ──

interface DirDTO {
  id: string
  path: string
  name: string
  settings: Record<string, unknown>
  createdAt: string
  updatedAt: string
}
interface DirListEnvelope {
  success: boolean
  data?: { items: DirDTO[] }
  error?: string
}
interface DirOneEnvelope {
  success: boolean
  data?: { directory: DirDTO }
  error?: string
}
interface DirDeleteEnvelope {
  success: boolean
  data?: { deleted: boolean; id: string }
  error?: string
}

// ── Seeded IDs (created in beforeAll, cleaned up by ctx.dispose()) ──

let ctx: SeedContext
/** UC-DIR-01：必须出现在列表里的目录。 */
let listDirId: string
/** UC-DIR-03（API）：经 PATCH 改名的目录。 */
let editDirId: string
/** UC-DIR-03（UI）：经行内改名改名的目录。 */
let renameUiDirId: string
/** UC-DIR-04（UI）：经二次确认弹窗删除的目录。 */
let deleteUiDirId: string
/** UC-DIR-04（API）：经 DELETE 删除的目录。 */
let apiDeleteDirId: string

// A short unique tag folded into every seeded name/path so this suite never
// collides with dev data or a parallel run. workers:1 keeps it deterministic.
const SUITE_TAG = randomUUID().slice(0, 8)

const LIST_NAME = `E2E-List-${SUITE_TAG}`
const RENAME_UI_PATH = `/e2e/rename-ui-${SUITE_TAG}`
const RENAME_UI_NAME = `E2E-Rename-UI-${SUITE_TAG}`
const RENAME_UI_DONE = `E2E-Rename-UI-Done-${SUITE_TAG}`
const DELETE_UI_PATH = `/e2e/delete-ui-${SUITE_TAG}`
const DELETE_UI_NAME = `E2E-Delete-UI-${SUITE_TAG}`

/**
 * 表格行（按可见文本过滤）。改名用例请按**路径**定位行 —— 行内输入框替换
 * 名称单元格后，行里不再有名称文本节点（hasText 不读 input 的 value）。
 */
const row = (page: Page, text: string) =>
  page.locator('.settings-directories tbody tr').filter({ hasText: text })

/**
 * 打开设置页并切到「项目目录」tab，等列表接口落地（「加载中…」消失）。
 * tab 点击包在 toPass 里：dev 冷编译下首次点击可能落在水合完成之前。
 */
async function openDirectoriesTab(page: Page): Promise<void> {
  await page.goto('/settings')
  const tab = page.getByRole('tab', { name: '项目目录' })
  await expect
    .poll(async () => {
      await tab.click({ timeout: 5_000 }).catch(() => {})
      return tab.getAttribute('aria-selected')
    })
    .toBe('true')
  await expect(page.getByText('加载中…')).toHaveCount(0, { timeout: 15_000 })
}

test.describe('Directories module (UC-DIR-01 ~ 04)', () => {
  test.beforeAll(async () => {
    ctx = await createSeedContext()

    listDirId = await seedDirectory(ctx, {
      name: LIST_NAME,
      path: `/e2e/list-${SUITE_TAG}`,
    })
    editDirId = await seedDirectory(ctx, {
      name: `E2E-Edit-${SUITE_TAG}`,
      path: `/e2e/edit-${SUITE_TAG}`,
    })
    renameUiDirId = await seedDirectory(ctx, {
      name: RENAME_UI_NAME,
      path: RENAME_UI_PATH,
    })
    deleteUiDirId = await seedDirectory(ctx, {
      name: DELETE_UI_NAME,
      path: DELETE_UI_PATH,
    })
    apiDeleteDirId = await seedDirectory(ctx, {
      name: `E2E-Delete-Api-${SUITE_TAG}`,
      path: `/e2e/delete-api-${SUITE_TAG}`,
    })
  })

  test.afterAll(async () => {
    // Rows already removed by the UC-DIR-04 delete tests are no-ops here.
    await ctx?.dispose()
  })

  // ─── UC-DIR-01: 列出所有项目目录 ───────────────────────────────────────

  test('UC-DIR-01 (API): GET /api/directories contract (list envelope + shape)', async ({
    request,
  }) => {
    const res = await request.get('/api/directories')
    expect(res.ok(), `GET /api/directories should be 2xx, got ${res.status()}`).toBe(true)
    const body = (await res.json()) as DirListEnvelope
    expect(body.success).toBe(true)
    expect(Array.isArray(body.data?.items)).toBe(true)
    const item = body.data?.items?.find((d) => d.id === listDirId)
    expect(item, 'seeded listDirId should be present in items').toBeTruthy()
    // Shape: every field the settings tab consumes must exist.
    expect(item).toMatchObject({
      id: listDirId,
      path: `/e2e/list-${SUITE_TAG}`,
      name: LIST_NAME,
    })
    expect(typeof item!.settings).toBe('object')
    expect(typeof item!.createdAt).toBe('string')
    expect(typeof item!.updatedAt).toBe('string')
  })

  test('UC-DIR-01 (UI): settings → 项目目录 lists the seeded directory (name + path)', async ({
    page,
  }) => {
    await openDirectoriesTab(page)
    const target = row(page, LIST_NAME)
    await expect(target).toBeVisible({ timeout: 15_000 })
    await expect(target).toContainText(`/e2e/list-${SUITE_TAG}`)
  })

  // ─── UC-DIR-02: 添加新项目目录 ─────────────────────────────────────────

  test('UC-DIR-02 (API): POST /api/directories contract (create + name-from-path)', async ({
    request,
  }) => {
    const apiPath = `/e2e/api-create-${SUITE_TAG}`
    const apiName = `E2E-ApiCreate-${SUITE_TAG}`
    const postRes = await request.post('/api/directories', {
      data: { path: apiPath, name: apiName },
    })
    expect(postRes.ok(), `POST should be 2xx, got ${postRes.status()}`).toBe(true)
    const postBody = (await postRes.json()) as DirOneEnvelope
    expect(postBody.success).toBe(true)
    const created = postBody.data?.directory
    expect(created).toMatchObject({ path: apiPath, name: apiName })
    expect(created!.id).toBeTruthy()
    // name-defaults-from-path: omitting name should derive the basename.
    const defaultPath = `/e2e/default-name-${SUITE_TAG}`
    const defaultRes = await request.post('/api/directories', { data: { path: defaultPath } })
    expect(defaultRes.ok()).toBe(true)
    const defaultBody = (await defaultRes.json()) as DirOneEnvelope
    expect(defaultBody.data?.directory?.name).toBe(`default-name-${SUITE_TAG}`)
    // Track both for cleanup.
    ctx.directoryIds.push(created!.id, defaultBody.data!.directory.id)
  })

  test('UC-DIR-02 (UI): + 添加目录 → pick（拦截）→ POST；新行出现', async ({ page, request }) => {
    const pickedPath = `/e2e/ui-add-${SUITE_TAG}`
    // 系统选择框无人可点 —— 拦成固定路径（见文件头说明）
    await page.route(/\/api\/directories\/pick(\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { path: pickedPath } }),
      })
    })
    await openDirectoriesTab(page)

    await page.getByRole('button', { name: '+ 添加目录' }).click()
    // 名称由网关按路径 basename 派生
    await expect(row(page, `ui-add-${SUITE_TAG}`)).toContainText(pickedPath, { timeout: 15_000 })

    // 落库：真实 POST 已发生（经 API 反查，同时把 id 交给 dispose 清理）
    const list = await request.get('/api/directories')
    const items = ((await list.json()) as DirListEnvelope).data?.items ?? []
    const registered = items.find((d) => d.path === pickedPath)
    expect(registered, 'picked path should be registered via POST /api/directories').toBeTruthy()
    ctx.directoryIds.push(registered!.id)
  })

  test('UC-DIR-02b (UI): 手动输入路径 → 相对路径当场拦下；绝对路径 POST、新行出现', async ({
    page,
    request,
  }) => {
    // 2026-12-26 产品走查：容器里没有系统选择框，得有一条不靠选择框的路
    const manualPath = `/e2e/ui-manual-${SUITE_TAG}`
    await openDirectoriesTab(page)

    await page.getByTestId('dir-add-manual').click()
    const dialog = page.getByTestId('dir-manual-modal')
    await expect(dialog).toBeVisible()
    // 相对路径：不发 POST，原因显示在输入框下方
    await page.getByTestId('dir-manual-input').fill('relative/project')
    await page.getByTestId('dir-manual-submit').click()
    await expect(page.getByTestId('dir-manual-error')).toHaveText(/绝对路径/)

    await page.getByTestId('dir-manual-input').fill(manualPath)
    await page.getByTestId('dir-manual-submit').click()
    await expect(row(page, `ui-manual-${SUITE_TAG}`)).toContainText(manualPath, {
      timeout: 15_000,
    })
    await expect(dialog).toHaveCount(0)

    // 落库：真实 POST 已发生（经 API 反查，同时把 id 交给 dispose 清理）
    const list = await request.get('/api/directories')
    const items = ((await list.json()) as DirListEnvelope).data?.items ?? []
    const registered = items.find((d) => d.path === manualPath)
    expect(registered, 'manual path should be registered via POST /api/directories').toBeTruthy()
    ctx.directoryIds.push(registered!.id)
  })

  // ─── UC-DIR-03: 编辑目录名称 ───────────────────────────────────────────

  test('UC-DIR-03 (API): PATCH /api/directories/:id contract (name + settings)', async ({
    request,
  }) => {
    const apiName = `E2E-Edit-API-${SUITE_TAG}`
    const patchRes = await request.patch(`/api/directories/${editDirId}`, {
      data: { name: apiName },
    })
    expect(patchRes.ok(), `PATCH should be 2xx, got ${patchRes.status()}`).toBe(true)
    const patchBody = (await patchRes.json()) as DirOneEnvelope
    expect(patchBody.success).toBe(true)
    expect(patchBody.data?.directory).toMatchObject({ id: editDirId, name: apiName })

    // API contract: PATCH { settings } is accepted by the gateway even though
    // no UI manages it yet (the ⚠️ half covered by the fixme below).
    const settingsRes = await request.patch(`/api/directories/${editDirId}`, {
      data: { settings: { quota: 100, defaultAgentId: null } },
    })
    expect(settingsRes.ok()).toBe(true)
    const settingsBody = (await settingsRes.json()) as DirOneEnvelope
    expect(settingsBody.data?.directory?.settings).toMatchObject({ quota: 100 })
  })

  test('UC-DIR-03 (UI): 行内改名 → Enter → PATCH { name } → 行显示新名', async ({ page, request }) => {
    await openDirectoriesTab(page)
    // 行按路径定位（见 row() 注释：改名态下名称单元格被输入框替换）
    const target = row(page, RENAME_UI_PATH)
    await expect(target).toBeVisible({ timeout: 15_000 })
    await target.getByRole('button', { name: `重命名目录「${RENAME_UI_NAME}」` }).click()
    const input = target.getByLabel('目录名称')
    await expect(input).toHaveValue(RENAME_UI_NAME)

    await input.fill(RENAME_UI_DONE)
    await input.press('Enter')

    await expect(row(page, RENAME_UI_DONE)).toBeVisible({ timeout: 15_000 })
    await expect(row(page, RENAME_UI_NAME)).toHaveCount(0)
    // 落库：GET /api/directories/:id 返回新名
    await expect
      .poll(
        async () =>
          ((await (await request.get(`/api/directories/${renameUiDirId}`)).json()) as DirOneEnvelope)
            .data?.directory?.name,
        { timeout: 10_000 },
      )
      .toBe(RENAME_UI_DONE)
  })

  // ─── UC-DIR-03: 编辑 settings (missing UI — ⚠️ partial) ─────────────────

  test.fixme('UC-DIR-03 (settings): UI to manage quota / default agent is missing', async ({
    page,
  }) => {
    // Gap (gap-analysis §3, row UC-DIR-03): the gateway PATCH /:id supports
    // `settings` (quota / defaultAgentId / etc. — architecture §3.1), and the
    // contract half is verified in the name test above. BUT DirectoriesTab
    // has no UI for managing settings: the inline editor only exposes a name
    // input (directories-tab.tsx `confirmRename` only sends `{ name }`).
    //
    // When a settings editor lands (quota input + default-agent picker inside
    // the row, or a dedicated settings drawer), activate this test:
    //   1. open /settings → 「项目目录」tab, click rename on the `editDirId` row
    //   2. set quota + pick a default agent
    //   3. save → assert PATCH fires with { settings: {...} }
    //   4. reload → assert the persisted settings render
    await openDirectoriesTab(page)
    // Expect a settings field that does not exist today.
    await expect(page.locator('[data-field="quota"]')).toBeVisible()
  })

  // ─── UC-DIR-04: 删除目录 ─────────────────────────────────────────────────

  test('UC-DIR-04 (API): DELETE /api/directories/:id contract + the row is gone', async ({
    request,
  }) => {
    const delRes = await request.delete(`/api/directories/${apiDeleteDirId}`)
    expect(delRes.ok(), `DELETE should be 2xx, got ${delRes.status()}`).toBe(true)
    const delBody = (await delRes.json()) as DirDeleteEnvelope
    expect(delBody.success).toBe(true)
    expect(delBody.data).toMatchObject({ deleted: true, id: apiDeleteDirId })

    // 删除只动 `directories` 登记（不碰磁盘文件）；登记行确实没了。
    const after = await request.get(`/api/directories/${apiDeleteDirId}`)
    expect(after.status(), 'GET on a deleted directory should be 404').toBe(404)
  })

  test('UC-DIR-04 (UI): 删除先二次确认 —— 取消保留、确认才移除', async ({ page, request }) => {
    await openDirectoriesTab(page)
    const target = row(page, DELETE_UI_PATH)
    await expect(target).toContainText(DELETE_UI_NAME, { timeout: 15_000 })

    await target.getByRole('button', { name: `删除目录「${DELETE_UI_NAME}」` }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('删除目录', { exact: true })).toBeVisible()
    await expect(dialog.getByText(`即将删除目录「${DELETE_UI_NAME}」。`)).toBeVisible()
    // 破坏性操作的安全默认：初始焦点在「取消」
    await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeFocused()

    // 取消：弹窗关闭、行仍在、零 DELETE
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect(target).toBeVisible()

    // 确认：弹窗关闭、行消失
    await target.getByRole('button', { name: `删除目录「${DELETE_UI_NAME}」` }).click()
    await dialog.getByRole('button', { name: '确认删除', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect(target).toHaveCount(0)

    // 落库：登记行已删
    await expect
      .poll(async () => (await request.get(`/api/directories/${deleteUiDirId}`)).status(), {
        timeout: 10_000,
      })
      .toBe(404)
  })
})
