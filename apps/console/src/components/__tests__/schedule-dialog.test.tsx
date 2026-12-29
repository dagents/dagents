import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ScheduleDialog } from '@/components/canvas/schedule-dialog'
import { I18nProvider } from '@/i18n'
import type { FlowSchedule } from '@/lib/flow-triggers'

/**
 * ScheduleDialog（画布「定时」）组件测试：
 *   §1 关着不渲染、不发请求
 *   §2 空清单 → 自动摊开新建表单
 *   §3 cron 即时预览：非法表达式内联报错 + 禁用提交；合法 → 未来 5 次
 *   §4 新建 → POST 请求体 → 入清单（下次运行为时刻）
 *   §5 清单行：上次触发五态（已起跑 / 补跑 / 已跳过两种原因 / 起跑失败 + 原因）
 *              + 非缺省交付策略的标签
 *   §9 交付策略：两个开关的缺省值、进请求体、编辑态回填
 *   §6 启停开关 → PATCH { enabled } → 停用后「下次运行」清空
 *   §7 删除（confirm → DELETE）
 *   §8 网关 400 的 error + detail 两段内联展示；带 cron 机器码（code / reason /
 *      params）时按码出本地化人话（§8b），预览报错同理（§3b）
 *
 * useDirectories 用替身；fetch 桩是一只带状态的小网关（清单可增删改）。
 */

const FLOW = '11111111-1111-4111-8111-111111111111'
const DIRS = [
  { id: 'd1', path: '/p1', name: 'Dir One' },
  { id: 'd2', path: '/p2', name: 'Dir Two' },
]

vi.mock('@/components/use-directories', () => ({
  useDirectories: () => ({
    directories: DIRS,
    loading: false,
    error: null,
    reload: vi.fn(),
    upsert: vi.fn(),
  }),
}))

interface Call {
  url: URL
  method: string
  body: string
}

interface Gateway {
  schedules: FlowSchedule[]
  /** 新建时回的错误（status + 网关信封，可带 cron 机器码）；null = 正常 201。 */
  createError: {
    status: number
    error: string
    detail?: string
    code?: string
    reason?: string
    params?: Record<string, string | number>
  } | null
  /** 预览端点直接失败（非 2xx）。 */
  previewDown: boolean
  /** 非法表达式时预览回的机器字段（覆盖默认的「只有 error」形态）。 */
  previewIssue: {
    code: string
    reason: string
    params: Record<string, string | number>
    detail?: string
  } | null
}

