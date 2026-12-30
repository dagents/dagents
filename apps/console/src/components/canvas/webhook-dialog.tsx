'use client'

/**
 * WebhookDialog —— 画布「Webhook」对话框（2026-11 后台工作流）：每流程至多一个
 * 入站钩子。外部系统 POST 网关的 `/api/v1/hooks/<token>` 即起跑该流程 —— 这是
 * 管理面（console BFF → gateway `GET/PUT/DELETE /api/v1/workflows/:id/webhook`）；
 * 入站触发面不经 console。
 *
 * token 的生命周期是本对话框的核心约束：网关只存 sha-256，明文**只在铸造那一刻**
 * 的 PUT 回包里出现（首次配置，或 `rotate: true`）—— 所以铸造后的揭示面板要
 * 显眼、带「只显示一次」警示与复制按钮；GET 永远拿不回旧 token，忘了只能重新
 * 生成（旧地址立即失效）。
 *
 * curl 示例的地址（2026-12-29 产品经理走查第 1 轮 P2-7）：此前写死 `http://127.0.0.1:8080`——
 * 桌面版端口让位 / 多开一份网关时复制出去的就是错地址。现在先问 BFF「本控制台连的网关
 * 在环回的哪个端口」（lib/gateway-info，只认环回、不暴露内部拓扑），拿到就用真地址；网关在
 * 别处（Docker 内部主机名 / 远程）才退回占位地址并明示「替换成你的网关地址」。
 */

