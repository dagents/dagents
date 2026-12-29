'use client'

/**
 * ScheduleDialog —— 画布「定时」对话框（2026-11 后台工作流）：流程级 cron 调度的
 * 清单 + 新建 / 编辑表单。
 *
 * 数据：lib/flow-triggers（BFF `/api/workflows/:id/schedules`、
 * `/api/schedules/preview`、`/api/schedules/:id`）。语义全在网关 —— `nextRunAt`
 * 游标由网关按 cron 重算（客户端不可写）、停用即清游标、调度器每 30s tick
 * 到点起跑（不需要任何页面开着）。
 *
 * 表单的 cron 输入带即时预览：防抖 300ms 调 `POST /api/schedules/preview`，
 * 未来 5 次触发时刻按**调度自己的时区** + 浏览器 locale 显示（网关回绝对
 * 时刻；按浏览器本地时区显示会让「0 9 * * *」看起来是别的小时数）。非法
 * 表达式网关回 200 + `valid:false` —— 在线内联报错并禁用提交；预览没返回 /
 * 不可用时不拦人，由网关 400 的 `error` + `detail` 兜底。报错文案按网关的
 * `code` + `reason` + `params` 出（`cronIssueText`，中英各一份）；解析库的英文
 * 原文只进悬停（挑刺客户第 3 轮：此前直出 croner 的三层英文异常）。
 *
 * 时区缺省取浏览器的 IANA 名；留空 = 网关本地时区（输入框下方明示）。
 *
 * 交付策略（案例盈利轮 R4「准时」，两条开关，缺省 = 网关缺省）：
 *   - 错过的触发补跑一次（catch_up=run_once）——电脑会休眠，缺省不补跑意味着
 *     那一周的交付静默丢失；
 *   - 上一轮没跑完就跳过本次（overlap=skip）——周期交付里并行重复交付只是
 *     双倍烧钱。
 * 清单行的「上次触发」如实区分：已起跑 / 补跑（带原定时刻与迟到时长）/
 * 已跳过（停机错过 / 上一轮仍在进行，两种处置不同）/ 起跑失败。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/toast'
import { useDirectories } from '@/components/use-directories'
import { useI18n } from '@/i18n'
import { directoryOptionLabel } from '@/lib/directories'
import { timeAgo, timeTitle } from '@/lib/format'
import {
  SCHEDULE_CRON_MAX_CHARS,
  SCHEDULE_NAME_MAX_CHARS,
  browserTimezone,
  createSchedule,
  cronIssueText,
  defaultTriggerDirId,
  deleteSchedule,
  describeTriggerError,
  formatTriggerTime,
  listSchedules,
  previewCron,
  quickCronError,
  scheduleInputError,
  scheduleInputText,
  scheduleLastStatusLabel,
  scheduleLastStatusNote,
  timezoneLabel,
  updateSchedule,
  type FlowSchedule,
} from '@/lib/flow-triggers'
import {
  WEEKDAY_LABEL,
  WEEKDAYS_MONDAY_FIRST,
  cronToPreset,
  presetToCron,
  type PresetKind,
  type SchedulePreset,
  type Weekday,
} from '@/lib/schedule-presets'
import { runPageHref } from '@/lib/runs'
import './schedule-dialog.css'

/** cron 预览的防抖窗口。 */
const PREVIEW_DEBOUNCE_MS = 300

export interface ScheduleDialogProps {
  open: boolean
  onClose: () => void
  flowId: string
  flowName: string
  /** 调度发生增 / 删 / 改后回调（工具栏指示点据此重拉）。 */
  onChanged?: () => void
}

interface Reason {
  reason: string
  detail: string | null
}

/**
 * 外壳只负责开合 —— 关着时直接返回 null，不挂任何会发请求的 hook
 * （表单体是子组件：条件挂载靠「渲不渲染」而不是「调不调」）。
 */
export function ScheduleDialog({
  open,
  onClose,
  flowId,
  flowName,
  onChanged,
}: ScheduleDialogProps): React.ReactElement | null {
  if (!open) return null
  return (
    <ScheduleDialogBody
      flowId={flowId}
      flowName={flowName}
      onClose={onClose}
      onChanged={onChanged}
    />
  )
}