function schedule(partial: Partial<FlowSchedule> & { id: string }): FlowSchedule {
  return {
    flowId: FLOW,
    name: '',
    cron: '0 9 * * *',
    timezone: '',
    input: null,
    directoryId: null,
    enabled: true,
    nextRunAt: '2026-12-01T01:00:00.000Z',
    lastRunAt: null,
    lastRunId: null,
    lastStatus: null,
    lastError: null,
    catchUp: 'skip',
    overlap: 'skip',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...partial,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const PREVIEW_TIMES = [
  '2026-12-01T01:00:00.000Z',
  '2026-12-02T01:00:00.000Z',
  '2026-12-03T01:00:00.000Z',
  '2026-12-04T01:00:00.000Z',
  '2026-12-05T01:00:00.000Z',
]

function installGateway(initial: FlowSchedule[] = []): { gw: Gateway; calls: Call[] } {
  const gw: Gateway = {
    schedules: initial,
    createError: null,
    previewDown: false,
    previewIssue: null,
  }
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : ''
      calls.push({ url, method, body })
      const p = url.pathname
      if (p === `/api/workflows/${FLOW}/schedules` && method === 'GET') {
        return json({ success: true, data: { schedules: gw.schedules } })
      }
      if (p === `/api/workflows/${FLOW}/schedules` && method === 'POST') {
        if (gw.createError)
          return json({ success: false, ...gw.createError }, gw.createError.status)
        const parsed = JSON.parse(body) as Partial<FlowSchedule> & {
          cron: string
          name: string
          enabled: boolean
        }
        const created = schedule({
          id: `s-${gw.schedules.length + 1}`,
          cron: parsed.cron,
          name: parsed.name,
          enabled: parsed.enabled,
          catchUp: parsed.catchUp ?? 'skip',
          overlap: parsed.overlap ?? 'skip',
          nextRunAt: parsed.enabled ? '2026-12-01T01:00:00.000Z' : null,
        })
        gw.schedules = [...gw.schedules, created]
        return json({ success: true, data: { schedule: created } }, 201)
      }
      if (p === '/api/schedules/preview') {
        if (gw.previewDown) return json({ success: false, error: 'gateway unavailable' }, 502)
        const { cron, timezone = '' } = JSON.parse(body) as { cron: string; timezone?: string }
        // 时区：空 = 网关本地；否则要像真的 IANA 区名（真实网关用 Intl 认）。
        // 「UTC」本身合法——CI 跑在 UTC 上，表单缺省的浏览器时区名就是它
        if (
          timezone &&
          !/^(UTC|GMT|(Asia|America|Europe|Africa|Australia|Pacific|Etc)\/[A-Za-z_+0-9-]+)$/.test(
            timezone,
          )
        )
          return json({
            success: true,
            data: {
              valid: false,
              next: [],
              code: 'invalid_timezone',
              reason: 'unparseable',
              params: { timezone },
              error: '时区名不认识',
            },
          })
        // 认每天 / 每周（星期列表）/ 每隔 N 分钟或小时——与白话选择器生成的形状一致
        const valid =
          /^(\d{1,2} \d{1,2} \* \* (\*|[\d,]+)|\*\/\d{1,2} \* \* \* \*|0 \*\/\d{1,2} \* \* \*)$/.test(
            cron,
          )
        if (valid)
          return json({ success: true, data: { valid: true, next: PREVIEW_TIMES, error: null } })
        if (gw.previewIssue)
          return json({
            success: true,
            data: { valid: false, next: [], error: '网关中文原文', ...gw.previewIssue },
          })
        return json({
          success: true,
          data: { valid: false, next: [], error: 'Unexpected character' },
        })
      }
      const sched = p.match(/^\/api\/schedules\/([^/]+)$/)
      if (sched) {
        const id = sched[1]!
        if (method === 'PATCH') {
          const patch = JSON.parse(body) as Partial<FlowSchedule>
          gw.schedules = gw.schedules.map((s) =>
            s.id === id
              ? {
                  ...s,
                  ...patch,
                  nextRunAt: patch.enabled === false ? null : s.nextRunAt,
                }
              : s,
          )
          const hit = gw.schedules.find((s) => s.id === id)
          return hit
            ? json({ success: true, data: { schedule: hit } })
            : json({ success: false, error: 'schedule not found' }, 404)
        }
        if (method === 'DELETE') {
          gw.schedules = gw.schedules.filter((s) => s.id !== id)
          return json({ success: true, data: { id, deleted: true } })
        }
      }
      return json({ success: false, error: `stub miss ${method} ${p}` }, 404)
    }),
  )
  return { gw, calls }
}

const cronInput = (): HTMLElement => screen.getByLabelText('cron 表达式')

