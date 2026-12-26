/**
 * MarkdownView —— 结果正文的轻量 Markdown 渲染（2026-12-26，零依赖）。
 *
 * 钉住三件事：
 *   1. 块级解析（纯函数 parseMarkdown）：标题 / 段落 / 列表（两层）/ 引用 /
 *      围栏代码 / 表格（对齐、转义竖线）/ 分隔线；不吞字——不认识的行进段落；
 *   2. 行内渲染：粗体 / 斜体 / 代码 / 删除线 / 链接 / 裸网址；歧义写法
 *      （snake_case、`2 * 3 * 4`）保持原样；
 *   3. 安全：不走 innerHTML——HTML 标签当文字显示；`javascript:` 链接降级为
 *      纯文字；图片不加载（渲染成链接）。
 */
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { MarkdownView, parseInline, parseMarkdown, safeHref } from '@/components/markdown-view'

describe('parseMarkdown（块级）', () => {
  it('标题（含收尾 #）、段落多行、分隔线', () => {
    expect(parseMarkdown('# 报告\r\n\r\n第一行\n第二行\r\n\r\n---\r\n\r\n## 小结 ##\r')).toEqual([
      { kind: 'heading', level: 1, text: '报告' },
      { kind: 'paragraph', lines: ['第一行', '第二行'] },
      { kind: 'rule' },
      { kind: 'heading', level: 2, text: '小结' },
    ])
  })

  it('围栏代码：带语言、内容原样（Markdown 与 HTML 都不被解析）；没闭合也不丢内容', () => {
    const blocks = parseMarkdown(
      '```ts\nconst a = 1 // **不是粗体**\n<script>x</script>\n```\n文字',
    )
    expect(blocks[0]).toEqual({
      kind: 'code',
      lang: 'ts',
      code: 'const a = 1 // **不是粗体**\n<script>x</script>',
    })
    expect(blocks[1]).toEqual({ kind: 'paragraph', lines: ['文字'] })
    expect(parseMarkdown('```\n没闭合')[0]).toEqual({ kind: 'code', lang: '', code: '没闭合' })
    // 代码里的 ``` 行不结束外层（开栏更长）
    expect(parseMarkdown('````\n```\n仍在一起\n````')[0]).toEqual({
      kind: 'code',
      lang: '',
      code: '```\n仍在一起',
    })
  })

  it('列表：无序 + 两层嵌套 + 续行；有序列表；空行后接条目仍是同一个列表', () => {
    expect(
      parseMarkdown('- 第一项\n  续行\n  - 子项 a\n  - 子项 b\n- 第二项\n\n1. 一\n2. 二'),
    ).toEqual([
      {
        kind: 'list',
        ordered: false,
        items: [
          { level: 0, lines: ['第一项', '续行'] },
          { level: 1, lines: ['子项 a'] },
          { level: 1, lines: ['子项 b'] },
          { level: 0, lines: ['第二项'] },
        ],
      },
      {
        kind: 'list',
        ordered: true,
        items: [
          { level: 0, lines: ['一'] },
          { level: 0, lines: ['二'] },
        ],
      },
    ])
  })

  it('引用：连续的 > 行合成一块；空行结束', () => {
    expect(parseMarkdown('> 第一行\n> 第二行\n\n后文')).toEqual([
      { kind: 'quote', lines: ['第一行', '第二行'] },
      { kind: 'paragraph', lines: ['后文'] },
    ])
  })

  it('表格：表头 / 对齐 / 行；`\\|` 是单元格里的竖线；表格后空行收尾', () => {
    expect(parseMarkdown('| 名称 | 价格 |\n|:--|--:|\n| a \\| b | 1 |\n| c | 2 |\n\n后文')).toEqual(
      [
        {
          kind: 'table',
          align: ['left', 'right'],
          header: ['名称', '价格'],
          rows: [
            ['a | b', '1'],
            ['c', '2'],
          ],
        },
        { kind: 'paragraph', lines: ['后文'] },
      ],
    )
    expect(parseMarkdown('| a | b |\n|:-:|:-:|\n| 1 | 2 |')[0]).toMatchObject({
      align: ['center', 'center'],
    })
  })

  it('不吞字：不是标题 / 分隔线 / 表格的行都进段落', () => {
    expect(parseMarkdown('#没有空格不是标题')).toEqual([
      { kind: 'paragraph', lines: ['#没有空格不是标题'] },
    ])
    // 段落里的 `a | b` 不带分隔行 → 不是表格
    expect(parseMarkdown('a | b\n- x')).toEqual([
      { kind: 'paragraph', lines: ['a | b'] },
      { kind: 'list', ordered: false, items: [{ level: 0, lines: ['x'] }] },
    ])
    expect(parseMarkdown('-- 两横不是分隔线')).toEqual([
      { kind: 'paragraph', lines: ['-- 两横不是分隔线'] },
    ])
  })
})

