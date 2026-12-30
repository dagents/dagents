'use client'

/**
 * MarkdownView —— 结果正文的轻量 Markdown 渲染（2026-12-26，零依赖）。
 *
 * 运行现场页的主角是终稿，而 Agent 写出来的终稿几乎都是 Markdown（标题、
 * 列表、表格、代码块）。此前全站没有 Markdown 渲染（聊天面 2026-11 退役时
 * 连渲染一起走了），终稿只能原样显示 `#` 与 `|---|`。这里补一个够用的子集：
 *
 *   块级：标题 / 段落 / 无序与有序列表（两层）/ 引用 / 围栏代码 / 表格 / 分隔线
 *   行内：**粗体** *斜体* `代码` ~~删除线~~ [链接](url) 与裸网址
 *
 * 三条红线：
 *   - 不用 innerHTML：解析结果直接映射成 React 元素——`<script>` 之类只会作为
 *     文字显示（流程产出不可信）；
 *   - 链接只放行 http(s) / mailto / 站内相对路径，`javascript:` 等降级为纯文字；
 *     图片不加载，渲染成链接（本地优先的产品不该因为一份产出里的远程图片
 *     向外发请求）；
 *   - 不吞字：不认识的行按段落原样显示。段落里的单个换行渲染成换行
 *     （CLI 与模型的输出常一行一句，连成一段反而读不懂）。
 *
 * 不追求 CommonMark 全集——够读报告就行。块级解析是纯函数（parseMarkdown），
 * 单测直测；行内解析产出 React 节点（parseInline）。
 */
import type { ReactNode } from 'react'
import './markdown-view.css'

export interface MarkdownListItem {
  /** 0 = 顶层；1 = 嵌套（比首项多缩进 ≥ 2 空格）。更深的缩进都算第 1 层。 */
  level: 0 | 1
  /** 条目正文（续行已并入，每行一个元素）。 */
  lines: string[]
}

export type MarkdownBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; lines: string[] }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'list'; ordered: boolean; items: MarkdownListItem[] }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'table'; align: Array<'left' | 'center' | 'right'>; header: string[]; rows: string[][] }
  | { kind: 'rule' }

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)\s*$/
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.*?)\s*$/
const RULE_RE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const QUOTE_RE = /^ {0,3}>\s?(.*)$/
/** 表格分隔行：`| --- | :--: |` —— 只许出现 `-` `:` `|` 与空格，且至少一根竖线。 */
const TABLE_SEP_RE = /^ *\|?(?: *:?-+:? *\|)+ *:?-+:? *\|? *$/
const BARE_URL_RE = /^https?:\/\/[^\s<>()[\]]+/

function startsBlock(line: string): boolean {
  return (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    RULE_RE.test(line) ||
    LIST_RE.test(line) ||
    QUOTE_RE.test(line)
  )
}

/** 表格单元格式对齐：`:--` 左、`--:` 右、`:-:` 中。 */
function alignOf(cell: string): 'left' | 'center' | 'right' {
  const c = cell.trim()
  const start = c.startsWith(':')
  const end = c.endsWith(':')
  if (start && end) return 'center'
  if (end) return 'right'
  return 'left'
}

/** 一行表格 → 单元格（首尾竖线剥掉，`\|` 是转义的竖线）。 */
function splitCells(row: string): string[] {
  let s = row.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|'
      i += 1
    } else if (s[i] === '|') {
      cells.push(cur.trim())
      cur = ''
    } else {
      cur += s[i]
    }
  }
  cells.push(cur.trim())
  return cells
}

function isTableStart(lines: string[], i: number): boolean {
  const sep = lines[i + 1]
  if (sep == null || !sep.includes('|') || !TABLE_SEP_RE.test(sep)) return false
  return lines[i]!.includes('|') && splitCells(sep).length === splitCells(lines[i]!).length
}