beforeEach(() => {
  localStorage.removeItem('dagents.canvas.runDir')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ScheduleDialog — §1 开合', () => {
  it('open=false：不渲染、不发请求', () => {
    const { calls } = installGateway()
    const { container } = render(
      <ScheduleDialog open={false} onClose={() => {}} flowId={FLOW} flowName="F" />,
    )
    expect(container).toBeEmptyDOMElement()
    expect(calls).toHaveLength(0)
  })

  it('打开即拉清单；Esc / 关闭钮关闭', async () => {
    installGateway([schedule({ id: 's-1', name: '晨报' })])
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={onClose} flowId={FLOW} flowName="F" />)
    await screen.findByText('晨报')
    const keydown = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    document.dispatchEvent(keydown)
    expect(onClose).toHaveBeenCalledTimes(1)
    // 头部 × 与底部「关闭」同名 —— 点底部那枚
    await user.click(screen.getAllByRole('button', { name: '关闭' })[1]!)
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('ScheduleDialog — §2 空清单', () => {
  it('没有调度：提示语 + 自动摊开新建表单', async () => {
    installGateway()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('还没有定时配置。')
    expect(screen.getByTestId('schedule-form')).toBeInTheDocument()
    expect(screen.getByText('新建定时', { selector: '.form-section-label' })).toBeInTheDocument()
    expect(within(screen.getByTestId('cron-preview')).getByText(/即时预览/)).toBeInTheDocument()
  })
})

describe('ScheduleDialog — §3 cron 即时预览', () => {
  it('非法表达式：防抖后内联报错（role=alert）+ 输入框标 invalid + 提交禁用', async () => {
    const { calls } = installGateway()
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('还没有定时配置。')
    await user.type(cronInput(), 'every tuesday')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Unexpected character')
    expect(screen.getByTestId('cron-preview')).toHaveAttribute('data-state', 'invalid')
    expect(cronInput()).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: '创建' })).toBeDisabled()
    // 防抖：连续击键只打一次预览
    expect(calls.filter((c) => c.url.pathname === '/api/schedules/preview')).toHaveLength(1)
  })

  it('合法表达式：未来 5 次触发时刻 + 时区标注；提交可用', async () => {
    installGateway()
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('还没有定时配置。')
    await user.type(cronInput(), '0 9 * * *')
    await waitFor(() =>
      expect(screen.getByTestId('cron-preview')).toHaveAttribute('data-state', 'valid'),
    )
    expect(screen.getAllByTestId('cron-preview-list').length).toBe(1)
    expect(within(screen.getByTestId('cron-preview-list')).getAllByRole('listitem')).toHaveLength(5)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '创建' })).toBeEnabled()
  })

  it('空表达式：不调预览，给填写提示', async () => {
    const { calls } = installGateway()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('还没有定时配置。')
    expect(within(screen.getByTestId('cron-preview')).getByText(/即时预览/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '创建' })).toBeDisabled()
    expect(calls.filter((c) => c.url.pathname === '/api/schedules/preview')).toHaveLength(0)
  })

  it('预览端点失败：提示「不可用」但不拦提交（交给网关 400 兜底）', async () => {
    const { gw } = installGateway()
    gw.previewDown = true
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('还没有定时配置。')
    await user.type(cronInput(), '0 9 * * *')
    await screen.findByText('预览不可用 —— 提交时由网关校验。')
    expect(screen.getByRole('button', { name: '创建' })).toBeEnabled()
  })
})

