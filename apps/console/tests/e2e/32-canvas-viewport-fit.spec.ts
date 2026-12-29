import { test, expect } from '@playwright/test'
import { createSeedContext, seedFlow, type SeedContext } from './helpers/seed'
import { startNode, directReplyNode, edge } from './helpers/flow-builder'

/**
 * 32 — 画布视口自愈（挑刺客户第 2 轮 #7 修的手机痛点；第 5 轮指出零测试）。
 *
 * 保存的视口在当前窗口里一个节点都看不到（桌面存下的视口原样搬到手机上多半如此）
 * → 首屏 fitView 一次；视口里有节点 → 原样还原，不替用户改视口。
 * 几何判定在 model/viewport-fit（纯函数单测钉住）；这里钉的是接线：真浏览器、
 * 真布局尺寸、真 React Flow。
 *
 *   VF-01  手机视口打开「视口指向远处」的流程：节点落在窗口内（被 fitView 拉回来）
 *   VF-02  视口里有节点：`.react-flow__viewport` 的 transform 就是保存的那个（没有多 fit 一次）
 */

test.describe('画布视口自愈（VF）', () => {
  let ctx: SeedContext

  test.beforeAll(async () => {
    ctx = await createSeedContext()
  })
  test.afterAll(async () => {
    await ctx?.dispose()
  })

  /** 两个节点钉在原点附近：linearFlow 的 nextPosition() 是进程级递增计数器——同一个
   *  worker 里先跑过别的用例，节点就落在 x=1100+，视口 (20,20) 里当然看不见（首版用例
   *  单跑绿、合跑红，正是这个原因）。位置写死，用例自洽。 */
  const originFlow = (text: string) => ({
    nodes: [
      { ...startNode('start'), position: { x: 0, y: 0 } },
      { ...directReplyNode('reply', { text }), position: { x: 320, y: 0 } },
    ],
    edges: [edge('start', 'reply')],
  })

  const saveViewport = async (
    request: import('@playwright/test').APIRequestContext,
    flowId: string,
    viewport: { x: number; y: number; zoom: number },
  ) => {
    const res = await request.put(`/api/workflows/${flowId}/layout`, { data: { viewport } })
    expect(res.ok(), await res.text()).toBe(true)
  }

  test('VF-01: a saved viewport that shows no node → the canvas fits the nodes on first paint (phone)', async ({
    page,
    request,
  }) => {
    const flowId = await seedFlow(ctx, request, {
      name: 'e2e-vf01-viewport-fit',
      flowData: originFlow('vf01'),
    })
    // 桌面用户把画布拖到很远的地方看别的节点后保存
    await saveViewport(request, flowId, { x: -6000, y: -4500, zoom: 1 })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/workflows/${flowId}/canvas`)
    const node = page.locator('.react-flow__node').first()
    await expect(node).toBeVisible({ timeout: 60_000 })

    // 自愈后：节点整体落在窗口里；视口 transform 不再是保存的那个
    await expect
      .poll(
        async () => {
          const box = await node.boundingBox()
          if (!box) return 'no-box'
          const inside =
            box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844
          return inside ? 'inside' : `outside ${JSON.stringify(box)}`
        },
        { timeout: 15_000 },
      )
      .toBe('inside')
    const transform = (await page.locator('.react-flow__viewport').getAttribute('style')) ?? ''
    expect(transform).not.toContain('translate(-6000px, -4500px)')
  })

  test('VF-02: a saved viewport that already shows a node is kept as-is (no extra fitView)', async ({
    page,
    request,
  }) => {
    const flowId = await seedFlow(ctx, request, {
      name: 'e2e-vf02-viewport-kept',
      flowData: originFlow('vf02'),
    })
    await saveViewport(request, flowId, { x: 20, y: 20, zoom: 1 })

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/workflows/${flowId}/canvas`)
    await expect(page.locator('.react-flow__node').first()).toBeVisible({ timeout: 60_000 })
    // 还原保存的视口：transform 原样；fitView 会把它改写成居中的别的数。
    // 等 1.5s 再断言——自愈判定在布局稳定 300ms 后才做，要给它「误 fit」的机会
    await page.waitForTimeout(1500)
    const transform = (await page.locator('.react-flow__viewport').getAttribute('style')) ?? ''
    expect(transform).toContain('translate(20px, 20px)')
    // 也没把改过的视口自动存回去
    const saved = (await (await request.get(`/api/workflows/${flowId}`)).json()) as {
      data?: { flow?: { flowData?: { viewport?: unknown } }; flowData?: { viewport?: unknown } }
    }
    expect(saved.data?.flow?.flowData?.viewport ?? saved.data?.flowData?.viewport).toEqual({
      x: 20,
      y: 20,
      zoom: 1,
    })
  })
})
