import { describe, it, expect, vi, afterEach } from 'vitest'
import { en } from '@/i18n/en'
import { ApiError } from '@/lib/api'
import {
  DEFAULT_GATEWAY_ORIGIN_HINT,
  SCHEDULE_INPUT_MAX_CHARS,
  TriggerApiError,
  buildScheduleBody,
  buildSchedulePatch,
  buildWebhookCurl,
  browserTimezone,
  formatTriggerTime,
  createSchedule,
  deleteSchedule,
  deleteWebhook,
  describeTriggerError,
  getWebhook,
  hasEnabledSchedule,
  listSchedules,
  normalizeSchedule,
  normalizeWebhook,
  previewCron,
  previewKey,
  putWebhook,
  quickCronError,
  rememberedRunDirId,
  scheduleInputChars,
  scheduleInputError,
  scheduleInputText,
  scheduleLastStatusLabel,
  scheduleLastStatusNote,
  timezoneLabel,
  updateSchedule,
  cronIssueText,
  type CronIssue,
} from '@/lib/flow-triggers'

/**
 * lib/flow-triggers 单测（2026-11 后台工作流触发源）：纯函数逐条钉住；客户端
 * 用 fetch 桩钉住 BFF 路径 / 方法 / 请求体，以及本模块最容易漂的两处契约 ——
 * 网关 400 的 `error` + 顶层 `detail` 要变成结构化的 TriggerApiError，PATCH
 * 请求体只能带显式提供的字段（补默认值会抹掉未改的字段）。
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface Call {
  url: string
  method: string
  body: string
}

function stubFetch(
  routes: Array<{ match: string; method?: string; respond: () => Response }>,
): Call[] {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'
      calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : '' })
      const hit = routes.find(
        (r) => url.includes(r.match) && (r.method === undefined || r.method === method),
      )
      if (!hit) throw new Error(`unexpected fetch: ${method} ${url}`)
      return hit.respond()
    }),
  )
  return calls
}

const scheduleRow = {
  id: 'sch-1',
  flowId: 'flow-1',
  name: '每天九点',
  cron: '0 9 * * *',
  timezone: 'Asia/Shanghai',
  input: '每日简报',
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
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('纯函数', () => {
  it('scheduleInputChars / scheduleInputError：按 JSON.stringify 后的字符数计费', () => {
    expect(scheduleInputChars(null)).toBe(4) // "null"
    expect(scheduleInputChars('')).toBe(2) // ""
    expect(scheduleInputChars('abc')).toBe(5)
    expect(scheduleInputError('')).toBeNull()
    expect(scheduleInputError('a'.repeat(SCHEDULE_INPUT_MAX_CHARS - 2))).toBeNull()
    const tooLong = 'a'.repeat(SCHEDULE_INPUT_MAX_CHARS)
    // 自然键 + 参数（渲染处过 t()，EN 界面才有译文）
    expect(scheduleInputError(tooLong)).toEqual({
      key: '运行输入过大（{chars} 字符，上限 {limit}）',
      params: { chars: SCHEDULE_INPUT_MAX_CHARS + 2, limit: SCHEDULE_INPUT_MAX_CHARS },
    })
  })

  it('quickCronError：空 / 超长给可读原因，语义校验不在这里', () => {
    expect(quickCronError('   ')).toEqual({ key: '请填写 cron 表达式', params: {} })
    expect(quickCronError('x'.repeat(121))).toEqual({
      key: 'cron 表达式过长（上限 {limit} 字符）',
      params: { limit: 120 },
    })
    expect(quickCronError('every tuesday')).toBeNull()
    expect(quickCronError('0 9 * * *')).toBeNull()
  })

  it('previewKey：去首尾空白后比较，cron 与时区任一变化即不同', () => {
    expect(previewKey(' 0 9 * * * ', ' Asia/Shanghai ')).toBe(
      previewKey('0 9 * * *', 'Asia/Shanghai'),
    )
    expect(previewKey('0 9 * * *', '')).not.toBe(previewKey('0 9 * * *', 'UTC'))
  })

  it('browserTimezone 给出字符串（jsdom 可能解析不到 IANA 名 —— 空串即「网关本地时区」）', () => {
    expect(typeof browserTimezone()).toBe('string')
  })

  it('timezoneLabel：空时区回落说明文案', () => {
    expect(timezoneLabel('Asia/Shanghai', '网关本地时区')).toBe('Asia/Shanghai')
    expect(timezoneLabel('  ', '网关本地时区')).toBe('网关本地时区')
  })

  it('hasEnabledSchedule：任一启用即真', () => {
    expect(hasEnabledSchedule([])).toBe(false)
    expect(hasEnabledSchedule([{ enabled: false }])).toBe(false)
    expect(hasEnabledSchedule([{ enabled: false }, { enabled: true }])).toBe(true)
  })

  it('scheduleInputText：字符串原样、对象 JSON 化、空值空串', () => {
    expect(scheduleInputText('hi')).toBe('hi')
    expect(scheduleInputText({ a: 1 })).toBe('{"a":1}')
    expect(scheduleInputText(null)).toBe('')
    expect(scheduleInputText(undefined)).toBe('')
  })

  it('scheduleLastStatusLabel：六值有词、无记录为 null；词条在 en 词典', () => {
    expect(scheduleLastStatusLabel('started')).toBe('已起跑')
    expect(scheduleLastStatusLabel('catch_up')).toBe('补跑')
    expect(scheduleLastStatusLabel('skipped')).toBe('已跳过')
    expect(scheduleLastStatusLabel('skipped_overlap')).toBe('已跳过')
    // 预算这种不叫「已跳过」：之后的每一次都会被拦，直到窗口重置或改上限
    expect(scheduleLastStatusLabel('skipped_budget')).toBe('预算已超，未起跑')
    expect(scheduleLastStatusLabel('failed')).toBe('起跑失败')
    expect(scheduleLastStatusLabel(null)).toBeNull()
    for (const s of [
      'started',
      'catch_up',
      'skipped',
      'skipped_overlap',
      'skipped_budget',
      'failed',
    ] as const) {
      expect(en[scheduleLastStatusLabel(s)!]).toBeTruthy()
    }
  })

  it('scheduleLastStatusNote：三种「没起跑」各带一句处置不同的说明，其余无说明', () => {
    expect(scheduleLastStatusNote('skipped')).toBe('（网关停机期间错过，不补跑）')
    expect(scheduleLastStatusNote('skipped_overlap')).toBe('（上一轮仍在进行，没有叠新一轮）')
    expect(scheduleLastStatusNote('skipped_budget')).toBe('（花费已达上限，新的运行暂停起跑）')
    expect(scheduleLastStatusNote('started')).toBeNull()
    expect(scheduleLastStatusNote('catch_up')).toBeNull()
    expect(scheduleLastStatusNote('failed')).toBeNull()
    expect(en['（上一轮仍在进行，没有叠新一轮）']).toBeTruthy()
    expect(en['（花费已达上限，新的运行暂停起跑）']).toBeTruthy()
  })

  it('buildWebhookCurl：path 拼到本机默认网关地址上；绝对 URL 原样；origin 尾斜杠归一', () => {
    expect(buildWebhookCurl('/api/v1/hooks/ABC')).toBe(
      `curl -X POST ${DEFAULT_GATEWAY_ORIGIN_HINT}/api/v1/hooks/ABC -H 'content-type: application/json' -H 'Idempotency-Key: <事件唯一 ID>' -d '{"input":"…"}'`,
    )
    expect(buildWebhookCurl('/api/v1/hooks/ABC', 'https://gw.example.com/')).toBe(
      `curl -X POST https://gw.example.com/api/v1/hooks/ABC -H 'content-type: application/json' -H 'Idempotency-Key: <事件唯一 ID>' -d '{"input":"…"}'`,
    )
    expect(
      buildWebhookCurl('http://other:9/api/v1/hooks/X').includes('http://other:9/api/v1/hooks/X'),
    ).toBe(true)
  })
})

describe('时刻显示与目录记忆', () => {
  it('formatTriggerTime：按调度时区显示（同一时刻在 UTC 与 Asia/Shanghai 差 8 小时）；非法时区回落本地', () => {
    const iso = '2026-12-01T01:00:00.000Z'
    const utc = formatTriggerTime(iso, 'UTC')
    const shanghai = formatTriggerTime(iso, 'Asia/Shanghai')
    expect(utc).toMatch(/01:00/)
    expect(shanghai).toMatch(/09:00/)
    // 非法时区名（用户还在输入）不抛
    expect(formatTriggerTime(iso, 'Mars/Olympus_Mons')).toMatch(/\d{2}:\d{2}/)
    expect(formatTriggerTime(null)).toBe('—')
    expect(formatTriggerTime('not-a-date')).toBe('—')
  })

  it('rememberedRunDirId：只在记忆值仍存在于目录清单时返回；无 localStorage / 未命中给空串', () => {
    localStorage.setItem('dagents.canvas.runDir', 'd2')
    expect(rememberedRunDirId([{ id: 'd1' }, { id: 'd2' }])).toBe('d2')
    // 记忆的目录已被删除 —— 不预选一个不存在的
    expect(rememberedRunDirId([{ id: 'd1' }])).toBe('')
    localStorage.removeItem('dagents.canvas.runDir')
    expect(rememberedRunDirId([{ id: 'd1' }])).toBe('')
  })
})

describe('边界归一', () => {
  it('normalizeSchedule：整行；lastStatus 只认六值；布尔强制', () => {
    expect(normalizeSchedule(scheduleRow)).toEqual(scheduleRow)
    const coerced = normalizeSchedule({ ...scheduleRow, enabled: 'yes', lastStatus: 'weird' })
    expect(coerced!.enabled).toBe(false)
    expect(normalizeSchedule({ ...scheduleRow, lastStatus: 'weird' })!.lastStatus).toBeNull()
    expect(normalizeSchedule({ ...scheduleRow, lastStatus: 'catch_up' })!.lastStatus).toBe(
      'catch_up',
    )
    expect(normalizeSchedule({ ...scheduleRow, lastStatus: 'skipped_budget' })!.lastStatus).toBe(
      'skipped_budget',
    )
    expect(normalizeSchedule({ ...scheduleRow, lastStatus: 'skipped_overlap' })!.lastStatus).toBe(
      'skipped_overlap',
    )
    expect(normalizeSchedule({ cron: 'x' })).toBeNull()
    expect(normalizeSchedule(null)).toBeNull()
  })

  it('normalizeSchedule：两条交付策略只认声明值，缺席 / 异常值回落缺省 skip', () => {
    expect(
      normalizeSchedule({ ...scheduleRow, catchUp: 'run_once', overlap: 'allow' }),
    ).toMatchObject({ catchUp: 'run_once', overlap: 'allow' })
    const bare: Record<string, unknown> = { ...scheduleRow }
    delete bare.catchUp
    delete bare.overlap
    expect(normalizeSchedule(bare)).toMatchObject({ catchUp: 'skip', overlap: 'skip' })
    expect(
      normalizeSchedule({ ...scheduleRow, catchUp: 'always', overlap: 'parallel' }),
    ).toMatchObject({ catchUp: 'skip', overlap: 'skip' })
  })

  it('normalizeWebhook：GET 形态不带 token/path；铸造形态带', () => {
    const plain = normalizeWebhook({ flowId: 'f1', enabled: true, lastTriggeredAt: null })
    expect(plain).toEqual({
      flowId: 'f1',
      enabled: true,
      directoryId: null,
      lastTriggeredAt: null,
      createdAt: '',
      updatedAt: '',
    })
    expect(plain).not.toHaveProperty('token')
    const minted = normalizeWebhook({
      flowId: 'f1',
      enabled: false,
      token: 'T',
      path: '/api/v1/hooks/T',
    })
    expect(minted).toMatchObject({ enabled: false, token: 'T', path: '/api/v1/hooks/T' })
    expect(normalizeWebhook(null)).toBeNull()
  })
})

describe('请求体构造', () => {
  it('新建体：名称/时区空串照送，输入留空不带字段，目录空值归 null，enabled 缺省 true', () => {
    expect(buildScheduleBody({ cron: ' 0 9 * * * ' })).toEqual({
      cron: '0 9 * * *',
      name: '',
      timezone: '',
      directoryId: null,
      enabled: true,
      catchUp: 'skip',
      overlap: 'skip',
    })
    expect(
      buildScheduleBody({
        cron: '0 9 * * *',
        name: ' 晨报 ',
        timezone: ' UTC ',
        input: ' 简报 ',
        directoryId: 'd1',
        enabled: false,
        catchUp: 'run_once',
        overlap: 'allow',
      }),
    ).toEqual({
      cron: '0 9 * * *',
      name: '晨报',
      timezone: 'UTC',
      input: ' 简报 ',
      directoryId: 'd1',
      enabled: false,
      catchUp: 'run_once',
      overlap: 'allow',
    })
  })

  it('PATCH 体：只带显式提供的字段（启用开关不抹掉名称/时区/目录）', () => {
    expect(buildSchedulePatch({ enabled: false })).toEqual({ enabled: false })
    expect(buildSchedulePatch({ cron: ' */5 * * * * ' })).toEqual({ cron: '*/5 * * * *' })
    expect(buildSchedulePatch({ input: '' })).toEqual({ input: '' })
    expect(buildSchedulePatch({ directoryId: '' })).toEqual({ directoryId: null })
    expect(buildSchedulePatch({ catchUp: 'run_once', overlap: 'allow' })).toEqual({
      catchUp: 'run_once',
      overlap: 'allow',
    })
    expect(buildSchedulePatch({})).toEqual({})
  })
})