describe('ScheduleDialog — §4 新建', () => {
  it('填名称 + cron + 输入 → 创建 → POST 新建体 → 入清单且带下次运行时刻；onChanged 被调', async () => {
    const { gw, calls } = installGateway()
    const onChanged = vi.fn()
    const user = userEvent.setup()
    render(
      <ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" onChanged={onChanged} />,
    )
    await screen.findByText('还没有定时配置。')
    await user.type(screen.getByLabelText('名称'), '晨报')
    await user.type(cronInput(), '0 9 * * *')
    await user.type(screen.getByLabelText('运行输入'), '今日简报')
    await waitFor(() => expect(screen.getByRole('button', { name: '创建' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: '创建' }))

    const item = await screen.findByTestId('sched-next')
    // 时刻串随浏览器 locale 变（zh-CN「12/01 01:00」/ en-US「12/01, 01:00」）
    expect(item).toHaveTextContent(/\d{2}\D\d{2}\D+\d{2}:\d{2}/)
    expect(screen.getByText('晨报')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST' && c.url.pathname.endsWith('/schedules'))!
    expect(JSON.parse(post.body)).toEqual({
      cron: '0 9 * * *',
      name: '晨报',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      input: '今日简报',
      // 目录缺省不再是「无目录」：没有记忆值时取清单第一个（2026-12-26 产品走查）
      directoryId: 'd1',
      enabled: true,
      // 交付策略缺省：不补跑、上一轮没完就跳过
      catchUp: 'skip',
      overlap: 'skip',
    })
    expect(gw.schedules).toHaveLength(1)
    expect(onChanged).toHaveBeenCalled()
    // 建完表单收起，只剩清单
    expect(screen.queryByTestId('schedule-form')).not.toBeInTheDocument()
  })

  it('目录缺省沿用画布记住的运行目录；新建体里带 directoryId', async () => {
    localStorage.setItem('dagents.canvas.runDir', 'd2')
    const { calls } = installGateway()
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('还没有定时配置。')
    expect(screen.getByLabelText('项目目录')).toHaveValue('d2')
    await user.type(cronInput(), '0 9 * * *')
    await waitFor(() => expect(screen.getByRole('button', { name: '创建' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: '创建' }))
    await screen.findByTestId('sched-next')
    const post = calls.find((c) => c.method === 'POST' && c.url.pathname.endsWith('/schedules'))!
    expect(JSON.parse(post.body).directoryId).toBe('d2')
  })
})

describe('ScheduleDialog — §5 清单行', () => {
  it('上次触发：起跑失败亮原因；已跳过带说明；从未触发如实', async () => {
    installGateway([
      schedule({
        id: 's-1',
        name: 'A',
        lastStatus: 'failed',
        lastError: '并发运行已达上限（8）',
        lastRunAt: '2026-11-01T00:00:00.000Z',
      }),
      schedule({
        id: 's-2',
        name: 'B',
        lastStatus: 'skipped',
        lastRunAt: '2026-11-01T00:00:00.000Z',
      }),
      schedule({ id: 's-3', name: 'C' }),
    ])
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('A')
    const a = document.querySelector('[data-schedule-id="s-1"]') as HTMLElement
    expect(within(a).getByTestId('sched-last')).toHaveTextContent('起跑失败')
    expect(within(a).getByText('并发运行已达上限（8）')).toBeInTheDocument()
    const b = document.querySelector('[data-schedule-id="s-2"]') as HTMLElement
    expect(within(b).getByTestId('sched-last')).toHaveTextContent('已跳过')
    expect(within(b).getByTestId('sched-last')).toHaveTextContent('不补跑')
    const c = document.querySelector('[data-schedule-id="s-3"]') as HTMLElement
    expect(within(c).getByTestId('sched-last')).toHaveTextContent('从未触发')
  })

  it('上次触发：补跑带原定时刻与迟到时长；上一轮仍在进行而跳过有单独说明（案例盈利轮 R4）', async () => {
    installGateway([
      schedule({
        id: 's-1',
        name: 'A',
        lastStatus: 'catch_up',
        lastError: '补跑：原定 2026-12-13T14:43:06.560Z，迟到 120 分钟',
        lastRunAt: '2026-11-01T00:00:00.000Z',
        lastRunId: '11111111-2222-4333-8444-555555555555',
        catchUp: 'run_once',
      }),
      schedule({
        id: 's-2',
        name: 'B',
        lastStatus: 'skipped_overlap',
        lastError: '上一轮运行 44bba64b 仍在进行，本次跳过',
        lastRunAt: '2026-11-01T00:00:00.000Z',
        lastRunId: '11111111-2222-4333-8444-555555555555',
      }),
    ])
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('A')
    const a = document.querySelector('[data-schedule-id="s-1"]') as HTMLElement
    expect(within(a).getByTestId('sched-last')).toHaveTextContent('补跑')
    // 原定时刻与迟到时长跟在状态后面（明细行，不在状态徽标里）
    expect(within(a).getByText(/迟到 120 分钟/)).toBeInTheDocument()
    expect(within(a).getByTestId('sched-last')).not.toHaveTextContent('不补跑')
    expect(within(a).getByTestId('sched-tag-catch-up')).toHaveTextContent('错过补跑')
    // 补跑也是真实起跑：保留「查看运行」入口
    expect(within(a).getByText('查看运行')).toBeInTheDocument()

    const b = document.querySelector('[data-schedule-id="s-2"]') as HTMLElement
    expect(within(b).getByTestId('sched-last')).toHaveTextContent('已跳过')
    expect(within(b).getByTestId('sched-last')).toHaveTextContent('上一轮仍在进行')
    expect(within(b).getByTestId('sched-last')).not.toHaveTextContent('不补跑')
    // 跳过的那次没有起新 run：「查看运行」指向的仍是上一轮
    expect(within(b).getByText('查看运行')).toHaveAttribute(
      'href',
      expect.stringContaining('11111111-2222-4333-8444-555555555555'),
    )
    expect(b.querySelector('[data-testid="sched-tag-catch-up"]')).toBeNull()
  })

  it('非缺省交付策略在清单行出标签；缺省不出', async () => {
    installGateway([
      schedule({ id: 's-1', name: 'A', overlap: 'allow' }),
      schedule({ id: 's-2', name: 'B' }),
    ])
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('A')
    const a = document.querySelector('[data-schedule-id="s-1"]') as HTMLElement
    expect(within(a).getByTestId('sched-tag-overlap')).toHaveTextContent('允许并行')
    const b = document.querySelector('[data-schedule-id="s-2"]') as HTMLElement
    expect(b.querySelector('.sched-tag')).toBeNull()
  })

  it('已有调度时不自动开表单；「新建定时」按钮才开', async () => {
    installGateway([schedule({ id: 's-1', name: 'A' })])
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('A')
    expect(screen.queryByTestId('schedule-form')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '新建定时' }))
    expect(screen.getByTestId('schedule-form')).toBeInTheDocument()
  })
})

describe('ScheduleDialog — §6 启停', () => {
  it('关掉开关 → PATCH { enabled:false } →「下次运行」显示已停用；再开 → 恢复', async () => {
    const { gw, calls } = installGateway([schedule({ id: 's-1', name: 'A' })])
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('A')
    await user.click(screen.getByTestId('sched-enabled'))
    await waitFor(() => expect(screen.getByTestId('sched-next')).toHaveTextContent('已停用'))
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(JSON.parse(patch.body)).toEqual({ enabled: false })
    expect(gw.schedules[0]!.enabled).toBe(false)
    expect(document.querySelector('[data-schedule-id="s-1"]')).toHaveAttribute(
      'data-enabled',
      'false',
    )

    await user.click(screen.getByTestId('sched-enabled'))
    await waitFor(() => expect(screen.getByTestId('sched-next')).not.toHaveTextContent('已停用'))
    expect(gw.schedules[0]!.enabled).toBe(true)
  })
})

describe('ScheduleDialog — §7 删除', () => {
  it('confirm → DELETE → 行消失；confirm 里反悔则不发请求', async () => {
    const { gw, calls } = installGateway([schedule({ id: 's-1', name: 'A' })])
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('A')
    await user.click(screen.getByRole('button', { name: '删除' }))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)

    await user.click(screen.getByRole('button', { name: '删除' }))
    await screen.findByText('还没有定时配置。')
    expect(
      calls.some((c) => c.method === 'DELETE' && c.url.pathname === '/api/schedules/s-1'),
    ).toBe(true)
    expect(gw.schedules).toHaveLength(0)
  })
})

