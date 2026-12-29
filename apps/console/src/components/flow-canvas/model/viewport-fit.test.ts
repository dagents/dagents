/**
 * 视口自愈判定的纯函数（挑刺客户第 5 轮 P3-6：「还原保存视口后若没有任何节点落在可视区
 * 自动 fitView 一次」是第 2 轮修的手机痛点，此前只有 flow-editor 里一行、零测试）。
 */
import { describe, it, expect } from 'vitest'
import { anyNodeCenterVisible, nodeCenter, DEFAULT_NODE_SIZE } from './viewport-fit'

const PHONE = { width: 390, height: 760 }
const DESKTOP = { width: 1440, height: 900 }

describe('nodeCenter', () => {
  it('实测尺寸优先，未测量用缺省 220×60', () => {
    expect(
      nodeCenter({ position: { x: 100, y: 50 }, measured: { width: 200, height: 100 } }),
    ).toEqual({
      cx: 200,
      cy: 100,
    })
    expect(nodeCenter({ position: { x: 100, y: 50 } })).toEqual({
      cx: 100 + DEFAULT_NODE_SIZE.width / 2,
      cy: 50 + DEFAULT_NODE_SIZE.height / 2,
    })
    expect(nodeCenter({ position: { x: 0, y: 0 }, measured: null })).toEqual({
      cx: 110,
      cy: 30,
    })
  })
})

describe('anyNodeCenterVisible', () => {
  const atOrigin = [{ position: { x: 0, y: 0 } }]

  it('桌面存下的视口原样搬到手机（节点全在视口外）→ false：触发自愈', () => {
    // 桌面上用户把画布拖到 (-5000, -4000) 看别处的节点；原点附近这两个节点全在视口外
    expect(anyNodeCenterVisible({ x: -5000, y: -4000, zoom: 1 }, PHONE, atOrigin)).toBe(false)
    expect(anyNodeCenterVisible({ x: -5000, y: -4000, zoom: 1 }, DESKTOP, atOrigin)).toBe(false)
  })

  it('视口里有节点 → true：不动用户保存的视口', () => {
    expect(anyNodeCenterVisible({ x: 0, y: 0, zoom: 1 }, PHONE, atOrigin)).toBe(true)
    // 放大看局部：zoom 2、节点 (0,0) 的中心 (110,30) → 屏幕 (220,60) + 平移 (50,40) 在手机屏内
    expect(anyNodeCenterVisible({ x: 50, y: 40, zoom: 2 }, PHONE, atOrigin)).toBe(true)
  })

  it('只看节点中心：外框压着视口边缘但中心在外 → false（避免把用户放大的局部误缩回）', () => {
    // zoom 2，可见矩形（节点坐标）= x ∈ [100, 295]，y ∈ [50, 430]；节点中心 (110,30) 的 cy 在上面之外
    expect(anyNodeCenterVisible({ x: -200, y: -100, zoom: 2 }, PHONE, atOrigin)).toBe(false)
    // 同一视口里若有一个更高的节点（中心 y=60）就 true
    expect(
      anyNodeCenterVisible({ x: -200, y: -100, zoom: 2 }, PHONE, [
        ...atOrigin,
        { position: { x: 120, y: 20 }, measured: { width: 80, height: 80 } },
      ]),
    ).toBe(true)
  })

  it('实测尺寸参与计算：同一个视口，小节点看不见、大节点看得见', () => {
    const vp = { x: -600, y: -500, zoom: 1 }
    const small = [{ position: { x: 0, y: 0 }, measured: { width: 40, height: 40 } }]
    const huge = [{ position: { x: 0, y: 0 }, measured: { width: 1400, height: 1100 } }]
    expect(anyNodeCenterVisible(vp, PHONE, small)).toBe(false)
    expect(anyNodeCenterVisible(vp, PHONE, huge)).toBe(true) // 中心 (700,550) 落在 [600,990]×[500,1260] 里
  })

  it('窗口尺寸为 0 / 没有节点 / 非法 zoom → false（不自愈，交给调用方的早退）', () => {
    expect(anyNodeCenterVisible({ x: 0, y: 0, zoom: 1 }, { width: 0, height: 0 }, atOrigin)).toBe(
      false,
    )
    expect(anyNodeCenterVisible({ x: 0, y: 0, zoom: 1 }, PHONE, [])).toBe(false)
    // zoom 0 视为 1，不除零
    expect(anyNodeCenterVisible({ x: 0, y: 0, zoom: 0 }, PHONE, atOrigin)).toBe(true)
  })
})
