/**
 * 首页卡片的「上次没起来」标签（挑刺客户第 3 轮）：调度被预算拦下 / 起跑失败，
 * 此前只在画布的定时对话框里可见——首页第一眼毫无痕迹。
 *   §1 skipped_budget → 琥珀色标签 + 本地化短语，点进画布的定时对话框（?dialog=schedule）
 *   §2 failed → 标签说「上次起跑失败」，悬停给网关原文
 *   §3 没有 issue → 不渲染
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { FlowCardResult } from '@/components/flow-card-result'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
}))

const base = {
  scheduleCount: 1,
  scheduleName: '每天九点',
  scheduleCron: '0 9 * * *',
  scheduleTimezone: 'Asia/Shanghai',
  nextRunAt: new Date(Date.now() + 3_600_000).toISOString(),
  webhookEnabled: false,
}

describe('FlowCardResult · 上次没起来', () => {
  it('§1 预算拦下：标签 + 深链定时对话框', () => {
    render(
      <FlowCardResult
        flowId="f-1"
        output={null}
        triggers={{
          ...base,
          scheduleIssue: { status: 'skipped_budget', error: '已达今日花费上限', at: null },
        }}
      />,
    )
    const chip = screen.getByTestId('flow-card-schedule-issue')
    expect(chip).toHaveTextContent('上次没起来 · 花费已达上限')
    expect(chip.getAttribute('href')).toBe('/workflows/f-1/canvas?dialog=schedule')
    expect(chip.className).toContain('is-issue')
    expect(chip.getAttribute('title')).toContain('花费上限')
  })

  it('§2 起跑失败：悬停给网关原文', () => {
    render(
      <FlowCardResult
        flowId="f-1"
        output={null}
        triggers={{
          ...base,
          scheduleIssue: { status: 'failed', error: 'run gate full', at: null },
        }}
      />,
    )
    const chip = screen.getByTestId('flow-card-schedule-issue')
    expect(chip).toHaveTextContent('上次起跑失败')
    expect(chip.getAttribute('title')).toBe('run gate full')
  })

  it('§3 没有 issue 不渲染', () => {
    render(
      <FlowCardResult flowId="f-1" output={null} triggers={{ ...base, scheduleIssue: null }} />,
    )
    expect(screen.queryByTestId('flow-card-schedule-issue')).toBeNull()
    expect(screen.getByTestId('flow-card-next-run')).toBeTruthy()
  })
})