/** 用真词典当 t()：中文原样、英文查 en 词典（插值手写一遍，等价于 useI18n 的 t）。 */
const enT = (key: string, params?: Record<string, string | number>): string => {
  let out = en[key] ?? key
  for (const [k, v] of Object.entries(params ?? {})) out = out.replaceAll(`{${k}}`, String(v))
  return out
}

describe('cronIssueText（cron 校验的人话层，挑刺客户第 3 轮）', () => {
  const zh = (key: string, params?: Record<string, string | number>): string => {
    let out = key
    for (const [k, v] of Object.entries(params ?? {})) out = out.replaceAll(`{${k}}`, String(v))
    return out
  }

  it('每种 reason 一句中文人话（点名出错处），库的英文原文只在 technical 里', () => {
    const cases: Array<[CronIssue, RegExp]> = [
      [
        { code: 'invalid_timezone', params: { timezone: 'Mars/Olympus' }, error: 'x' },
        /时区名不认识：「Mars\/Olympus」.*Asia\/Shanghai/,
      ],
      [
        { code: 'invalid_cron', reason: 'parts_count', params: { count: 2 }, error: 'x' },
        /5 段.*现在是 2 段/,
      ],
      [
        { code: 'invalid_cron', reason: 'field_range', params: { field: 'minute' }, error: 'x' },
        /分钟.*0–59/,
      ],
      [
        { code: 'invalid_cron', reason: 'field_range', params: { field: 'weekday' }, error: 'x' },
        /星期.*0–7/,
      ],
      [
        {
          code: 'invalid_cron',
          reason: 'illegal_chars',
          params: { index: 6, text: 'foo' },
          error: 'x',
        },
        /第 6 段「foo」/,
      ],
      [{ code: 'invalid_cron', reason: 'empty_entry', error: 'x' }, /空的.*逗号/],
      [
        { code: 'invalid_cron', reason: 'range_order', params: { text: '5-1' }, error: 'x' },
        /「5-1」/,
      ],
      [
        { code: 'invalid_cron', reason: 'bad_step', params: { text: '60/5' }, error: 'x' },
        /「60\/5」/,
      ],
      [
        { code: 'invalid_cron', reason: 'unsupported_syntax', params: { text: '#' }, error: 'x' },
        /「#」/,
      ],
      [{ code: 'invalid_cron', reason: 'unparseable', error: 'x' }, /五段写/],
      [{ code: 'never_triggers', error: 'x' }, /不会触发/],
    ]
    for (const [issue, re] of cases) {
      const out = cronIssueText(issue, zh)
      expect(out.text, JSON.stringify(issue)).toMatch(re)
      expect(cronIssueText({ ...issue, detail: 'CronPattern: boom' }, zh).technical, out.text).toBe(
        'CronPattern: boom',
      )
    }
  })

  it('EN 界面按同一份 reason 出英文（每个词条都在词典里）', () => {
    for (const [issue] of [
      [{ code: 'invalid_timezone', params: { timezone: 'Mars/Olympus' }, error: '时区名不认识' }],
      [{ code: 'invalid_cron', reason: 'parts_count', params: { count: 7 }, error: 'x' }],
      [{ code: 'invalid_cron', reason: 'field_range', params: { field: 'hour' }, error: 'x' }],
      [
        {
          code: 'invalid_cron',
          reason: 'illegal_chars',
          params: { index: 1, text: '*/x' },
          error: 'x',
        },
      ],
      [{ code: 'invalid_cron', reason: 'empty_entry', error: 'x' }],
      [{ code: 'invalid_cron', reason: 'range_order', params: { text: '9-2' }, error: 'x' }],
      [{ code: 'invalid_cron', reason: 'bad_step', params: { text: '60/5' }, error: 'x' }],
      [{ code: 'invalid_cron', reason: 'unsupported_syntax', params: { text: '#' }, error: 'x' }],
      [{ code: 'invalid_cron', reason: 'unparseable', error: 'x' }],
      [{ code: 'never_triggers', error: 'x' }],
    ] as Array<[CronIssue]>) {
      const out = cronIssueText(issue, enT)
      expect(/[\u4e00-\u9fff]/.test(out.text), JSON.stringify(issue)).toBe(false)
      expect(out.text).not.toContain('{')
    }
    expect(
      cronIssueText(
        { code: 'invalid_cron', reason: 'field_range', params: { field: 'minute' }, error: 'x' },
        enT,
      ).text,
    ).toBe('The minute field is out of range (allowed 0–59)')
    // 本地快速校验的两条也是自然键（空 / 超长）
    expect(enT(quickCronError(' ')!.key, quickCronError(' ')!.params)).toBe(
      'Enter a cron expression',
    )
    expect(enT(quickCronError('x'.repeat(121))!.key, quickCronError('x'.repeat(121))!.params)).toBe(
      'Cron expression is too long (limit 120 characters)',
    )
    const tooLong = scheduleInputError('a'.repeat(SCHEDULE_INPUT_MAX_CHARS))!
    expect(enT(tooLong.key, tooLong.params)).not.toContain('{')
  })

  it('旧网关（没有 code / 认不出 reason）：原样给网关的 error，不当 technical', () => {
    expect(cronIssueText({ error: 'Unknown descriptor' }, zh)).toEqual({
      text: 'Unknown descriptor',
      technical: null,
    })
    expect(
      cronIssueText({ code: 'invalid_cron', reason: 'something_new', error: '新错误' }, zh),
    ).toEqual({
      text: '新错误',
      technical: null,
    })
    expect(
      cronIssueText({ code: 'invalid_cron', reason: 'unparseable', detail: 'raw', error: 'x' }, zh)
        .technical,
    ).toBe('raw')
  })
})