/** 块级解析（纯函数）：文本 → 块序列。 */
export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks: MarkdownBlock[] = []
  let i = 0
  const n = lines.length
  while (i < n) {
    const line = lines[i]!
    if (line.trim() === '') {
      i += 1
      continue
    }

    const fence = FENCE_RE.exec(line)
    if (fence) {
      const marker = fence[1]!
      const code: string[] = []
      i += 1
      // 收集到配对的围栏（同种字符、不短于开栏）或文末（没闭合也不丢内容）
      while (i < n) {
        const close = FENCE_RE.exec(lines[i]!)
        if (close && close[1]![0] === marker[0] && close[1]!.length >= marker.length) break
        code.push(lines[i]!)
        i += 1
      }
      if (i < n) i += 1
      blocks.push({ kind: 'code', lang: fence[2] ?? '', code: code.join('\n') })
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      blocks.push({
        kind: 'heading',
        level: heading[1]!.length,
        text: heading[2]!.replace(/\s+#+\s*$/, '').trim(),
      })
      i += 1
      continue
    }

    if (RULE_RE.test(line)) {
      blocks.push({ kind: 'rule' })
      i += 1
      continue
    }

    if (QUOTE_RE.test(line)) {
      const quote: string[] = []
      while (i < n && QUOTE_RE.test(lines[i]!)) {
        quote.push(QUOTE_RE.exec(lines[i]!)![1]!)
        i += 1
      }
      blocks.push({ kind: 'quote', lines: quote })
      continue
    }

    if (line.includes('|') && isTableStart(lines, i)) {
      const seps = splitCells(lines[i + 1]!)
      const rows: string[][] = []
      i += 2
      while (i < n && lines[i]!.trim() !== '' && lines[i]!.includes('|')) {
        rows.push(splitCells(lines[i]!))
        i += 1
      }
      blocks.push({
        kind: 'table',
        align: seps.map(alignOf),
        header: splitCells(line),
        rows,
      })
      continue
    }

    const list = LIST_RE.exec(line)
    if (list) {
      const ordered = /\d/.test(list[2]!)
      const baseIndent = list[1]!.length
      const items: MarkdownListItem[] = []
      while (i < n) {
        const cur = lines[i]!
        const m = LIST_RE.exec(cur)
        if (m) {
          if (/\d/.test(m[2]!) !== ordered) break
          items.push({
            level: m[1]!.length >= baseIndent + 2 ? 1 : 0,
            lines: [m[3]!],
          })
          i += 1
          continue
        }
        if (cur.trim() === '') {
          // 空行：后面还缩进着（松散列表的续行）或还是条目才继续
          const next = lines[i + 1]
          if (next != null && (/^\s{2,}\S/.test(next) || LIST_RE.test(next))) {
            i += 1
            continue
          }
          break
        }
        if (/^\s{2,}\S/.test(cur) && items.length > 0) {
          items[items.length - 1]!.lines.push(cur.trim())
          i += 1
          continue
        }
        break
      }
      if (items.length > 0) {
        blocks.push({ kind: 'list', ordered, items })
        continue
      }
    }

    // 段落：到空行或下一个块级起点为止
    const para: string[] = [line]
    i += 1
    while (i < n && lines[i]!.trim() !== '' && !startsBlock(lines[i]!) && !isTableStart(lines, i)) {
      para.push(lines[i]!)
      i += 1
    }
    blocks.push({ kind: 'paragraph', lines: para })
  }
  return blocks
}

// ── 行内 ──────────────────────────────────────────────────────────────────

/** 链接地址白名单：http(s) / mailto / 站内路径；其余（javascript:、data: …）→ null。 */
export function safeHref(url: string): string | null {
  const u = url.trim()
  if (/^(https?:|mailto:)/i.test(u)) return u
  if (u.startsWith('/') && !u.startsWith('//')) return u
  return null
}

/** 内容里落单的分隔符个数（与相邻同类字符成对的不算；转义过的不算）。 */
function loneDelims(content: string, ch: string): number {
  let count = 0
  for (let k = 0; k < content.length; k++) {
    if (content[k] !== ch || content[k - 1] === '\\') continue
    if (content[k + 1] === ch) {
      k += 1
      continue
    }
    count += 1
  }
  return count
}