/** 按语言渲染（偏好写 localStorage，I18nProvider 挂载后读）。 */
function renderIn(locale: 'zh-CN' | 'en') {
  window.localStorage.setItem('dagents.locale', locale)
  return render(
    <I18nProvider>
      <ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />
    </I18nProvider>,
  )
}

describe('ScheduleDialog — §3b 预览报错按机器码出人话（挑刺客户第 3 轮）', () => {
  it('带 code / reason / params：正文是按 reason 出的人话，库的英文原文只在悬停里', async () => {
    const { gw } = installGateway()
    gw.previewIssue = {
      code: 'invalid_cron',
      reason: 'field_range',
      params: { field: 'minute' },
      detail: 'CronPattern: Invalid value for minute: 61',
    }
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('还没有定时配置。')
    await user.type(cronInput(), '61 * * * *')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('分钟字段超出范围（允许 0–59）')
    expect(alert).not.toHaveTextContent('CronPattern')
    expect(alert).not.toHaveTextContent('网关中文原文')
    expect(alert).toHaveAttribute('title', 'CronPattern: Invalid value for minute: 61')
    expect(screen.getByRole('button', { name: '创建' })).toBeDisabled()
  })

  it('EN 界面：同一条报错是英文，网关的中文原文不出现', async () => {
    const { calls } = installGateway()
    const user = userEvent.setup()
    renderIn('en')
    await screen.findByText('No schedules yet.')
    const tz = screen.getByLabelText('Timezone')
    // 缺省填的是浏览器的时区名，先清空再输
    await user.clear(tz)
    await user.type(tz, 'Mars/Olympus')
    await user.type(screen.getByLabelText('Cron expression'), '0 9 * * *')
    const alert = await screen.findByRole('alert')
    await waitFor(() => expect(alert).toHaveTextContent('Unrecognized timezone'))
    expect(alert).toHaveTextContent('Mars/Olympus')
    expect(alert).not.toHaveTextContent(/[\u4e00-\u9fff]/)
    // 送去预览的就是输入框里的时区名
    const last = calls.filter((c) => c.url.pathname === '/api/schedules/preview').at(-1)!
    expect(JSON.parse(last.body)).toEqual({ cron: '0 9 * * *', timezone: 'Mars/Olympus' })
  })

  it('旧网关（只有 error、没有 code）：原文照旧', async () => {
    installGateway()
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('还没有定时配置。')
    await user.type(cronInput(), 'every tuesday')
    expect(await screen.findByRole('alert')).toHaveTextContent('Unexpected character')
  })

  it('运行输入超限：本地的快速校验也是本地化文案', async () => {
    installGateway()
    renderIn('en')
    await screen.findByText('No schedules yet.')
    fireEvent.change(screen.getByLabelText('Run input'), { target: { value: 'x'.repeat(16001) } })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Run input is too large (16003 chars, limit 16000)',
    )
  })
})

