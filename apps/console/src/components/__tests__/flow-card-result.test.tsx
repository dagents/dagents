/**
 * FlowCardResult —— 流程卡片的「上次产出 + 下次触发」一行（2026-12-26）。
 *
 * 钉住：预览是指向运行现场页的链接（不是卡头按钮的一部分）；触发标签的说法
 * （下次 今天/明天 HH:MM、多个调度、到点、Webhook）；什么都没有时整行不渲染。
 */
import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { FlowCardResult } from '@/components/flow-card-result'
import { normalizeLatestOutput, normalizeTriggerInfo } from '@/lib/flow-card-result'

/** 三小时后（本地时区）——今天是「今天」还是「明天」看跑测试的时刻，两种都合法。 */
const inThreeHours = (): string => new Date(Date.now() + 3 * 3_600_000).toISOString()

describe('FlowCardResult', () => {
  it('没有产出也没有触发源：整行不渲染（新流程的卡片保持安静）', () => {
    const { container } = render(<FlowCardResult output={null} triggers={null} />)
    expect(container.querySelector('[data-testid="flow-card-result"]')).toBeNull()
    const zero = render(
      <FlowCardResult output={null} triggers={normalizeTriggerInfo({ scheduleCount: 0 })} />,
    )
    expect(zero.container.firstChild).toBeNull()
  })

  it('上次产出：两行预览 + 相对时间，整块是指向运行现场页的链接', () => {
    const output = normalizeLatestOutput({
      latestOutputRunId: 'run-9',
      latestOutputAt: new Date().toISOString(),
      latestOutputPreview: '本周竞品定价对比 三个竞品里 A 最贵',
    })
    render(<FlowCardResult output={output} triggers={null} />)
    const link = screen.getByTestId('flow-card-latest-output')
    expect(link.getAttribute('href')).toBe('/runs/run-9')
    expect(link).toHaveTextContent('上次产出 · 刚刚')
    expect(link).toHaveTextContent('本周竞品定价对比 三个竞品里 A 最贵')
    expect(screen.queryByTestId('flow-card-next-run')).toBeNull()
  })

  it('定时：标签说「下次 今天/明天 HH:MM」，悬停带调度名 / cron / 时区', () => {
    const triggers = normalizeTriggerInfo({
      scheduleCount: 1,
      scheduleName: '每周一早上',
      scheduleCron: '0 8 * * 1',
      scheduleTimezone: 'Asia/Shanghai',
      nextRunAt: inThreeHours(),
    })
    render(<FlowCardResult output={null} triggers={triggers} />)
    const chip = screen.getByTestId('flow-card-next-run')
    expect(chip.textContent).toMatch(/^定时 · 下次 (今天|明天) \d{2}:\d{2}$/)
    expect(chip.getAttribute('title')).toContain('每周一早上')
    expect(chip.getAttribute('title')).toContain('0 8 * * 1')
    expect(chip.getAttribute('title')).toContain('Asia/Shanghai')
    expect(chip.classList.contains('is-due')).toBe(false)
    expect(screen.queryByTestId('flow-card-webhook')).toBeNull()
  })

  it('定时 / Webhook 标签可点：直达画布的对应对话框（2026-12-29 产品走查第 1 轮 P2-6）', () => {
    const triggers = normalizeTriggerInfo({
      scheduleCount: 1,
      scheduleName: '每天早上',
      scheduleCron: '0 9 * * *',
      nextRunAt: inThreeHours(),
      webhookEnabled: true,
    })
    render(<FlowCardResult flowId="flow-7" output={null} triggers={triggers} />)
    const sched = screen.getByTestId('flow-card-next-run')
    expect(sched.tagName).toBe('A')
    expect(sched.getAttribute('href')).toBe('/workflows/flow-7/canvas?dialog=schedule')
    expect(screen.getByTestId('flow-card-webhook').getAttribute('href')).toBe(
      '/workflows/flow-7/canvas?dialog=webhook',
    )
    // 没有 flowId（不该发生）：退回纯标签，不是一个坏链接
    const bare = render(<FlowCardResult output={null} triggers={triggers} />)
    expect(within(bare.container).getByTestId('flow-card-next-run').tagName).toBe('SPAN')
  })

  it('等人应答（2026-12-29 产品走查第 1 轮 P1-3）：强调色标签直达那条运行的现场页；只有条数没 runId 时不出', () => {
    render(
      <FlowCardResult
        flowId="f"
        output={null}
        triggers={null}
        awaiting={{ runId: 'run-w', count: 2 }}
      />,
    )
    const tag = screen.getByTestId('flow-card-awaiting')
    expect(tag.getAttribute('href')).toBe('/runs/run-w')
    expect(tag).toHaveTextContent('2 条运行在等你应答')
    expect(tag.className).toContain('is-awaiting')
    expect(tag.getAttribute('title')).toContain('应答后')
    // 旧网关只给条数：没地方去，不出标签（整行也就不渲染）
    const blind = render(
      <FlowCardResult
        flowId="f"
        output={null}
        triggers={null}
        awaiting={{ runId: null, count: 1 }}
      />,
    )
    expect(within(blind.container).queryByTestId('flow-card-awaiting')).toBeNull()
    expect(within(blind.container).queryByTestId('flow-card-result')).toBeNull()
  })

  it('多个调度：标签带上总数；游标已到：改口「等调度器起跑」并提强调色', () => {
    const count = normalizeTriggerInfo({
      scheduleCount: 3,
      scheduleName: '早班',
      nextRunAt: inThreeHours(),
    })
    const first = render(<FlowCardResult output={null} triggers={count} />)
    expect(screen.getByTestId('flow-card-next-run').textContent).toMatch(/ · 等 3 个定时$/)
    first.unmount()

    const due = normalizeTriggerInfo({
      scheduleCount: 1,
      scheduleName: '早班',
      nextRunAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    })
    render(<FlowCardResult output={null} triggers={due} />)
    const chip = screen.getByTestId('flow-card-next-run')
    expect(chip).toHaveTextContent('定时 · 已到点，等调度器起跑')
    expect(chip.classList.contains('is-due')).toBe(true)
  })

  it('启用了调度但游标为空（表达式没有下一次）：标签退回调度名，不编造时间', () => {
    render(
      <FlowCardResult
        output={null}
        triggers={normalizeTriggerInfo({ scheduleCount: 1, scheduleName: '一次性任务' })}
      />,
    )
    expect(screen.getByTestId('flow-card-next-run')).toHaveTextContent('定时 · 一次性任务')
  })

  it('Webhook 启用：单独一个标签（没有调度也成立）', () => {
    render(
      <FlowCardResult output={null} triggers={normalizeTriggerInfo({ webhookEnabled: true })} />,
    )
    const hook = screen.getByTestId('flow-card-webhook')
    expect(hook).toHaveTextContent('Webhook')
    expect(hook.getAttribute('title')).toContain('外部系统 POST')
    expect(screen.queryByTestId('flow-card-next-run')).toBeNull()
  })
})