describe('parseInline / 渲染（行内）', () => {
  const html = (text: string): string => render(<MarkdownView text={text} />).container.innerHTML

  it('粗体 / 斜体 / 代码 / 删除线可以嵌套', () => {
    expect(html('**粗体** *斜体* `代码` ~~删除~~ **粗体里 *套斜体***')).toBe(
      '<div class="prose" data-testid="markdown-view"><p><strong>粗体</strong> <em>斜体</em> <code>代码</code> <del>删除</del> <strong>粗体里 <em>套斜体</em></strong></p></div>',
    )
    // 代码里的标记原样
    expect(html('`**不是粗体**`')).toContain('<code>**不是粗体**</code>')
    // 反斜杠转义
    expect(html('\\*不是斜体\\*')).toContain('<p>*不是斜体*</p>')
  })

  it('歧义写法保持原样：snake_case、乘法、两侧空格的星号', () => {
    expect(html('my_var_name 与 2 * 3 * 4 与 a * b * c')).toContain(
      '<p>my_var_name 与 2 * 3 * 4 与 a * b * c</p>',
    )
  })

  it('链接：http(s) 新标签页打开；站内路径不带 target；文字为空时用地址', () => {
    expect(html('[官网](https://example.com "x")')).toContain('href="https://example.com"')
    expect(html('[官网](https://example.com)')).toContain('target="_blank"')
    expect(html('[官网](https://example.com)')).toContain('rel="noopener noreferrer"')
    expect(html('[设置](/settings)')).toContain('<a href="/settings">设置</a>')
    expect(html('[](https://example.com)')).toContain('>https://example.com</a>')
    // 裸网址自动成链；句尾标点不算地址
    expect(html('见 https://example.com/x。')).toContain('<a href="https://example.com/x"')
    expect(html('见 https://example.com/x。')).toContain('</a>。')
  })

  it('安全：HTML 当文字显示、危险协议不成链、图片不加载', () => {
    const { container } = render(
      <MarkdownView text={'<script>alert(1)</script> <img src=x onerror=alert(2)>'} />,
    )
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('<script>alert(1)</script>')
    expect(container.textContent).toContain('<img src=x onerror=alert(2)>')

    const bad = render(<MarkdownView text="[点我](javascript:alert(1))" />)
    expect(bad.container.querySelector('a')).toBeNull()
    expect(bad.container.textContent).toContain('点我')

    const img = render(<MarkdownView text="![示意图](https://example.com/a.png)" />)
    expect(img.container.querySelector('img')).toBeNull()
    expect(img.container.querySelector('a')?.getAttribute('href')).toBe('https://example.com/a.png')
  })

  it('safeHref：只放行 http(s) / mailto / 站内路径', () => {
    expect(safeHref(' https://a.b ')).toBe('https://a.b')
    expect(safeHref('mailto:a@b.c')).toBe('mailto:a@b.c')
    expect(safeHref('/runs')).toBe('/runs')
    expect(safeHref('//evil.com')).toBeNull()
    expect(safeHref('javascript:alert(1)')).toBeNull()
    expect(safeHref('data:text/html,x')).toBeNull()
  })

  it('段内换行渲染成 <br>；列表两层、表格、代码块、引用都有对应结构', () => {
    const { container } = render(
      <MarkdownView
        text={
          '# 标题\n\n一\n二\n\n- 项\n  - 子项\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> 引用\n\n```js\nx\n```\n\n---'
        }
      />,
    )
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect(container.querySelectorAll('p br')).toHaveLength(1)
    expect(container.querySelectorAll('ul > li > ul > li')).toHaveLength(1)
    expect(container.querySelectorAll('table tbody tr td')).toHaveLength(2)
    expect(container.querySelector('th:nth-child(2)')?.className).toBe('md-align-left')
    expect(container.querySelector('pre code')?.textContent).toBe('x')
    expect(container.querySelector('blockquote')?.textContent).toBe('引用')
    expect(container.querySelector('hr')).not.toBeNull()
  })

  it('parseInline：全是文字时返回字符串节点（不产生多余元素）', () => {
    expect(parseInline('纯文字')).toEqual(['纯文字'])
  })
})