describe('ScheduleDialog — §8b 网关 400 带 cron 机器码', () => {
  it('一级是码的标签、二级是按 reason 出的人话（网关的中文 detail 不直出）', async () => {
    const { gw } = installGateway()
    gw.createError = {
      status: 400,
      error: 'cron 表达式非法',
      detail: '第 6 段「foo」有认不了的字符',
      code: 'invalid_cron',
      reason: 'illegal_chars',
      params: { index: 6, text: 'foo' },
    }
    const user = userEvent.setup()
    renderIn('en')
    await screen.findByText('No schedules yet.')
    // 预览桩认这个形状 → 提交可用；网关在创建时才拒（例如预览与创建之间的输入漂移）
    await user.type(screen.getByLabelText('Cron expression'), '0 9 * * *')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Create' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Invalid cron expression')
    expect(alert).toHaveTextContent('Field 6 (“foo”) contains characters that can’t be read')
    expect(alert).not.toHaveTextContent(/[\u4e00-\u9fff]/)
    expect(screen.getByTestId('schedule-form')).toBeInTheDocument()
  })
})

describe('ScheduleDialog — §8 网关校验失败', () => {
  it('400 的 error + detail 两段都内联展示，表单不关', async () => {
    const { gw } = installGateway()
    gw.createError = { status: 400, error: 'cron 表达式非法', detail: 'Unexpected descriptor' }
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('还没有定时配置。')
    await user.type(cronInput(), '0 9 * * *')
    await waitFor(() => expect(screen.getByRole('button', { name: '创建' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: '创建' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('cron 表达式非法')
    expect(alert).toHaveTextContent('Unexpected descriptor')
    expect(screen.getByTestId('schedule-form')).toBeInTheDocument()
  })
})

describe('ScheduleDialog — §9 交付策略（案例盈利轮 R4）', () => {
  it('新建：缺省不补跑、上一轮没完就跳过；打开补跑 → 进 POST 请求体', async () => {
    const { calls } = installGateway()
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    const catchUp = await screen.findByTestId('sched-catch-up')
    expect(catchUp).not.toBeChecked()
    expect(screen.getByTestId('sched-overlap-skip')).toBeChecked()

    await user.click(catchUp)
    await user.type(screen.getByLabelText('名称'), '晨报')
    await user.type(cronInput(), '0 9 * * *')
    await waitFor(() =>
      expect(screen.getByTestId('cron-preview')).toHaveAttribute('data-state', 'valid'),
    )
    await user.click(screen.getByRole('button', { name: '创建' }))

    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.url.pathname.endsWith('/schedules'))).toBe(
        true,
      ),
    )
    // 预览也是 POST——只认打到调度清单端点的那一个
    const post = calls.find((c) => c.method === 'POST' && c.url.pathname.endsWith('/schedules'))!
    expect(JSON.parse(post.body)).toMatchObject({ catchUp: 'run_once', overlap: 'skip' })
    // 新建体原样入清单 → 非缺省策略的标签立刻可见
    expect(await screen.findByTestId('sched-tag-catch-up')).toHaveTextContent('错过补跑')
  })

  it('编辑：开关回填该调度的现值；保存时两条策略都随 PATCH 送出', async () => {
    const { calls } = installGateway([
      schedule({ id: 's-1', name: 'A', catchUp: 'run_once', overlap: 'allow' }),
    ])
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('A')
    await user.click(screen.getByRole('button', { name: '编辑' }))
    expect(screen.getByTestId('sched-catch-up')).toBeChecked()
    expect(screen.getByTestId('sched-overlap-skip')).not.toBeChecked()

    await user.click(screen.getByTestId('sched-catch-up')) // 关掉补跑
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1))
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(JSON.parse(patch.body)).toMatchObject({ catchUp: 'skip', overlap: 'allow' })
    expect(await screen.findByTestId('sched-tag-overlap')).toHaveTextContent('允许并行')
    expect(screen.queryByTestId('sched-tag-catch-up')).toBeNull()
  })
})

