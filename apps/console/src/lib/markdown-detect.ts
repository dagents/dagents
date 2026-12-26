/**
 * markdown-detect.ts —— 「这段正文该按 Markdown 渲染吗」（2026-12-26）。
 *
 * 运行产出的正文有两种：Agent 写的 Markdown 文档（标题 / 加粗 / 列表 / 表格）与
 * 纯文本、JSON。前者渲染出来才好读——`**` 和 `#` 不是给读者看的；后者硬套
 * Markdown 渲染会把缩进与空白吃掉、把 JSON 里的 `*` `_` 当强调记号。
 *
 * 这里是一个保守的判定：要有明确的 Markdown 结构才渲染，拿不准就按原文显示。
 * 只看结构记号，不看单个字符——一个反斜杠命令里的 `*`、一对孤立的 `*` 都不算。
 * 纯函数，零依赖；运行现场页的产出清单与全屏查看器共用。
 */

/** 判定只看开头这一段：长文档的结构记号在开头就会出现，不必全文扫。 */
const SAMPLE_CHARS = 20_000

/** 列表行至少要有两行才算（一行 `- ` 可能只是纯文本里的破折号）。 */
const MIN_LIST_LINES = 2

/** 行首的 ATX 标题：`# 标题`（井号后要有空格——`#pragma`、`#5` 不是标题）。 */
const HEADING_RE = /^#{1,6}\s+\S/
/** 围栏代码：``` 或 ~~~ 开头。 */
const FENCE_RE = /^(?:```|~~~)/
/** 整行的分隔线 `***` / `___`。 */
const HR_RE = /^(?:\*{3,}|_{3,})\s*$/
/** 表格行：首尾都是竖线。 */
const TABLE_ROW_RE = /^\|.*\|\s*$/
/** 列表行：`- ` `* ` `+ ` 或 `1. ` `1) `。 */
const LIST_RE = /^\s*(?:[-*+]|\d{1,3}[.)])\s+\S/
/** 引用行：`> `。 */
const QUOTE_RE = /^\s*>\s?\S/
/**
 * Setext 标题的下划线：`===`（上一行非空才成立）。`---` 在规范里也是，但日志、
 * 邮件、笔记里「一行字下面一条横线」太常见——渲染成大标题很难看，不认。
 */
const SETEXT_RE = /^={2,}\s*$/
/**
 * 加粗：`**文字**`。前面是行首、空白或标点（中文句子里「。**加粗**」中间没有
 * 空格），后面不接字母数字——`x**2` 这种乘方写法不算。
 */
const BOLD_RE = /(?:^|[^\w*])\*\*[^\s*][^*\n]*\*\*(?![A-Za-z0-9])/m
/** 链接：`[文字](地址)`。 */
const LINK_RE = /\[[^\]\n]+\]\([^)\s]+\)/

export function looksLikeMarkdown(text: string | null | undefined): boolean {
  if (!text) return false
  const sample = text.length > SAMPLE_CHARS ? text.slice(0, SAMPLE_CHARS) : text
  // JSON 载荷不是文档：即使字符串里带着 `**` 也不渲染（会吃掉引号与缩进）
  if (/^\s*[[{]/.test(sample)) {
    try {
      JSON.parse(sample)
      return false
    } catch {
      /* 不是合法 JSON（或被截断）——继续按结构判 */
    }
  }
  const lines = sample.split('\n')
  let listLines = 0
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trimStart()
    if (HEADING_RE.test(trimmed) || FENCE_RE.test(trimmed) || TABLE_ROW_RE.test(trimmed))
      return true
    if (QUOTE_RE.test(line)) return true
    if (LIST_RE.test(line)) listLines += 1
    // `***` / `___` 整行没有歧义；`===` 只认紧跟在文字下面的那种（Setext 标题）
    if (HR_RE.test(trimmed)) return true
    if (SETEXT_RE.test(trimmed) && setextUnder(lines, i)) return true
  }
  if (listLines >= MIN_LIST_LINES) return true
  return BOLD_RE.test(sample) || LINK_RE.test(sample)
}

/** `lines[i]` 上面一行是否有文字（是 = 这条横线是 Setext 标题的下划线）。 */
function setextUnder(lines: string[], i: number): boolean {
  const prev = i > 0 ? lines[i - 1]!.trim() : ''
  return prev.length > 0 && !SETEXT_RE.test(prev)
}
