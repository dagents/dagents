/**
 * looksLikeMarkdown —— 「这段正文该按 Markdown 渲染吗」。
 *
 * 两头都要钉：Agent 写的文档（标题 / 列表 / 表格 / 加粗 / 链接 / 代码块）要认出来；
 * 纯文本、JSON、日志不能被硬套渲染（会吃掉缩进、把 JSON 里的 `*` 当记号）。
 */
import { describe, it, expect } from 'vitest'
import { looksLikeMarkdown } from '@/lib/markdown-detect'

describe('looksLikeMarkdown', () => {
  it('明确的 Markdown 结构 → 渲染', () => {
    expect(looksLikeMarkdown('# 本周竞品定价对比\n\n正文。')).toBe(true)
    expect(looksLikeMarkdown('## 二级标题')).toBe(true)
    expect(looksLikeMarkdown('| 产品 | 价格 |\n| --- | --- |\n| A | $10 |')).toBe(true)
    expect(looksLikeMarkdown('说明：\n```ts\nconst a = 1\n```')).toBe(true)
    expect(looksLikeMarkdown('```bash\nopen .\n```')).toBe(true)
    expect(looksLikeMarkdown('要点：\n- 第一项\n- 第二项')).toBe(true)
    expect(looksLikeMarkdown('步骤：\n1. 先做这个\n2. 再做那个')).toBe(true)
    expect(
      looksLikeMarkdown('规划已完成。**所有涉及现有代码的假设均已显式标注**，下游先核对。'),
    ).toBe(true)
    expect(looksLikeMarkdown('见 [定价页](https://example.com/pricing)。')).toBe(true)
    expect(looksLikeMarkdown('> 引用一句话')).toBe(true)
    expect(looksLikeMarkdown('标题\n====\n\n正文')).toBe(true)
    // 「文字换行后紧跟 ---」在规范里也是标题，但日志里太常见——不认（见下）
    expect(looksLikeMarkdown('审查结论\n---\n\n放行')).toBe(false)
    expect(looksLikeMarkdown('上\n\n***\n\n下')).toBe(true)
    // 中文句子里加粗前面没有空格
    expect(looksLikeMarkdown('规划已完成。**所有假设均已显式标注**，下游先核对。')).toBe(true)
  })

  it('三步开发链的真实节点输出（带加粗、反引号、列表的摘要）→ 渲染', () => {
    const text =
      '上游规划已读。工作目录确认只有 `docs/requirements.md`，真实代码仍不在场。摘要：\n\n' +
      '**模块划分**（继承上游「不搞分层」原则）\n- **纯函数区**：`isValidDate` / `normalizeDue`\n- **CLI 层**：只做参数解析'
    expect(looksLikeMarkdown(text)).toBe(true)
  })

  it('纯文本：不渲染（缩进与空白要原样保留）', () => {
    expect(looksLikeMarkdown('本周完成三件事，下周继续。')).toBe(false)
    expect(looksLikeMarkdown('第一行\n第二行\n\n第三行')).toBe(false)
    expect(looksLikeMarkdown('对比报告：竞品 A 最便宜')).toBe(false)
    // 一行 `- ` 可能只是破折号；一对孤立的 `*`、一个 `#5`、`#pragma` 都不是结构
    expect(looksLikeMarkdown('- 就这一行像列表')).toBe(false)
    expect(looksLikeMarkdown('2 * 3 * 4')).toBe(false)
    expect(looksLikeMarkdown('#5 已合并')).toBe(false)
    expect(looksLikeMarkdown('#pragma once')).toBe(false)
    // a**b 这种写法不是加粗
    expect(looksLikeMarkdown('x**2 + y**2')).toBe(false)
  })

  it('JSON 载荷不渲染——字符串里带着 `**` 也不行（会吃掉引号与缩进）', () => {
    expect(looksLikeMarkdown('{"text":"要点 **加粗**","n":1}')).toBe(false)
    expect(looksLikeMarkdown('[{"a":1},{"b":2}]')).toBe(false)
    expect(looksLikeMarkdown('  {\n    "ok": true\n  }')).toBe(false)
  })

  it('日志 / 邮件式的分隔线不算 Markdown', () => {
    expect(looksLikeMarkdown('第一步完成\n---\n第二步完成\n---\n第三步完成')).toBe(false)
    expect(looksLikeMarkdown('任务 A\n\n---\n\n任务 B')).toBe(false)
    expect(
      looksLikeMarkdown('2026-12-26 12:00:00 info started\n-----\n2026-12-26 12:00:01 info done'),
    ).toBe(false)
  })

  it('空值 → 不渲染；超长文本只看开头一段', () => {
    expect(looksLikeMarkdown(null)).toBe(false)
    expect(looksLikeMarkdown(undefined)).toBe(false)
    expect(looksLikeMarkdown('')).toBe(false)
    expect(looksLikeMarkdown('   \n\n')).toBe(false)
    expect(looksLikeMarkdown(`${'# 标题\n\n'}${'正文。'.repeat(10_000)}`)).toBe(true)
  })
})
