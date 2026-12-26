/**
 * output-preview.ts —— 流程卡片「上次产出」的两行预览（2026-12-26 首页以结果为中心）。
 *
 * 卡片要的是「一眼看出上次交了什么」，不是全文：Markdown 的标题井号 / 加粗 /
 * 行内代码 / 表格竖线只留文字，空白折叠成单空格，截到 200 字符——全文在运行
 * 现场页（GET /runs/:runId/result）。纯函数、零依赖：摘要接口（一次可能 200
 * 张卡）与单测共用。
 */

/** 预览上限（字符）。超出截断并以「…」收尾。 */
export const OUTPUT_PREVIEW_MAX = 200

/** 表格分隔行（`| --- | :---: |`）与分隔线：对预览没有信息量，整行丢掉。 */
const TABLE_RULE_RE = /^\s*\|?[\s|:-]*-{2,}[\s|:-]*\|?\s*$/
/** 行首记号：标题 / 引用 / 无序与有序列表。 */
const LINE_MARK_RE = /^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/
/**
 * 字符串化 JSON 的正文头（DirectReply 把 JSON 存成字符串的形状）：SQL 侧保险丝
 * 把长字符串截到 2000 字符后 JSON.parse 必然失败，extractDeliverableText 只能
 * 原样返回——这里只认单源同一个键（text / content），取出它的前缀当预览。
 * 转义序列按整组匹配（`\uXXXX` 是一组，不是「反斜杠 + u」）——截在半个转义上
 * 的尾巴自然落在外面，剩下的头才能还原。
 */
const STRINGIFIED_TEXT_RE =
  /^\{\s*"(?:text|content)"\s*:\s*"((?:[^"\\]|\\(?:u[0-9a-fA-F]{4}|[^u]|$))*)/

/** JSON 字符串片段还原（`\n` / `\"` / `\uXXXX`）；还原不了就原样用。 */
function unescapeJsonHead(head: string): string {
  try {
    return JSON.parse(`"${head}"`) as string
  } catch {
    return head
  }
}

/** 一行压成一句：行首记号 / 强调 / 行内代码去掉，表格单元格用「·」相连。 */
function flattenLine(line: string): string {
  return line
    .replace(LINE_MARK_RE, '')
    .replace(/\*\*|__|`+/g, '')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:·\s*)+|(?:\s*·)+$/g, '')
}

export function buildOutputPreview(
  text: string | null | undefined,
  max: number = OUTPUT_PREVIEW_MAX,
): string | null {
  if (!text) return null
  const stringified = STRINGIFIED_TEXT_RE.exec(text)
  const body = stringified ? unescapeJsonHead(stringified[1] ?? '') : text
  // 逐行压再拼接：表格每行首尾的竖线在自己那一行里去掉，行与行之间不冒出「· ·」
  const flat = body
    .split('\n')
    .filter((line) => !TABLE_RULE_RE.test(line))
    .map(flattenLine)
    .filter(Boolean)
    .join(' ')
  if (!flat) return null
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}