describe('ScheduleDialog — §10 重复方式：白话选择器（2026-12-26 产品走查）', () => {
  const kind = (k: string): HTMLElement => screen.getByTestId(`sched-repeat-${k}`)
  const openNew = async (): Promise<void> => {
    installGateway()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('还没有定时配置。')
  }

  it('刚打开：没有一种方式亮着，表达式为空，预览仍是「即时预览」提示', async () => {
    await openNew()
    for (const k of ['daily', 'weekly', 'interval', 'custom']) {
      expect(kind(k), k).toHaveAttribute('aria-pressed', 'false')
    }
    expect(cronInput()).toHaveValue('')
    expect(within(screen.getByTestId('cron-preview')).getByText(/即时预览/)).toBeInTheDocument()
  })

  it('点「每天」→ 缺省 09:00 写成 0 9 * * *，「每天」亮着，预览有效；改时间表达式跟着变', async () => {
    const user = userEvent.setup()
    await openNew()
    await user.click(kind('daily'))
    expect(cronInput()).toHaveValue('0 9 * * *')
    expect(kind('daily')).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() =>
      expect(screen.getByTestId('cron-preview')).toHaveAttribute('data-state', 'valid'),
    )

    fireEvent.change(screen.getByLabelText('时间'), { target: { value: '18:30' } })
    expect(cronInput()).toHaveValue('30 18 * * *')
  })

  it('「每周」：缺省周一；勾周三 → 0 9 * * 1,3；全取消 → 表达式清空、提示至少选一天、提交禁用', async () => {
    const user = userEvent.setup()
    await openNew()
    await user.click(kind('weekly'))
    expect(cronInput()).toHaveValue('0 9 * * 1')
    expect(screen.getByLabelText('周一')).toBeChecked()

    await user.click(screen.getByLabelText('周三'))
    expect(cronInput()).toHaveValue('0 9 * * 1,3')

    await user.click(screen.getByLabelText('周一'))
    await user.click(screen.getByLabelText('周三'))
    expect(cronInput()).toHaveValue('')
    expect(screen.getByRole('alert')).toHaveTextContent('至少选一天')
    expect(kind('weekly')).toHaveAttribute('aria-pressed', 'false')
    // 控件不消失：用户只是暂时取消光了，还要接着选
    expect(screen.getByLabelText('星期')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '创建' })).toBeDisabled()
  })

  it('「每隔」：缺省 1 小时 → 0 */1 * * *；改成 2 分钟 → */2 * * * *', async () => {
    const user = userEvent.setup()
    await openNew()
    await user.click(kind('interval'))
    expect(cronInput()).toHaveValue('0 */1 * * *')

    const every = within(kind('interval').closest('[data-testid="schedule-repeat"]')!).getByRole(
      'spinbutton',
    )
    fireEvent.change(every, { target: { value: '2' } })
    expect(cronInput()).toHaveValue('0 */2 * * *')
    fireEvent.change(within(screen.getByTestId('schedule-repeat')).getByRole('combobox'), {
      target: { value: 'minutes' },
    })
    expect(cronInput()).toHaveValue('*/2 * * * *')
  })

  it('手写成认不出的表达式 → 「自定义」亮着；写回预设形状 → 对应方式亮着', async () => {
    const user = userEvent.setup()
    await openNew()
    await user.type(cronInput(), '0 9 * * 1-5')
    expect(kind('custom')).toHaveAttribute('aria-pressed', 'true')
    await user.clear(cronInput())
    await user.type(cronInput(), '0 9 * * *')
    expect(kind('daily')).toHaveAttribute('aria-pressed', 'true')
    expect(kind('custom')).toHaveAttribute('aria-pressed', 'false')
  })

  it('点「自定义」不清空已有表达式，只把焦点交给表达式输入框', async () => {
    const user = userEvent.setup()
    await openNew()
    await user.click(kind('daily'))
    await user.click(kind('custom'))
    expect(cronInput()).toHaveValue('0 9 * * *')
    expect(document.activeElement).toBe(cronInput())
    // 表达式仍是「每天」的形状 → 「每天」照旧亮着，时间控件也留着（控件与亮着的那一项一致）
    expect(kind('daily')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('时间')).toHaveValue('09:00')
  })

  it('手改成另一种方式的形状 → 控件跟着换成那一种（亮着「每天」时下面不该还是「每隔」）', async () => {
    const user = userEvent.setup()
    await openNew()
    await user.click(kind('interval'))
    const repeat = (): HTMLElement => screen.getByTestId('schedule-repeat')
    expect(within(repeat()).getByRole('combobox')).toBeInTheDocument()

    await user.clear(cronInput())
    await user.type(cronInput(), '30 18 * * *')
    expect(kind('daily')).toHaveAttribute('aria-pressed', 'true')
    expect(kind('interval')).toHaveAttribute('aria-pressed', 'false')
    expect(within(repeat()).queryByRole('combobox')).toBeNull()
    expect(screen.getByLabelText('时间')).toHaveValue('18:30')
  })

  it('手写成认不出的形状 → 预设控件收起（表达式框就是自定义的编辑面）', async () => {
    const user = userEvent.setup()
    await openNew()
    await user.click(kind('weekly'))
    expect(screen.getByLabelText('星期')).toBeInTheDocument()

    await user.clear(cronInput())
    await user.type(cronInput(), '0 9 * * 1-5')
    expect(kind('custom')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByLabelText('星期')).toBeNull()
  })

  it('表单摊开时底部只有表单自己的操作栏（不再叠一行「关闭」）；取消后「关闭」回来', async () => {
    const user = userEvent.setup()
    await openNew()
    expect(screen.getAllByRole('button', { name: '关闭' })).toHaveLength(1) // 只剩头部 ×
    expect(screen.getByRole('button', { name: '创建' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getAllByRole('button', { name: '关闭' })).toHaveLength(2)
  })

  it('编辑一条每周的调度：打开即亮「每周」，星期与时间从表达式回填', async () => {
    installGateway([schedule({ id: 's-1', name: '周报', cron: '30 18 * * 1,3' })])
    const user = userEvent.setup()
    render(<ScheduleDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('周报')
    await user.click(screen.getByRole('button', { name: '编辑' }))
    expect(kind('weekly')).toHaveAttribute('aria-pressed', 'true')
    expect(cronInput()).toHaveValue('30 18 * * 1,3')
    expect(screen.getByLabelText('周一')).toBeChecked()
    expect(screen.getByLabelText('周三')).toBeChecked()
    expect(screen.getByLabelText('周五')).not.toBeChecked()
    expect(screen.getByLabelText('时间')).toHaveValue('18:30')
  })

  it('目录缺省：没有记忆值时取清单第一个（此前落到「无目录」）；下拉项显示「名称 — 路径」', async () => {
    await openNew()
    expect(screen.getByLabelText('项目目录')).toHaveValue('d1')
    expect(screen.getByRole('option', { name: 'Dir One — /p1' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Dir Two — /p2' })).toBeInTheDocument()
  })

  it('目录缺省：有记忆值时仍优先记忆值', async () => {
    localStorage.setItem('dagents.canvas.runDir', 'd2')
    await openNew()
    expect(screen.getByLabelText('项目目录')).toHaveValue('d2')
  })
})