describe('describeTriggerError', () => {
  it('带 cron 机器码的 400：一级是码的标签、二级按 reason 出人话（网关中文不直出）', () => {
    const err = new TriggerApiError('x', 400, 'cron 表达式非法', '分钟字段超出范围（允许 0–59）', {
      code: 'invalid_cron',
      reason: 'field_range',
      params: { field: 'minute' },
    })
    expect(describeTriggerError(err, '失败', enT)).toEqual({
      reason: 'Invalid cron expression',
      detail: 'The minute field is out of range (allowed 0–59)',
    })
    const tz = new TriggerApiError('x', 400, '时区名非法', '时区名不认识：…', {
      code: 'invalid_timezone',
      params: { timezone: 'Mars/Olympus' },
    })
    expect(describeTriggerError(tz, '失败', enT).reason).toBe('Unrecognized timezone')
    // 不给 t()（旧调用点）→ 照旧给网关的两段
    expect(describeTriggerError(err, '失败')).toEqual({
      reason: 'cron 表达式非法',
      detail: '分钟字段超出范围（允许 0–59）',
    })
  })

  it('TriggerApiError 保留两段；普通 ApiError / Error 归一成一段；未知抛出物用兜底文案', () => {
    expect(
      describeTriggerError(
        new TriggerApiError('x', 400, 'cron 表达式非法', 'Unexpected character'),
        '失败',
      ),
    ).toEqual({ reason: 'cron 表达式非法', detail: 'Unexpected character' })
    expect(describeTriggerError(new TriggerApiError('x', 400, null, null), '失败')).toEqual({
      reason: '失败',
      detail: null,
    })
    expect(describeTriggerError(new ApiError('boom', 502), '失败')).toEqual({
      reason: 'boom',
      detail: null,
    })
    expect(describeTriggerError(new Error('net'), '失败')).toEqual({ reason: 'net', detail: null })
    expect(describeTriggerError('oops', '失败')).toEqual({ reason: '失败', detail: null })
  })
})