/**
 * 找强调的收尾定界符：内容非空、首尾不是空白（否则 `a * b * c` 会被当成斜体）；
 * 单个下划线后面不能挨着单词字符（snake_case_name 不是斜体）；双字符定界符还
 * 要求内容里落单的同类分隔符成对——`**a *b***` 的收尾是最后两颗星，不是前两颗
 * （否则里面的斜体被截断）。候选位置逐个右移一格（`***` 里藏着两个 `**`）。
 */
function emphasisCloser(text: string, from: number, delim: string): number {
  let end = text.indexOf(delim, from)
  while (end !== -1) {
    const content = text.slice(from, end)
    const ok =
      content !== '' &&
      !content.includes('\n') &&
      !/^\s|\s$/.test(content) &&
      !(delim === '_' && /[\w]/.test(text[end + 1] ?? ''))
    const balanced = delim.length === 1 || loneDelims(content, delim[0]!) % 2 === 0
    if (ok && balanced) return end
    end = text.indexOf(delim, end + 1)
  }
  return -1
}

/** `[文字](地址 "标题")` 的三段：地址取到第一个空白为止（标题丢弃），括号配对
 *  （地址里可以带括号，如维基链接）。`labelStart` 是 `[` 后一个位置。 */
function linkParts(
  text: string,
  labelStart: number,
): { label: string; url: string; end: number } | null {
  const close = text.indexOf('](', labelStart)
  if (close === -1) return null
  let depth = 1
  let j = close + 2
  for (; j < text.length && depth > 0; j++) {
    if (text[j] === '(') depth += 1
    else if (text[j] === ')') depth -= 1
  }
  if (depth !== 0) return null
  const url = text.slice(close + 2, j - 1).split(/\s+/)[0] ?? ''
  return { label: text.slice(labelStart, close), url, end: j }
}

