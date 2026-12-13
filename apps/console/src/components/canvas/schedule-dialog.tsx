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
 * 不可用时不拦人，由网关 400 的 `error` + `detail` 兜底。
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
import { timeAgo, timeTitle } from '@/lib/format'
import {
  SCHEDULE_CRON_MAX_CHARS,
  SCHEDULE_NAME_MAX_CHARS,
  browserTimezone,
  createSchedule,
  deleteSchedule,
  describeTriggerError,
  formatTriggerTime,
  listSchedules,
  previewCron,
  quickCronError,
  rememberedRunDirId,
  scheduleInputError,
  scheduleInputText,
  scheduleLastStatusLabel,
  scheduleLastStatusNote,
  timezoneLabel,
  updateSchedule,
  type FlowSchedule,
} from '@/lib/flow-triggers'
import { runCanvasHref } from '@/lib/runs'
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
                              {s.lastRunId ? (
                                <Link
                                  className="sched-last-run"
                                  href={runCanvasHref(flowId, s.lastRunId)}
                                >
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

        <div className="modal-foot">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            {t('关闭')}
          </button>
        </div>
      </div>
    </>
  )
}

type PreviewState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'valid'; next: string[] }
  | { kind: 'invalid'; error: string | null }
  | { kind: 'unavailable' }

interface ScheduleFormProps {
  flowId: string
  /** null = 新建。 */
  schedule: FlowSchedule | null
  directories: Array<{ id: string; path: string; name?: string }>
  onCancel: () => void
  onSaved: (saved: FlowSchedule, created: boolean) => void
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
  // 时区：新建缺省浏览器的 IANA 名；留空 = 网关本地时区
  const [timezone, setTimezone] = useState(schedule ? schedule.timezone : browserTimezone())
  const [input, setInput] = useState(schedule ? scheduleInputText(schedule.input) : '')
  // 目录：null = 用户没碰过 → 按调度 / 记忆值推导（目录清单是异步到的，不能只在
  // 首帧算一次）。编辑态的「无目录」要保持无目录 —— 不拿记忆值去覆盖。
  const [dirChoice, setDirChoice] = useState<string | null>(null)
  const dirId =
    dirChoice ?? (schedule ? (schedule.directoryId ?? '') : rememberedRunDirId(directories))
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
      setPreview({ kind: 'invalid', error: quick })
      return
    }
    setPreview((prev) => (prev.kind === 'checking' ? prev : { kind: 'checking' }))
    const controller = new AbortController()
    let cancelled = false
    const timer = setTimeout(() => {
      void previewCron(cron, timezone, controller.signal)
        .then((res) => {
          if (cancelled) return
          setPreview(
            res.valid ? { kind: 'valid', next: res.next } : { kind: 'invalid', error: res.error },
          )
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
  }, [cron, timezone])

  const inputError = scheduleInputError(input)
  const zone = timezone.trim()
  const dirMissing = dirId !== '' && !directories.some((d) => d.id === dirId)
  const cronInvalid = preview.kind === 'invalid'
  const cronError = cronInvalid ? (preview.error ?? t('该表达式不会触发')) : null

  const submit = async (): Promise<void> => {
    if (submitting) return
    // 本地可判的先拦；预览已判非法也拦（预览未回 / 不可用则交给网关 400 兜底）
    const blocked = quickCronError(cron) ?? inputError ?? cronError
    if (blocked) {
      setFormError({ reason: blocked, detail: null })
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
      setFormError(describeTriggerError(err, t('保存失败')))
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

      <div className="field">
        <label htmlFor="sched-cron">{t('cron 表达式')}</label>
        <input
          id="sched-cron"
          className={`input mono${cronInvalid ? ' invalid' : ''}`}
          value={cron}
          maxLength={SCHEDULE_CRON_MAX_CHARS}
          placeholder={t('例如 0 9 * * *（每天 09:00）')}
          autoFocus
          aria-invalid={cronInvalid}
          aria-describedby="sched-cron-preview"
          onChange={(e) => setCron(e.target.value)}
        />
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
          <span className="sched-preview-error" role="alert">
            {cronError}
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
          placeholder={t('起跑时作为 {{$start.input}} 传入；留空则不带输入')}
          onChange={(e) => setInput(e.target.value)}
        />
        {inputError ? (
          <span className="sched-field-error" role="alert">
            {inputError}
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
            <option key={d.id} value={d.id}>
              {d.name || d.path}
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
    </form>
  )
}