describe('客户端', () => {
  it('listSchedules：解 { schedules } 容器并归一；坏行丢弃', async () => {
    const calls = stubFetch([
      {
        match: '/api/workflows/flow-1/schedules',
        respond: () =>
          jsonResponse({ success: true, data: { schedules: [scheduleRow, { junk: 1 }] } }),
      },
    ])
    const rows = await listSchedules('flow-1')
    expect(calls[0]!.method).toBe('GET')
    expect(rows).toEqual([scheduleRow])
  })

  it('createSchedule：POST 新建体，返回 { schedule }', async () => {
    const calls = stubFetch([
      {
        match: '/api/workflows/flow-1/schedules',
        method: 'POST',
        respond: () => jsonResponse({ success: true, data: { schedule: scheduleRow } }, 201),
      },
    ])
    const created = await createSchedule('flow-1', { cron: '0 9 * * *', input: '简报' })
    expect(calls[0]!.url).toBe('/api/workflows/flow-1/schedules')
    expect(JSON.parse(calls[0]!.body)).toEqual({
      cron: '0 9 * * *',
      name: '',
      timezone: '',
      input: '简报',
      directoryId: null,
      enabled: true,
      catchUp: 'skip',
      overlap: 'skip',
    })
    expect(created).toEqual(scheduleRow)
  })

  it('网关 400 的 error + 顶层 detail → TriggerApiError（status / reason / detail 三段齐全）', async () => {
    stubFetch([
      {
        match: '/schedules',
        method: 'POST',
        respond: () =>
          jsonResponse(
            { success: false, error: 'cron 表达式非法', detail: 'Unexpected character' },
            400,
          ),
      },
    ])
    const err = await createSchedule('flow-1', { cron: 'every tuesday' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(TriggerApiError)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({
      status: 400,
      reason: 'cron 表达式非法',
      detail: 'Unexpected character',
      message: 'cron 表达式非法：Unexpected character',
    })
  })

  it('非 JSON 错误体 / 网关不可达：reason 为 null 或网络错误文案，不炸', async () => {
    stubFetch([
      {
        match: '/schedules',
        method: 'POST',
        respond: () => new Response('<html>502</html>', { status: 502 }),
      },
    ])
    await expect(createSchedule('flow-1', { cron: 'x' })).rejects.toMatchObject({
      status: 502,
      reason: null,
      message: 'schedule create failed (502)',
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    await expect(createSchedule('flow-1', { cron: 'x' })).rejects.toMatchObject({
      status: 0,
      reason: 'Failed to fetch',
    })
  })

  it('previewCron：合法 → valid + 时刻；非法 → HTTP 200 但 valid:false 带 error（不是抛错）', async () => {
    const calls = stubFetch([
      {
        match: '/api/schedules/preview',
        respond: () =>
          jsonResponse({
            success: true,
            data: {
              valid: true,
              next: ['2026-12-01T01:00:00.000Z', '2026-12-02T01:00:00.000Z'],
              error: null,
            },
          }),
      },
    ])
    const ok = await previewCron(' 0 9 * * * ', ' Asia/Shanghai ')
    expect(calls[0]!.method).toBe('POST')
    expect(JSON.parse(calls[0]!.body)).toEqual({ cron: '0 9 * * *', timezone: 'Asia/Shanghai' })
    expect(ok).toEqual({
      valid: true,
      next: ['2026-12-01T01:00:00.000Z', '2026-12-02T01:00:00.000Z'],
      error: null,
      code: undefined,
      reason: null,
      params: {},
      detail: null,
    })

    stubFetch([
      {
        match: '/api/schedules/preview',
        respond: () =>
          jsonResponse({
            success: true,
            data: { valid: false, next: [], error: 'Unknown descriptor' },
          }),
      },
    ])
    const bad = await previewCron('nope')
    expect(bad).toEqual({
      valid: false,
      next: [],
      error: 'Unknown descriptor',
      code: undefined,
      reason: null,
      params: {},
      detail: null,
    })

    // 带机器字段的回包：code / reason / params / detail 原样带出（译文在 cronIssueText 出）
    stubFetch([
      {
        match: '/api/schedules/preview',
        respond: () =>
          jsonResponse({
            success: true,
            data: {
              valid: false,
              next: [],
              code: 'invalid_cron',
              reason: 'illegal_chars',
              params: { index: 6, text: 'foo', junk: { nested: 1 } },
              error: '第 6 段「foo」有认不了的字符',
              detail: 'CronPattern: configuration entry 5 (foo) contains illegal characters.',
            },
          }),
      },
    ])
    expect(await previewCron('0 9 * * * foo')).toEqual({
      valid: false,
      next: [],
      code: 'invalid_cron',
      reason: 'illegal_chars',
      params: { index: 6, text: 'foo' },
      error: '第 6 段「foo」有认不了的字符',
      detail: 'CronPattern: configuration entry 5 (foo) contains illegal characters.',
    })
  })

  it('updateSchedule：PATCH 只送显式字段；返回更新后的 schedule', async () => {
    const calls = stubFetch([
      {
        match: '/api/schedules/sch-1',
        method: 'PATCH',
        respond: () =>
          jsonResponse({
            success: true,
            data: { schedule: { ...scheduleRow, enabled: false, nextRunAt: null } },
          }),
      },
    ])
    const updated = await updateSchedule('sch-1', { enabled: false })
    expect(calls[0]!.url).toBe('/api/schedules/sch-1')
    expect(JSON.parse(calls[0]!.body)).toEqual({ enabled: false })
    expect(updated.enabled).toBe(false)
    expect(updated.nextRunAt).toBeNull()
  })

  it('deleteSchedule：DELETE 到 /api/schedules/:id', async () => {
    const calls = stubFetch([
      {
        match: '/api/schedules/sch-1',
        method: 'DELETE',
        respond: () => jsonResponse({ success: true, data: { id: 'sch-1', deleted: true } }),
      },
    ])
    await deleteSchedule('sch-1')
    expect(calls[0]).toEqual({ url: '/api/schedules/sch-1', method: 'DELETE', body: '' })
  })

  it('getWebhook：未配置 → null；已配置 → 不带 token', async () => {
    stubFetch([
      {
        match: '/api/workflows/flow-1/webhook',
        respond: () => jsonResponse({ success: true, data: { webhook: null } }),
      },
    ])
    expect(await getWebhook('flow-1')).toBeNull()
    stubFetch([
      {
        match: '/api/workflows/flow-1/webhook',
        respond: () =>
          jsonResponse({
            success: true,
            data: { webhook: { flowId: 'flow-1', enabled: true, lastTriggeredAt: null } },
          }),
      },
    ])
    const hook = await getWebhook('flow-1')
    expect(hook).toMatchObject({ flowId: 'flow-1', enabled: true })
    expect(hook).not.toHaveProperty('token')
  })

  it('putWebhook：PUT 原样送体；铸造回包带回一次性的 token + path', async () => {
    const calls = stubFetch([
      {
        match: '/api/workflows/flow-1/webhook',
        method: 'PUT',
        respond: () =>
          jsonResponse({
            success: true,
            data: {
              webhook: { flowId: 'flow-1', enabled: true, token: 'T43', path: '/api/v1/hooks/T43' },
            },
          }),
      },
    ])
    const hook = await putWebhook('flow-1', { enabled: true, rotate: true })
    expect(JSON.parse(calls[0]!.body)).toEqual({ enabled: true, rotate: true })
    expect(hook).toMatchObject({ token: 'T43', path: '/api/v1/hooks/T43' })
  })

  it('deleteWebhook：未配置时网关 404 → TriggerApiError', async () => {
    stubFetch([
      {
        match: '/api/workflows/flow-1/webhook',
        method: 'DELETE',
        respond: () => jsonResponse({ success: false, error: 'webhook not configured' }, 404),
      },
    ])
    await expect(deleteWebhook('flow-1')).rejects.toMatchObject({
      status: 404,
      reason: 'webhook not configured',
    })
  })
})