/** 行内解析：文本 → React 节点（代码 / 粗体 / 斜体 / 删除线 / 链接 / 换行）。 */
export function parseInline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let buf = ''
  const flush = (): void => {
    if (buf) {
      out.push(buf)
      buf = ''
    }
  }
  const push = (node: ReactNode): void => {
    flush()
    out.push(node)
  }
  let i = 0
  while (i < text.length) {
    const ch = text[i]!

    // 反斜杠转义：\* \_ \` \| \\ …
    if (ch === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!|~>]/.test(text[i + 1]!)) {
      buf += text[i + 1]!
      i += 2
      continue
    }

    // 代码片段：反引号串定界，内容原样
    if (ch === '`') {
      const run = text.slice(i).match(/^`+/)![0]
      const end = text.indexOf(run, i + run.length)
      if (end !== -1) {
        const code = text.slice(i + run.length, end)
        push(<code key={out.length}>{code}</code>)
        i = end + run.length
        continue
      }
    }

    // 图片：不加载，渲染成链接（alt 做文字）
    if (ch === '!' && text[i + 1] === '[') {
      const parts = linkParts(text, i + 2)
      if (parts) {
        push(linkNode(parts.label, parts.url, out.length))
        i = parts.end
        continue
      }
    }

    // 链接 [文字](地址)
    if (ch === '[') {
      const parts = linkParts(text, i + 1)
      if (parts) {
        push(linkNode(parts.label, parts.url, out.length))
        i = parts.end
        continue
      }
    }

    // 裸网址
    if (ch === 'h' && BARE_URL_RE.test(text.slice(i))) {
      const m = BARE_URL_RE.exec(text.slice(i))!
      // 句尾标点不算地址的一部分
      const url = m[0].replace(/[.,;:!?。，；：！？）】》」』]+$/, '')
      push(linkNode(url, url, out.length))
      i += url.length
      continue
    }

    // 粗体 **x** / __x__
    if ((ch === '*' || ch === '_') && text[i + 1] === ch) {
      const end = emphasisCloser(text, i + 2, ch + ch)
      if (end !== -1) {
        push(<strong key={out.length}>{parseInline(text.slice(i + 2, end))}</strong>)
        i = end + 2
        continue
      }
    }
    // 斜体 *x* / _x_
    if (ch === '*' || ch === '_') {
      const prevIsWord = i > 0 && /[\w]/.test(text[i - 1]!)
      if (ch === '*' || !prevIsWord) {
        const end = emphasisCloser(text, i + 1, ch)
        if (end !== -1) {
          push(<em key={out.length}>{parseInline(text.slice(i + 1, end))}</em>)
          i = end + 1
          continue
        }
      }
    }
    // 删除线 ~~x~~
    if (ch === '~' && text[i + 1] === '~') {
      const end = emphasisCloser(text, i + 2, '~~')
      if (end !== -1) {
        push(<del key={out.length}>{parseInline(text.slice(i + 2, end))}</del>)
        i = end + 2
        continue
      }
    }

    buf += ch
    i += 1
  }
  flush()
  return out
}

function linkNode(label: string, url: string, key: number): ReactNode {
  const href = safeHref(url)
  // 文字本身就是网址（裸网址自动成链）时不再递归解析——否则又匹配到裸网址，无限递归
  const children = label ? (label === url ? label : parseInline(label)) : url
  if (!href) return <span key={key}>{children}</span>
  if (href.startsWith('/')) {
    return (
      <a key={key} href={href}>
        {children}
      </a>
    )
  }
  return (
    <a key={key} href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

/** 多行正文 → 行内节点，行间换行（段落与引用共用）。 */
function inlineLines(lines: string[]): ReactNode[] {
  const out: ReactNode[] = []
  lines.forEach((line, idx) => {
    if (idx > 0) out.push(<br key={`br-${idx}`} />)
    for (const node of parseInline(line)) out.push(node)
  })
  return out
}

function renderBlock(block: MarkdownBlock, key: number): ReactNode {
  switch (block.kind) {
    case 'heading': {
      const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      return <Tag key={key}>{parseInline(block.text)}</Tag>
    }
    case 'paragraph':
      return <p key={key}>{inlineLines(block.lines)}</p>
    case 'code':
      return (
        <pre key={key}>
          <code data-lang={block.lang || undefined}>{block.code}</code>
        </pre>
      )
    case 'rule':
      return <hr key={key} />
    case 'quote':
      return <blockquote key={key}>{inlineLines(block.lines)}</blockquote>
    case 'list':
      return <List key={key} ordered={block.ordered} items={block.items} />
    case 'table':
      return (
        <div key={key} className="md-table-wrap">
          <table>
            <thead>
              <tr>
                {block.header.map((cell, ci) => (
                  <th key={ci} className={`md-align-${block.align[ci] ?? 'left'}`}>
                    {parseInline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, ri) => (
                <tr key={ri}>
                  {block.header.map((_, ci) => (
                    <td key={ci} className={`md-align-${block.align[ci] ?? 'left'}`}>
                      {parseInline(row[ci] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
  }
}

/**
 * 列表：顶层条目各占一个 li，紧随其后的嵌套条目收进它的子列表。递归时子条目
 * 重新当作顶层传入（层级是相对的），否则会被「只留顶层」的过滤清空。
 */
function List({ ordered, items }: { ordered: boolean; items: MarkdownListItem[] }): ReactNode {
  const Tag = ordered ? 'ol' : 'ul'
  const out: ReactNode[] = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    const children: MarkdownListItem[] = []
    while (i + 1 < items.length && items[i + 1]!.level === 1) {
      i += 1
      children.push({ ...items[i]!, level: 0 })
    }
    out.push(
      <li key={i}>
        {inlineLines(it.lines)}
        {children.length > 0 ? <List ordered={ordered} items={children} /> : null}
      </li>,
    )
  }
  return <Tag>{out}</Tag>
}

/** 渲染一段 Markdown 正文。`className` 追加在 `.prose` 之外（版面由使用方定）。 */
export function MarkdownView({
  text,
  className,
}: {
  text: string
  className?: string
}): React.ReactElement {
  return (
    <div className={className ? `prose ${className}` : 'prose'} data-testid="markdown-view">
      {parseMarkdown(text).map(renderBlock)}
    </div>
  )
}

export default MarkdownView
