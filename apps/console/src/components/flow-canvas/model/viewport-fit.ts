/**
 * 视口自愈的判定（纯函数，挑刺客户第 5 轮 P3-6 补测）：保存的视口在当前窗口里有没有
 * **任何节点的中心**落在可见矩形里。
 *
 * 场景（挑刺客户第 2 轮 #7）：桌面存下的视口原样搬到手机上，一个节点都看不到——首屏改为
 * fitView。只看节点中心而不是外框：放大看局部的已存视口里总有一个节点中心在，不会被误判成
 * 「全在视口外」而把用户放大的局部缩回去。
 *
 * 坐标约定（React Flow）：屏幕坐标 = 节点坐标 × zoom + (viewport.x, viewport.y)。
 * 可见矩形（节点坐标系）= [-x/zoom, -x/zoom + width/zoom] × [-y/zoom, … + height/zoom]。
 */

export interface ViewportRect {
  x: number
  y: number
  zoom: number
}

/** 参与判定的节点：位置 + 实测尺寸（未测量时用缺省尺寸，见 DEFAULT_NODE_SIZE）。 */
export interface NodeBox {
  position: { x: number; y: number }
  measured?: { width?: number | null; height?: number | null } | null
}

/** 节点未测量时的缺省尺寸（与 flow-editor 既有兜底一致）。 */
export const DEFAULT_NODE_SIZE = { width: 220, height: 60 } as const

/** 节点中心（节点坐标系）。 */
export function nodeCenter(node: NodeBox): { cx: number; cy: number } {
  const width = node.measured?.width ?? DEFAULT_NODE_SIZE.width
  const height = node.measured?.height ?? DEFAULT_NODE_SIZE.height
  return { cx: node.position.x + width / 2, cy: node.position.y + height / 2 }
}

/**
 * 保存的视口 + 当前窗口尺寸下，是否有任何节点的中心可见。
 * 窗口尺寸为 0（还没布局 / 隐藏）或没有节点 → false（调用方自己决定是否自愈）。
 */
export function anyNodeCenterVisible(
  viewport: ViewportRect,
  size: { width: number; height: number },
  nodes: readonly NodeBox[],
): boolean {
  if (size.width <= 0 || size.height <= 0) return false
  const zoom = viewport.zoom > 0 ? viewport.zoom : 1
  const left = -viewport.x / zoom
  const top = -viewport.y / zoom
  const right = left + size.width / zoom
  const bottom = top + size.height / zoom
  return nodes.some((n) => {
    const { cx, cy } = nodeCenter(n)
    return cx >= left && cx <= right && cy >= top && cy <= bottom
  })
}