function ScheduleDialogBody({
  flowId,
  flowName,
  onClose,
  onChanged,
}: Omit<ScheduleDialogProps, 'open'>): React.ReactElement {
  const { t } = useI18n()
  const toast = useToast()
  const { directories } = useDirectories()

  const [schedules, setSchedules] = useState<FlowSchedule[] | null>(null)
  const [banner, setBanner] = useState<Reason | null>(null)
  const [rowBusyId, setRowBusyId] = useState<string | null>(null)
  /** 表单：null = 收起；`new` = 新建；FlowSchedule = 编辑该条。 */
  const [editing, setEditing] = useState<FlowSchedule | 'new' | null>(null)
  /** 首次加载即空时只自动摊开一次新建表单的哨兵。 */
  const autoOpenedRef = useRef(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      const rows = await listSchedules(flowId)
      setSchedules(rows)
      setBanner(null)
      // 首次加载即空：直接摊开新建表单（没有可失去的编辑态）
      if (rows.length === 0 && !autoOpenedRef.current) {
        autoOpenedRef.current = true
        setEditing((cur) => (cur === null ? 'new' : cur))
      }
    } catch (err) {
      setBanner(describeTriggerError(err, t('加载失败')))
    }
  }, [flowId, t])
  useEffect(() => {
    void load()
  }, [load])

  // Esc 关闭（画布其它面板同款键盘语义）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const toggle = useCallback(
    async (schedule: FlowSchedule): Promise<void> => {
      if (rowBusyId) return
      setRowBusyId(schedule.id)
      try {
        const updated = await updateSchedule(schedule.id, { enabled: !schedule.enabled })
        setSchedules((prev) => (prev ?? []).map((s) => (s.id === schedule.id ? updated : s)))
        setBanner(null)
        onChanged?.()
      } catch (err) {
        setBanner(describeTriggerError(err, t('保存失败')))
        void load()
      } finally {
        setRowBusyId(null)
      }
    },
    [rowBusyId, onChanged, load, t],
  )

  const remove = useCallback(
    async (schedule: FlowSchedule): Promise<void> => {
      if (rowBusyId) return
      if (!window.confirm(t('删除这条定时配置？之后不会再自动起跑。'))) return
      setRowBusyId(schedule.id)
      try {
        await deleteSchedule(schedule.id)
        setSchedules((prev) => (prev ?? []).filter((s) => s.id !== schedule.id))
        setEditing((cur) => (cur && cur !== 'new' && cur.id === schedule.id ? null : cur))
        setBanner(null)
        toast.success(t('已删除定时配置'))
        onChanged?.()
      } catch (err) {
        setBanner(describeTriggerError(err, t('删除失败')))
      } finally {
        setRowBusyId(null)
      }
    },
    [rowBusyId, onChanged, toast, t],
  )

  const onSaved = useCallback(
    (saved: FlowSchedule, created: boolean): void => {
      setSchedules((prev) => [...(prev ?? []).filter((s) => s.id !== saved.id), saved])
      setEditing(null)
      setBanner(null)
      toast.success(created ? t('已创建定时配置') : t('已保存'))
      onChanged?.()
    },
    [onChanged, toast, t],
  )

  const list = schedules ?? []

  return (
    <>
      <div className="drawer-backdrop open" onClick={onClose} aria-hidden="true" />
      <div
        className="modal-dialog open lg sched-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('定时触发')}
      >
        <div className="modal-head">
          <div className="sched-head-text">
            <h2 className="modal-title">{t('定时触发')}</h2>
            <div className="sched-subtitle">
              {t('按 cron 表达式在后台按时起跑「{name}」，无需开着任何页面。', { name: flowName })}
            </div>
          </div>
          <button type="button" className="icon-btn" aria-label={t('关闭')} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>

        <div className="modal-body">
          {banner ? (
            <div className="modal-error" role="alert">
              {banner.reason}
              {banner.detail ? <div className="sched-error-detail">{banner.detail}</div> : null}
            </div>
          ) : null}

          <section className="form-section sched-section">
            <div className="form-section-label">{t('定时配置')}</div>
            {schedules === null ? (
              <div className="modal-loading">{t('加载中…')}</div>
            ) : list.length === 0 ? (
              <div className="sched-empty">{t('还没有定时配置。')}</div>
            ) : (
              <ul className="sched-list">
                {list.map((s) => {
                  const lastLabel = scheduleLastStatusLabel(s.lastStatus)
                  const lastNote = scheduleLastStatusNote(s.lastStatus)
                  const busy = rowBusyId === s.id
                  return (
                    <li
                      key={s.id}
                      className={`sched-item${s.enabled ? '' : ' is-off'}`}
                      data-schedule-id={s.id}
                      data-enabled={s.enabled ? 'true' : 'false'}
                    >
                      <div className="sched-item-main">
                        <div className="sched-item-title">
                          <span className="sched-name">{s.name || s.cron}</span>
                          <code className="sched-cron">{s.cron}</code>
                          <span className="sched-tz">
                            {timezoneLabel(s.timezone, t('网关本地时区'))}
                          </span>
                          {s.catchUp === 'run_once' ? (
                            <span className="sched-tag" data-testid="sched-tag-catch-up">
                              {t('错过补跑')}
                            </span>
                          ) : null}
                          {s.overlap === 'allow' ? (
                            <span className="sched-tag" data-testid="sched-tag-overlap">
                              {t('允许并行')}
                            </span>
                          ) : null}
                        </div>
                        <dl className="sched-meta">
                          <div className="sched-meta-row">
                            <dt>{t('下次运行')}</dt>
                            <dd data-testid="sched-next">
                              {s.enabled ? formatTriggerTime(s.nextRunAt, s.timezone) : t('已停用')}
                            </dd>
                          </div>
                          <div className="sched-meta-row">
                            <dt>{t('上次触发')}</dt>
                            <dd data-testid="sched-last">
                              {lastLabel ? (
                                <span className={`sched-last sched-last-${s.lastStatus}`}>
                                  {t(lastLabel)}
                                </span>
                              ) : (
                                <span className="muted">{t('从未触发')}</span>
                              )}
                              {s.lastRunAt ? (
                                <span className="sched-last-time" title={timeTitle(s.lastRunAt)}>
                                  {timeAgo(s.lastRunAt, t)}
                                </span>
                              ) : null}
                              {lastNote ? (
                                <span className="sched-last-note">{t(lastNote)}</span>
                              ) : null}
                              {/* 查看运行 → 运行现场页（终稿 / 产出在那儿；画布是现场页上的票） */}
                              {s.lastRunId ? (
                                <Link className="sched-last-run" href={runPageHref(s.lastRunId)}>
                                  {t('查看运行')}
                                </Link>
                              ) : null}
                            </dd>
                          </div>
                        </dl>
                        {s.lastStatus === 'failed' && s.lastError ? (
                          <div className="sched-last-error" title={s.lastError}>
                            {s.lastError}
                          </div>
                        ) : null}
                        {s.lastStatus === 'catch_up' && s.lastError ? (
                          <div className="sched-last-detail" title={s.lastError}>
                            {s.lastError}
                          </div>
                        ) : null}
                      </div>
                      <div className="sched-item-actions">
                        <label className="switch sched-switch">
                          <input
                            type="checkbox"
                            checked={s.enabled}
                            disabled={busy}
                            onChange={() => void toggle(s)}
                            aria-label={s.enabled ? t('停用') : t('启用')}
                            data-testid="sched-enabled"
                          />
                          <span className="track" />
                        </label>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy}
                          onClick={() => setEditing(s)}
                        >
                          {t('编辑')}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={busy}
                          onClick={() => void remove(s)}
                        >
                          {t('删除')}
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
            {!editing ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm sched-add"
                onClick={() => setEditing('new')}
              >
                <Icon name="plus" className="ic-14" />
                {t('新建定时')}
              </button>
            ) : null}
          </section>

          {editing ? (
            <ScheduleForm
              key={editing === 'new' ? 'new' : editing.id}
              flowId={flowId}
              schedule={editing === 'new' ? null : editing}
              directories={directories}
              onCancel={() => setEditing(null)}
              onSaved={onSaved}
            />
          ) : null}
        </div>

        {/* 表单摊开时底部只留表单自己的吸底操作栏（取消 / 创建）——否则两行按钮叠在一起；
            关对话框仍有头部 ×、Esc 与点遮罩三条路 */}
        {!editing ? (
          <div className="modal-foot">
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
              {t('关闭')}
            </button>
          </div>
        ) : null}
      </div>
    </>
  )
}

type PreviewState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'valid'; next: string[] }
  | {
      kind: 'invalid'
      /** 已过 t() 的人话（按网关 code + reason 出，见 cronIssueText）。 */
      error: string
      /** 解析库的英文原文（悬停看；不当正文）。 */
      technical: string | null
    }
  | { kind: 'unavailable' }

interface ScheduleFormProps {
  flowId: string
  /** null = 新建。 */
  schedule: FlowSchedule | null
  directories: Array<{ id: string; path: string; name?: string }>
  onCancel: () => void
  onSaved: (saved: FlowSchedule, created: boolean) => void
}

/**
 * 「重复方式」的控件取值（2026-12-26 产品走查）。它是 cron 表达式的派生视图
 * （换算在 lib/schedule-presets）：选一种方式或改控件 → 写回表达式；手改表达式 →
 * 亮着的方式自动跟着变。表达式始终是唯一真相，提交 / 预览 / 校验走的还是原来那条路。
 */
interface PresetDraft {
  /** `HH:MM`。 */
  time: string
  weekdays: Weekday[]
  every: number
  unit: 'hours' | 'minutes'
}

const PRESET_KIND_LABEL: Record<PresetKind, string> = {
  daily: '每天',
  weekly: '每周',
  interval: '每隔',
  custom: '自定义',
}
const PRESET_KINDS: readonly PresetKind[] = ['daily', 'weekly', 'interval', 'custom']

const defaultDraft = (): PresetDraft => ({ time: '09:00', weekdays: [1], every: 1, unit: 'hours' })

/** 把一种已认出的表达式的取值并进控件；认不出（自定义）则控件保持原值。 */
function draftFrom(preset: SchedulePreset, fallback: PresetDraft): PresetDraft {
  switch (preset.kind) {
    case 'daily':
      return { ...fallback, time: preset.time }
    case 'weekly':
      return { ...fallback, weekdays: preset.weekdays, time: preset.time }
    case 'interval':
      return { ...fallback, every: preset.every, unit: preset.unit }
    default:
      return fallback
  }
}

function toPreset(kind: PresetKind, draft: PresetDraft): SchedulePreset {
  switch (kind) {
    case 'daily':
      return { kind, time: draft.time }
    case 'weekly':
      return { kind, weekdays: draft.weekdays, time: draft.time }
    case 'interval':
      return { kind, every: draft.every, unit: draft.unit }
    default:
      return { kind: 'custom' }
  }
}

/** 新建 / 编辑表单（按 editing key 重挂 —— 每次打开都是干净的初值）。 */
function ScheduleForm({
  flowId,
  schedule,
  directories,
  onCancel,
  onSaved,
}: ScheduleFormProps): React.ReactElement {
  const { t } = useI18n()
  const [name, setName] = useState(schedule?.name ?? '')
  const [cron, setCron] = useState(schedule?.cron ?? '')
  // 重复方式：亮着哪一项由表达式反推（presetKind）；下面摆哪一组控件（panelKind）
  // 平时与它一致——点切换钮、手改表达式都会让两者对齐。唯一的不一致是「每周」把
  // 星期全取消：表达式暂时为空、哪一项都不亮，但控件要留着让人把星期选回来。
  const [draft, setDraft] = useState<PresetDraft>(() =>
    draftFrom(cronToPreset(schedule?.cron ?? ''), defaultDraft()),
  )
  const [panelKind, setPanelKind] = useState<PresetKind>(
    () => cronToPreset(schedule?.cron ?? '').kind,
  )
  const presetKind = cronToPreset(cron).kind
  const cronInputRef = useRef<HTMLInputElement | null>(null)
  // 时区：新建缺省浏览器的 IANA 名；留空 = 网关本地时区
  const [timezone, setTimezone] = useState(schedule ? schedule.timezone : browserTimezone())
  const [input, setInput] = useState(schedule ? scheduleInputText(schedule.input) : '')
  // 目录：null = 用户没碰过 → 按调度 / 缺省值推导（目录清单是异步到的，不能只在
  // 首帧算一次）。编辑态的「无目录」要保持无目录 —— 不拿缺省值去覆盖。
  const [dirChoice, setDirChoice] = useState<string | null>(null)
  const dirId =
    dirChoice ?? (schedule ? (schedule.directoryId ?? '') : defaultTriggerDirId(directories))
  const [enabled, setEnabled] = useState(schedule ? schedule.enabled : true)
  // 交付策略：新建取缺省（不补跑 / 上一轮没完就跳过），编辑取该调度的现值
  const [catchUp, setCatchUp] = useState(schedule ? schedule.catchUp === 'run_once' : false)
  const [skipOverlap, setSkipOverlap] = useState(schedule ? schedule.overlap !== 'allow' : true)
  const [preview, setPreview] = useState<PreviewState>({ kind: 'idle' })
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<Reason | null>(null)

  // cron / 时区任一变化 → 防抖 300ms 调网关预览（在途请求随输入作废）
  useEffect(() => {
    // 空表达式不算错：刚打开的空表单不该先亮一个红错（提交按钮另行按空值禁用）
    if (!cron.trim()) {
      setPreview({ kind: 'idle' })
      return
    }
    const quick = quickCronError(cron)
    if (quick) {
      setPreview({ kind: 'invalid', error: t(quick.key, quick.params), technical: null })
      return
    }
    setPreview((prev) => (prev.kind === 'checking' ? prev : { kind: 'checking' }))
    const controller = new AbortController()
    let cancelled = false
    const timer = setTimeout(() => {
      void previewCron(cron, timezone, controller.signal)
        .then((res) => {
          if (cancelled) return
          if (res.valid) {
            setPreview({ kind: 'valid', next: res.next })
            return
          }
          const issue = cronIssueText(res, t)
          setPreview({ kind: 'invalid', error: issue.text, technical: issue.technical })
        })
        .catch(() => {
          if (!cancelled) setPreview({ kind: 'unavailable' })
        })
    }, PREVIEW_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
      controller.abort()
    }
    // t 随语言变（useCallback 按 locale 记忆）：切语言时已亮的报错要跟着换文案
  }, [cron, timezone, t])

  const inputError = scheduleInputError(input)
  const inputErrorText = inputError ? t(inputError.key, inputError.params) : null
  const zone = timezone.trim()
  const dirMissing = dirId !== '' && !directories.some((d) => d.id === dirId)
  const cronInvalid = preview.kind === 'invalid'
  const hasCron = Boolean(cron.trim())

  /** 改控件 → 换算成表达式写回；凑不出合法表达式时写空串（提交按钮据此禁用）。 */
  const applyDraft = (next: PresetDraft, kind: PresetKind): void => {
    setDraft(next)
    setCron(presetToCron(toPreset(kind, next)) ?? '')
  }

  /** 点一种重复方式：控件从「当前表达式恰好就是这个方式」继承取值，否则用缺省。 */
  const chooseKind = (kind: PresetKind): void => {
    if (kind === 'custom') {
      // 不清空表达式：点「自定义」多半是想在现有基础上手改。表达式仍是某种预设时
      // 控件保持原样（与亮着的那一项一致），真的改成了别的形状再由 editCron 收起。
      cronInputRef.current?.focus()
      if (presetKind === 'custom') setPanelKind('custom')
      return
    }
    setPanelKind(kind)
    const current = cronToPreset(cron)
    applyDraft(draftFrom(current.kind === kind ? current : { kind: 'custom' }, draft), kind)
  }

  /** 手改表达式：认出是哪种方式，控件就换成那一种（亮着「每天」时下面不该还是
   *  「每隔」的控件）；认不出（自定义）则收起预设控件——表达式框本身就是它的编辑面。 */
  const editCron = (value: string): void => {
    const preset = cronToPreset(value)
    setCron(value)
    setPanelKind(preset.kind)
    if (preset.kind !== 'custom') setDraft(draftFrom(preset, draft))
  }

  const submit = async (): Promise<void> => {
    if (submitting) return
    // 本地可判的先拦；预览已判非法也拦（预览未回 / 不可用则交给网关 400 兜底）
    const local = quickCronError(cron) ?? inputError
    if (local) {
      setFormError({ reason: t(local.key, local.params), detail: null })
      return
    }
    if (preview.kind === 'invalid') {
      setFormError({ reason: preview.error, detail: null })
      return
    }
    setSubmitting(true)
    setFormError(null)
    const body = {
      name,
      cron,
      timezone,
      input,
      directoryId: dirId,
      enabled,
      catchUp: catchUp ? ('run_once' as const) : ('skip' as const),
      overlap: skipOverlap ? ('skip' as const) : ('allow' as const),
    }
    try {
      const saved = schedule
        ? await updateSchedule(schedule.id, body)
        : await createSchedule(flowId, body)
      onSaved(saved, !schedule)
    } catch (err) {
      // 带 cron 机器码的 400 按码出本地化人话；其余给网关的 error + detail
      setFormError(describeTriggerError(err, t('保存失败'), t))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form
      className="sched-form"
      data-testid="schedule-form"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <div className="form-section-label">{schedule ? t('编辑定时') : t('新建定时')}</div>
      <div className="sched-grid">
        <div className="field">
          <label htmlFor="sched-name">{t('名称')}</label>
          <input
            id="sched-name"
            className="input"
            value={name}
            maxLength={SCHEDULE_NAME_MAX_CHARS}
            placeholder={t('可选，便于识别，如「每天九点晨报」')}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="sched-timezone">{t('时区')}</label>
          <input
            id="sched-timezone"
            className="input"
            value={timezone}
            maxLength={64}
            placeholder={browserTimezone()}
            onChange={(e) => setTimezone(e.target.value)}
          />
          <span className="field-hint">{t('留空 = 网关本地时区')}</span>
        </div>
      </div>

      <fieldset className="sched-repeat" data-testid="schedule-repeat">
        <legend className="form-section-label">{t('重复方式')}</legend>
        <div className="sched-repeat-kinds">
          {PRESET_KINDS.map((k) => {
            const active = hasCron && presetKind === k
            return (
              <button
                key={k}
                type="button"
                className={`sched-repeat-kind${active ? ' is-active' : ''}`}
                aria-pressed={active}
                data-testid={`sched-repeat-${k}`}
                onClick={() => chooseKind(k)}
              >
                {t(PRESET_KIND_LABEL[k])}
              </button>
            )
          })}
        </div>

        {panelKind === 'daily' ? (
          <label className="sched-repeat-control">
            <span>{t('时间')}</span>
            <input
              type="time"
              className="input"
              value={draft.time}
              onChange={(e) => applyDraft({ ...draft, time: e.target.value }, 'daily')}
            />
          </label>
        ) : null}

        {panelKind === 'weekly' ? (
          <>
            <div className="sched-weekdays" role="group" aria-label={t('星期')}>
              {WEEKDAYS_MONDAY_FIRST.map((d) => (
                <label key={d} className="sched-weekday">
                  <input
                    type="checkbox"
                    checked={draft.weekdays.includes(d)}
                    onChange={(e) =>
                      applyDraft(
                        {
                          ...draft,
                          weekdays: e.target.checked
                            ? [...draft.weekdays, d]
                            : draft.weekdays.filter((x) => x !== d),
                        },
                        'weekly',
                      )
                    }
                  />
                  <span>{t(WEEKDAY_LABEL[d])}</span>
                </label>
              ))}
            </div>
            {draft.weekdays.length === 0 ? (
              <span className="sched-field-error" role="alert">
                {t('至少选一天')}
              </span>
            ) : null}
            <label className="sched-repeat-control">
              <span>{t('时间')}</span>
              <input
                type="time"
                className="input"
                value={draft.time}
                onChange={(e) => applyDraft({ ...draft, time: e.target.value }, 'weekly')}
              />
            </label>
          </>
        ) : null}

        {panelKind === 'interval' ? (
          <label className="sched-repeat-control">
            <span>{t('每隔')}</span>
            <input
              type="number"
              className="input sched-repeat-every"
              min={1}
              max={draft.unit === 'minutes' ? 59 : 23}
              value={draft.every}
              onChange={(e) => applyDraft({ ...draft, every: Number(e.target.value) }, 'interval')}
            />
            <select
              className="select"
              value={draft.unit}
              onChange={(e) =>
                applyDraft({ ...draft, unit: e.target.value as 'hours' | 'minutes' }, 'interval')
              }
            >
              <option value="hours">{t('小时')}</option>
              <option value="minutes">{t('分钟')}</option>
            </select>
          </label>
        ) : null}
      </fieldset>

      <div className="field">
        <label htmlFor="sched-cron">{t('cron 表达式')}</label>
        <input
          id="sched-cron"
          ref={cronInputRef}
          className={`input mono${cronInvalid ? ' invalid' : ''}`}
          value={cron}
          maxLength={SCHEDULE_CRON_MAX_CHARS}
          placeholder={t('例如 0 9 * * *（每天 09:00）')}
          autoFocus
          aria-invalid={cronInvalid}
          aria-describedby="sched-cron-preview"
          onChange={(e) => editCron(e.target.value)}
        />
        {presetKind !== 'custom' && hasCron ? (
          <span className="field-hint">
            {t('由上面的选择生成；直接修改这里就变成自定义表达式')}
          </span>
        ) : null}
      </div>
      <div
        id="sched-cron-preview"
        className={`sched-preview${cronInvalid ? ' is-invalid' : ''}${preview.kind === 'valid' ? ' is-valid' : ''}`}
        data-testid="cron-preview"
        data-state={preview.kind}
      >
        {preview.kind === 'idle' ? (
          <span className="muted">{t('输入表达式后即时预览未来 5 次触发时刻。')}</span>
        ) : null}
        {preview.kind === 'checking' ? <span className="muted">{t('校验中…')}</span> : null}
        {cronInvalid ? (
          <span className="sched-preview-error" role="alert" title={preview.technical ?? undefined}>
            {preview.error}
          </span>
        ) : null}
        {preview.kind === 'unavailable' ? (
          <span className="muted">{t('预览不可用 —— 提交时由网关校验。')}</span>
        ) : null}
        {preview.kind === 'valid' ? (
          <>
            <span className="sched-preview-label">
              {t('接下来 {n} 次', { n: preview.next.length })}
              {zone ? ` · ${zone}` : ` · ${t('网关本地时区')}`}
            </span>
            <ol className="sched-preview-list" data-testid="cron-preview-list">
              {preview.next.map((iso) => (
                <li key={iso}>{formatTriggerTime(iso, zone)}</li>
              ))}
            </ol>
          </>
        ) : null}
      </div>

      <div className="field">
        <label htmlFor="sched-input">{t('运行输入')}</label>
        <textarea
          id="sched-input"
          className="textarea"
          rows={3}
          value={input}
          placeholder={t('每次起跑时交给流程的任务内容；留空则不带输入')}
          onChange={(e) => setInput(e.target.value)}
        />
        {inputErrorText ? (
          <span className="sched-field-error" role="alert">
            {inputErrorText}
          </span>
        ) : null}
      </div>

      <div className="field">
        <label htmlFor="sched-dir">{t('项目目录')}</label>
        <select
          id="sched-dir"
          className="select"
          value={dirId}
          onChange={(e) => setDirChoice(e.target.value)}
        >
          <option value="">{t('（无目录 — Agent 在网关目录运行）')}</option>
          {dirMissing ? <option value={dirId}>{t('（已删除的目录）')}</option> : null}
          {directories.map((d) => (
            <option key={d.id} value={d.id} title={d.path}>
              {directoryOptionLabel(d)}
            </option>
          ))}
        </select>
        <span className="field-hint">{t('Agent 将在所选项目目录中读写文件、执行命令')}</span>
      </div>

      <label className="switch sched-form-switch">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <span className="track" />
        <span className="switch-label">{schedule ? t('启用') : t('创建后立即启用')}</span>
      </label>

      <section className="sched-policies" data-testid="schedule-policies">
        <div className="form-section-label">{t('交付策略')}</div>
        <label className="switch sched-form-switch">
          <input
            type="checkbox"
            checked={catchUp}
            onChange={(e) => setCatchUp(e.target.checked)}
            data-testid="sched-catch-up"
          />
          <span className="track" />
          <span className="switch-label">{t('错过的触发补跑一次')}</span>
        </label>
        <span className="sched-policy-hint">
          {t('电脑休眠或网关停机期间错过的触发，恢复后立即补跑（7 天内）')}
        </span>
        <label className="switch sched-form-switch">
          <input
            type="checkbox"
            checked={skipOverlap}
            onChange={(e) => setSkipOverlap(e.target.checked)}
            data-testid="sched-overlap-skip"
          />
          <span className="track" />
          <span className="switch-label">{t('上一轮没跑完就跳过本次')}</span>
        </label>
        <span className="sched-policy-hint">
          {t('上一轮运行仍在进行（含等待输入）时不叠新一轮，避免重复交付与双倍成本')}
        </span>
      </section>

      {/* 底栏吸底（样式见 .sched-form-foot）：表单比对话框高时「创建」不必滚到底才看得见，
          提交报错也留在按钮旁边而不是被盖在滚动区里 */}
      <div className="sched-form-foot">
        {formError ? (
          <div className="modal-error" role="alert">
            {formError.reason}
            {formError.detail ? <div className="sched-error-detail">{formError.detail}</div> : null}
          </div>
        ) : null}

        <div className="sched-form-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onCancel}
            disabled={submitting}
          >
            {t('取消')}
          </button>
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={submitting || cronInvalid || !cron.trim()}
          >
            {submitting ? t('保存中…') : schedule ? t('保存') : t('创建')}
          </button>
        </div>
      </div>
    </form>
  )
}
