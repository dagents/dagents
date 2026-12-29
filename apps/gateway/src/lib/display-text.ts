/**
 * display-text.ts —— 会显示给人看的名字字段的卫生（挑刺客户第 4 轮 #9）。
 *
 * 名字是会被列表 / 画布 / 模板中心 / Agent 广场共享的东西。Unicode 的 bidi 控制符
 * （U+202A–U+202E 嵌入与覆盖、U+2066–U+2069 隔离）不占宽度、复制粘贴时看不见，
 * 却能让「evil」在列表里显示成「live」——评审者实测建了个名字里带 U+202E 的流程，
 * 首页渲染成另一副样子。React 文本渲染扛住了注入，但扛不住**视觉欺骗**。
 *
 * 处理：在网关的写入口剥掉，而不是在每个渲染点套隔离符（隔离符只管名字边界，
 * 管不住名字内部的倒排；渲染点有十几处，写入点只有几处）。
 *
 * 剥什么：bidi 嵌入 / 覆盖 / 隔离 / 弹出（U+202A–U+202E、U+2066–U+2069）、方向标记
 * （U+200E LRM / U+200F RLM / U+061C ALM——名字里它们只挪动标点与数字的归属，
 * 没有正当用途）、C0 / C1 控制字符（BEL / ESC 这类不可见字符）。不剥：零宽连接符
 * U+200B–U+200D（ZWJ 是 emoji 序列的一部分、ZWNJ 是波斯 / 阿拉伯文正字法）、
 * 一切可见字符（阿拉伯文 / 希伯来文名字原样保留，由浏览器 bidi 算法正常排版）。
 */

/** 被剥掉的那一类：写成一段字符类源，两处正则（判定用 / 替换用）同源。 */
const DISPLAY_NAME_JUNK =
  '\\u202A-\\u202E\\u2066-\\u2069\\u200E\\u200F\\u061C\\u0000-\\u001F\\u007F-\\u009F'

const JUNK_RE = new RegExp(`[${DISPLAY_NAME_JUNK}]`)
const JUNK_RE_G = new RegExp(`[${DISPLAY_NAME_JUNK}]`, 'g')

import { z } from 'zod'

export function hasDisplayNameJunk(value: string): boolean {
  return JUNK_RE.test(value)
}

/** 剥掉名字里的 bidi 控制符与控制字符。非字符串原样返回。 */
export function sanitizeDisplayName(name: string): string {
  return JUNK_RE.test(name) ? name.replace(JUNK_RE_G, '') : name
}

/**
 * 名字字段的 zod 模式：**先剥控制符再验长度**（否则 128 个字 + 5 个控制符会被 max 拒），
 * 剥完为空按「空名字」拒绝——与 min(1) 同一道门；`allowEmpty` 给本来就允许空的名字
 * （定时名）。`trim` 只在原本就 trim 的字段上开。
 */
export function displayNameSchema(
  opts: { max?: number; trim?: boolean; allowEmpty?: boolean } = {},
): z.ZodType<string> {
  let str = z.string()
  if (!opts.allowEmpty) str = str.min(1)
  if (opts.max !== undefined) str = str.max(opts.max)
  return z.preprocess((v) => {
    if (typeof v !== 'string') return v
    // 先剥再 trim：尾部的控制符剥掉后会露出一个空格
    const clean = sanitizeDisplayName(v)
    return opts.trim ? clean.trim() : clean
  }, str)
}

/**
 * 画布文档里的节点显示名（`nodes[].data.label`）：只动这一个字段，别的一字不改；
 * 没有需要剥的就返回原对象（调用方据此判断要不要重新序列化）。
 */
export function sanitizeFlowLabels<T>(flowData: T): T {
  if (!flowData || typeof flowData !== 'object' || Array.isArray(flowData)) return flowData
  const nodes = (flowData as { nodes?: unknown }).nodes
  if (!Array.isArray(nodes)) return flowData
  let changed = false
  const nextNodes = nodes.map((node) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return node
    const data = (node as { data?: { label?: unknown } }).data
    if (!data || typeof data !== 'object' || typeof data.label !== 'string') return node
    if (!JUNK_RE.test(data.label)) return node
    changed = true
    return { ...node, data: { ...data, label: sanitizeDisplayName(data.label) } }
  })
  return changed ? ({ ...(flowData as object), nodes: nextNodes } as T) : flowData
}

/**
 * 序列化形态的画布文档（仓库层拿到的是 JSON 字符串）：解析 → 剥节点标签 → 只在有变化
 * 时重新序列化。解析不了的 JSON 原样返回——那不是这里的问题，由拓扑校验 / 运行门去说。
 */
export function sanitizeFlowJson(flowDataJson: string): string {
  try {
    const parsed: unknown = JSON.parse(flowDataJson)
    const next = sanitizeFlowLabels(parsed)
    return next === parsed ? flowDataJson : JSON.stringify(next)
  } catch {
    return flowDataJson
  }
}