import { useCallback, useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/toast'
import { useDirectories } from '@/components/use-directories'
import { DirectorySelect } from '@/components/directory-select'
import { useI18n } from '@/i18n'
import { timeAgo, timeTitle } from '@/lib/format'
import { fetchGatewayOrigin } from '@/lib/gateway-info'
import {
  buildWebhookCurl,
  DEFAULT_GATEWAY_ORIGIN_HINT,
  defaultTriggerDirId,
  deleteWebhook,
  describeTriggerError,
  getWebhook,
  putWebhook,
  type FlowWebhook,
} from '@/lib/flow-triggers'
import './webhook-dialog.css'

export interface WebhookDialogProps {
  open: boolean
  onClose: () => void
  flowId: string
  flowName: string
  /** 钩子发生增 / 删 / 改后回调（工具栏指示点据此重拉）。 */
  onChanged?: () => void
}

interface Reason {
  reason: string
  detail: string | null
}

type BusyKind = 'enable' | 'disable' | 'rotate' | 'save-dir' | 'delete'

/** 外壳只负责开合（同 ScheduleDialog：关着时不挂任何会发请求的 hook）。 */
export function WebhookDialog({
  open,
  onClose,
  flowId,
  flowName,
  onChanged,
}: WebhookDialogProps): React.ReactElement | null {
  if (!open) return null
  return (
    <WebhookDialogBody
      flowId={flowId}
      flowName={flowName}
      onClose={onClose}
      onChanged={onChanged}
    />
  )
}

function WebhookDialogBody({
  flowId,
  flowName,
  onClose,
  onChanged,
}: Omit<WebhookDialogProps, 'open'>): React.ReactElement {
  const { t } = useI18n()
  const toast = useToast()
  const { directories, upsert: upsertDirectory } = useDirectories()

  /** undefined = 加载中；null = 未配置。 */
  const [webhook, setWebhook] = useState<FlowWebhook | null | undefined>(undefined)
  const [banner, setBanner] = useState<Reason | null>(null)
  const [busy, setBusy] = useState<BusyKind | null>(null)
  /** 本次会话内刚铸造的 token + path —— 揭示面板的唯一数据源（关窗即失）。 */
  const [minted, setMinted] = useState<{ token: string; path: string } | null>(null)
  // 目录：null = 用户没碰过 → 按钩子 / 缺省值推导（目录清单是异步到的，不能只在
  // 首帧算一次）。已配置的钩子「无目录」要保持无目录 —— 不拿缺省值去覆盖。
  const [dirChoice, setDirChoice] = useState<string | null>(null)
  const dirId =
    dirChoice ?? (webhook ? (webhook.directoryId ?? '') : defaultTriggerDirId(directories))
  const [copied, setCopied] = useState<'curl' | 'path' | null>(null)

  useEffect(() => {
    let cancelled = false
    void getWebhook(flowId)
      .then((hook) => {
        if (!cancelled) setWebhook(hook)
      })
      .catch((err: unknown) => {
        if (!cancelled) setBanner(describeTriggerError(err, t('加载失败')))
      })
    return () => {
      cancelled = true
    }
  }, [flowId, t])

  // Esc 关闭（画布其它面板同款键盘语义）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  /** 所有写操作共用：串行化 + 错误收口 + 变更通知。 */
  const run = useCallback(
    async (kind: BusyKind, fallback: string, fn: () => Promise<void>): Promise<void> => {
      if (busy) return
      setBusy(kind)
      setBanner(null)
      try {
        await fn()
        onChanged?.()
      } catch (err) {
        setBanner(describeTriggerError(err, fallback))
      } finally {
        setBusy(null)
      }
    },
    [busy, onChanged],
  )

  const acceptMint = useCallback((hook: FlowWebhook): void => {
    setWebhook(hook)
    if (hook.token && hook.path) setMinted({ token: hook.token, path: hook.path })
  }, [])

  const enable = useCallback((): Promise<void> => {
    return run('enable', t('启用失败'), async () => {
      const hook = await putWebhook(flowId, { enabled: true, directoryId: dirId || null })
      acceptMint(hook)
      // 首次配置的回包带一次性 token —— 揭示面板就是回执；重新启用（不铸造）才 toast
      if (!hook.token) toast.success(t('Webhook 已启用'))
    })
  }, [run, flowId, dirId, acceptMint, toast, t])

  const disable = useCallback((): Promise<void> => {
    // 停用不带 rotate：库内哈希原样保留，已保存的地址在重新启用后继续有效
    return run('disable', t('停用失败'), async () => {
      setWebhook(await putWebhook(flowId, { enabled: false }))
    })
  }, [run, flowId, t])

  const rotate = useCallback((): Promise<void> | undefined => {
    if (!window.confirm(t('重新生成 token？旧地址立即失效，新 token 只显示一次。')))
      return undefined
    return run('rotate', t('重新生成失败'), async () => {
      acceptMint(await putWebhook(flowId, { enabled: webhook?.enabled ?? true, rotate: true }))
    })
  }, [run, flowId, webhook, acceptMint, t])

  const saveDir = useCallback((): Promise<void> => {
    return run('save-dir', t('保存失败'), async () => {
      setWebhook(
        await putWebhook(flowId, {
          enabled: webhook?.enabled ?? false,
          directoryId: dirId || null,
        }),
      )
    })
  }, [run, flowId, webhook, dirId, t])

  const remove = useCallback((): Promise<void> | undefined => {
    if (!window.confirm(t('删除 Webhook？外部系统将无法再触发这个流程。'))) return undefined
    return run('delete', t('删除失败'), async () => {
      await deleteWebhook(flowId)
      setWebhook(null)
      setMinted(null)
      setDirChoice(null)
      toast.success(t('已删除 Webhook'))
    })
  }, [run, flowId, toast, t])

  const copy = useCallback(async (text: string, which: 'curl' | 'path'): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(which)
      window.setTimeout(() => setCopied((cur) => (cur === which ? null : cur)), 2000)
    } catch {
      // 剪贴板不可用（非安全上下文等）—— 地址仍可手动选中复制
    }
  }, [])

  const configured = webhook != null
  const enabled = webhook?.enabled === true
  const dirDirty = configured && dirId !== (webhook?.directoryId ?? '')
  // 示例地址：本控制台连接的网关（环回）的真端口；拿不到 → 本机默认占位（P2-7）
  const [gatewayOrigin, setGatewayOrigin] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    void fetchGatewayOrigin(controller.signal).then((o) => {
      if (!controller.signal.aborted && o) setGatewayOrigin(o)
    })
    return () => controller.abort()
  }, [])
  const curlOrigin = gatewayOrigin ?? DEFAULT_GATEWAY_ORIGIN_HINT
  const curl = minted ? buildWebhookCurl(minted.path, curlOrigin) : ''
  // 已配置但未揭示（重开对话框）：地址里没有 token，示例用占位符——调用约定
  // （幂等 / 限流 / 请求体映射）不该只在「创建那一刻」的面板里出现（挑刺客户第 3 轮）
  const curlTemplate =
    configured && !minted ? buildWebhookCurl('/api/v1/hooks/<token>', curlOrigin) : ''
  const stateLabel =
    webhook === undefined
      ? t('加载中…')
      : !configured
        ? t('未配置')
        : enabled
          ? t('已启用')
          : t('已停用')

  /** 调用约定之一：幂等（揭示面板与已配置态都常驻——token 只显示一次，约定不该也是）。 */
  const guardNote = (
    <div className="wh-hint" data-testid="webhook-guard-note">
      {t(
        '重复投递保护：带相同 Idempotency-Key 的请求只起跑一次，重复的请求拿回同一个 runId；触发过于频繁会得到 429（每个 Webhook 每分钟至多 30 次起跑，响应带 Retry-After）。',
      )}
    </div>
  )

  return (
    <>
      <div className="drawer-backdrop open" onClick={onClose} aria-hidden="true" />
      <div
        className="modal-dialog open wh-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('Webhook 触发')}
      >
        <div className="modal-head">
          <div className="wh-head-text">
            <h2 className="modal-title">{t('Webhook 触发')}</h2>
            <div className="wh-subtitle">
              {t('给外部系统一个地址：POST 到它就在后台起跑「{name}」，请求体作为运行输入。', {
                name: flowName,
              })}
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
              {banner.detail ? <div className="wh-error-detail">{banner.detail}</div> : null}
            </div>
          ) : null}

          {/* ── 状态 ── */}
          <section className="form-section wh-section">
            <div className="form-section-label">{t('状态')}</div>
            <div className="wh-state-row">
              <span
                className={`wh-state${!configured ? ' is-none' : enabled ? ' is-on' : ' is-off'}`}
                data-testid="webhook-state"
                data-state={!configured ? 'none' : enabled ? 'enabled' : 'disabled'}
              >
                <span className="wh-state-dot" aria-hidden="true" />
                {stateLabel}
              </span>
              {configured ? (
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={enabled}
                    disabled={busy !== null}
                    onChange={() => void (enabled ? disable() : enable())}
                    aria-label={t('启用 Webhook')}
                    data-testid="webhook-enabled"
                  />
                  <span className="track" />
                  <span className="switch-label">{t('启用 Webhook')}</span>
                </label>
              ) : null}
            </div>
            {configured ? (
              <div className="wh-meta" data-testid="webhook-last-triggered">
                {t('上次触发')}
                {webhook?.lastTriggeredAt ? (
                  <span title={timeTitle(webhook.lastTriggeredAt)}>
                    {timeAgo(webhook.lastTriggeredAt, t)}
                  </span>
                ) : (
                  <span className="muted">{t('尚未触发')}</span>
                )}
              </div>
            ) : null}
          </section>

          {/* ── 地址 ── */}
          <section className="form-section wh-section">
            <div className="form-section-label">{t('Webhook 地址')}</div>
            {minted ? (
              <div className="wh-reveal" role="status" data-testid="webhook-reveal">
                <div className="wh-warning" role="alert">
                  <Icon name="alertTriangle" className="ic-14" />
                  <span>
                    {t(
                      'Token 只显示这一次 —— 网关只保存它的哈希，关掉后就无法再查看。请立即复制保存。',
                    )}
                  </span>
                </div>
                <code className="wh-path" data-testid="webhook-path">
                  {minted.path}
                </code>
                <div className="wh-hint" data-testid="webhook-origin-hint">
                  {gatewayOrigin
                    ? t(
                        '示例地址就是本控制台连接的网关（{origin}）；经反向代理或 Docker 对外暴露时换成实际地址。',
                        {
                          origin: gatewayOrigin,
                        },
                      )
                    : t('地址相对于网关（本机默认 {origin}）—— 替换成你的网关地址即可。', {
                        origin: DEFAULT_GATEWAY_ORIGIN_HINT,
                      })}
                </div>
                <pre className="wh-curl">
                  <code data-testid="webhook-curl">{curl}</code>
                </pre>
                {guardNote}
                <div className="wh-reveal-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void copy(curl, 'curl')}
                  >
                    <Icon name="copy" className="ic-14" />
                    {copied === 'curl' ? t('已复制') : t('复制 curl 示例')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => void copy(minted.path, 'path')}
                  >
                    {copied === 'path' ? t('已复制') : t('复制地址')}
                  </button>
                </div>
              </div>
            ) : configured ? (
              <div className="wh-note" data-testid="webhook-path-hidden">
                {enabled
                  ? t(
                      '地址已在配置时显示过（只显示一次）。没有保存？点下方「重新生成 token」换一个新地址。',
                    )
                  : t('已停用：外部系统 POST 该地址会得到 409，重新启用后原地址继续有效。')}
              </div>
            ) : (
              <div className="wh-note">
                {t('启用后得到一个地址 /api/v1/hooks/<token>，外部系统 POST 到它即起跑。')}
              </div>
            )}
            {curlTemplate ? (
              <>
                <pre className="wh-curl">
                  <code data-testid="webhook-curl-template">{curlTemplate}</code>
                </pre>
                <div className="wh-hint">{t('调用示例——把 <token> 换成你保存的地址。')}</div>
              </>
            ) : null}
            {configured && !minted ? guardNote : null}
            <div className="wh-hint">
              {t(
                '请求体若是含字符串 input 字段的 JSON 对象，取该字段作为运行输入；否则整个请求体原文即输入（上限 64KB）。',
              )}
            </div>
          </section>

          {/* ── 项目目录 ── */}
          <section className="form-section wh-section">
            <div className="field">
              <label htmlFor="wh-dir">{t('项目目录')}</label>
              <DirectorySelect
                id="wh-dir"
                className="select"
                directories={directories}
                value={dirId}
                disabled={busy !== null || webhook === undefined}
                onChange={setDirChoice}
                onAdded={(dir) => {
                  upsertDirectory(dir)
                  setDirChoice(dir.id)
                }}
                emptyOption={t('（无目录 — Agent 在网关目录运行）')}
                missingOption={t('（已删除的目录）')}
              />
              <span className="field-hint">{t('Webhook 触发的运行在这个目录里执行。')}</span>
            </div>
            {dirDirty ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm wh-save-dir"
                disabled={busy !== null}
                onClick={() => void saveDir()}
              >
                {busy === 'save-dir' ? t('保存中…') : t('保存目录')}
              </button>
            ) : null}
          </section>

          {/* ── 危险区 ── */}
          {configured ? (
            <section className="form-section wh-section wh-danger">
              <div className="form-section-label">{t('危险区')}</div>
              <div className="wh-danger-row">
                <div className="wh-danger-text">
                  <div className="wh-danger-title">{t('重新生成 token')}</div>
                  <div className="wh-danger-desc">
                    {t('换一个新地址；旧地址立即失效，新 token 同样只显示一次。')}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busy !== null}
                  data-testid="webhook-rotate"
                  onClick={() => void rotate()}
                >
                  {busy === 'rotate' ? t('生成中…') : t('重新生成 token')}
                </button>
              </div>
              <div className="wh-danger-row">
                <div className="wh-danger-text">
                  <div className="wh-danger-title">{t('删除 Webhook')}</div>
                  <div className="wh-danger-desc">{t('外部系统将无法再触发这个流程。')}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={busy !== null}
                  data-testid="webhook-delete"
                  onClick={() => void remove()}
                >
                  {t('删除')}
                </button>
              </div>
            </section>
          ) : null}
        </div>

        <div className="modal-foot">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            {t('关闭')}
          </button>
          {!configured && webhook !== undefined ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy !== null}
              data-testid="webhook-enable"
              onClick={() => void enable()}
            >
              {busy === 'enable' ? t('启用中…') : t('启用 Webhook')}
            </button>
          ) : null}
        </div>
      </div>
    </>
  )
}
