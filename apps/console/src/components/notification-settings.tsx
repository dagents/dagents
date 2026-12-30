'use client'

/**
 * NotificationSettings — self-contained settings card for desktop + sound
 * notification preferences.
 *
 * Renders three iOS-style toggle switches (desktop notifications / sound /
 * only-when-hidden), the current Notification.permission badge, a "请求
 * 通知权限" button when permission isn't granted, and a "测试通知"
 * button that fires a test notification + chime so the user can verify
 * their setup.
 *
 * All settings persist to localStorage via the helpers in
 * `use-task-notification` (key: 'dagents:notification-settings') and the
 * sound flag additionally mirrors to 'dagents:sound-enabled' for the
 * sound utility to read.
 *
 * Designed to drop into the existing 通知 tab in settings-view.tsx, but
 * is fully self-contained (own CSS import, own state, own handlers) so it
 * can also be placed anywhere else (onboarding, profile menu, …).
 */

import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '@/i18n'
import {
  readNotificationSettings,
  writeNotificationSettings,
  type NotificationSettings as NotificationSettingsState,
} from '@/lib/use-task-notification'

/** SSR-safe defaults — the REAL stored values load in an effect below.
 *  Reading localStorage during render caused hydration mismatches whenever
 *  the user had changed any switch (server renders defaults, client's first
 *  render renders the stored values). */
const SSR_DEFAULT_SETTINGS: NotificationSettingsState = {
  desktopEnabled: true,
  soundEnabled: true,
  onlyWhenHidden: false,
}
import {
  playSuccessSound,
  playSoftBeep,
  setSoundEnabled,
} from '@/lib/notification-sound'
import {
  apiReason,
  fetchRunEventsConfig,
  saveRunEventsConfig,
  sendRunEventsTest,
  type RunEventsConfig,
} from '@/lib/run-events'
import { ApiError } from '@/lib/api'
import '@/styles/notification-settings.css'

type PermissionState = 'default' | 'granted' | 'denied' | 'unsupported'

function getPermission(): PermissionState {
  if (typeof Notification === 'undefined') return 'unsupported'
  return Notification.permission as PermissionState
}

const PERMISSION_LABEL: Record<PermissionState, string> = {
  default: '未授权',
  granted: '已授权',
  denied: '已拒绝',
  unsupported: '不支持',
}

export function NotificationSettings(): React.ReactElement {
  const { t } = useI18n()
  const [settings, setSettings] = useState<NotificationSettingsState>(SSR_DEFAULT_SETTINGS)
  const [permission, setPermission] = useState<PermissionState>('unsupported')
  const [testHint, setTestHint] = useState<string | null>(null)
  // 站外通知出口（案例盈利轮 R3）：应用没开着时唯一会把「运行出事了」说出去
  // 的通道。null = 首拉在途 / 网关不可达（此时不渲染状态行，不冒充「未配置」）。
  const [outbound, setOutbound] = useState<RunEventsConfig | null>(null)
  const [outboundHint, setOutboundHint] = useState<string | null>(null)
  const [outboundBusy, setOutboundBusy] = useState(false)
  // 设置页保存（2026-12-26）：地址与签名密钥的输入态。网关不回完整地址与密钥，
  // 所以两个输入框始终从空开始——已保存时用占位说明「已保存到哪」「密钥已设置」。
  // 此前这一段只有一行「去改网关 .env 并重启」的提示，桌面形态下等于配不了。
  const [outboundUrl, setOutboundUrl] = useState('')
  const [outboundSecret, setOutboundSecret] = useState('')

  // Hydrate from storage / browser AFTER mount (see SSR_DEFAULT_SETTINGS).
  useEffect(() => {
    setSettings(readNotificationSettings())
    setPermission(getPermission())
    fetchRunEventsConfig()
      .then(setOutbound)
      .catch(() => setOutbound(null))
  }, [])

  // Re-sync permission state when the tab regains focus (the browser's
  // permission prompt may have been answered in another tab / window).
  useEffect(() => {
    const onFocus = (): void => setPermission(getPermission())
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  const update = useCallback(
    (patch: Partial<NotificationSettingsState>): void => {
      setSettings((prev) => {
        const next = { ...prev, ...patch }
        writeNotificationSettings(next)
        // Keep the sound utility's flag in sync so the change takes effect
        // immediately (the util reads localStorage on each play).
        if (patch.soundEnabled !== undefined) {
          setSoundEnabled(patch.soundEnabled)
        }
        return next
      })
    },
    [],
  )

  const handleRequestPermission = useCallback(async (): Promise<void> => {
    if (typeof Notification === 'undefined') return
    if (Notification.permission !== 'default') return
    try {
      const result = await Notification.requestPermission()
      setPermission(result as PermissionState)
    } catch {
      // Some browsers throw if called outside a user gesture — the click
      // handler guarantees one, but be defensive.
      setTestHint(t('权限请求失败 — 请在浏览器站点设置中手动允许通知'))
    }
  }, [t])

  const handleTest = useCallback((): void => {
    // Fire a desktop notification (if enabled + granted) so the user can
    // see what completion notifications look like.
    if (
      settings.desktopEnabled &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted'
    ) {
      try {
        const n = new Notification(t('🔔 Dagents 测试通知'), {
          body: t('如果你看到这条消息，说明桌面通知已正确配置。'),
          icon: '/favicon.ico',
          tag: 'dagents-test',
        })
        n.onclick = (): void => {
          window.focus()
          n.close()
        }
      } catch {
        // ignore — fall through to sound
      }
    }
    // Desktop requested but NOT granted — say so; a silent "nothing happened"
    // is indistinguishable from a broken config.
    if (
      settings.desktopEnabled &&
      (typeof Notification === 'undefined' || Notification.permission !== 'granted')
    ) {
      setTestHint(t('桌面通知未授权 — 本次仅播放声音'))
    } else {
      setTestHint(null)
    }
    // Play a chime so the user can also verify the sound.
    if (settings.soundEnabled) {
      // Use the success chime for a positive test signal.
      playSuccessSound()
      // Follow with a soft beep 200ms later for a recognisable two-stage cue.
      setTimeout(() => playSoftBeep(), 200)
    }
  }, [settings.desktopEnabled, settings.soundEnabled, t])

  const handleOutboundTest = useCallback(async (): Promise<void> => {
    setOutboundBusy(true)
    setOutboundHint(null)
    try {
      await sendRunEventsTest()
      setOutboundHint(t('测试事件已送达'))
    } catch (err) {
      setOutboundHint(
        err instanceof ApiError && err.status === 409
          ? t('尚未配置站外通知地址')
          : t('测试事件投递失败——查看网关日志'),
      )
    } finally {
      setOutboundBusy(false)
    }
  }, [t])

  const handleOutboundSave = useCallback(async (): Promise<void> => {
    const url = outboundUrl.trim()
    const secret = outboundSecret.trim()
    if (!url && !secret) return
    setOutboundBusy(true)
    setOutboundHint(null)
    try {
      // 只发用户动过的字段：没输地址 = 保留现有地址（网关侧省略即保持），没输
      // 密钥同理——输入框从不回填密钥，靠「省略」而不是回传占位来保持不变。
      await saveRunEventsConfig(url ? { url, ...(secret ? { secret } : {}) } : { secret })
      setOutbound(await fetchRunEventsConfig())
      setOutboundUrl('')
      setOutboundSecret('')
      setOutboundHint(t('站外通知已保存'))
    } catch (err) {
      setOutboundHint(apiReason(err, t('保存失败')))
    } finally {
      setOutboundBusy(false)
    }
  }, [outboundSecret, outboundUrl, t])

  const handleOutboundClear = useCallback(async (): Promise<void> => {
    setOutboundBusy(true)
    setOutboundHint(null)
    try {
      // 清的是设置页保存的那份；之后若网关环境变量里有配置会重新生效
      await saveRunEventsConfig({ url: '' })
      setOutbound(await fetchRunEventsConfig())
      setOutboundHint(t('已清除保存的配置'))
    } catch (err) {
      setOutboundHint(apiReason(err, t('保存失败')))
    } finally {
      setOutboundBusy(false)
    }
  }, [t])

  const permissionVariant =
    permission === 'granted'
      ? 'granted'
      : permission === 'denied'
        ? 'denied'
        : 'default'

  return (
    <div className="notif-settings-card">
      <div className="notif-settings-head">
        <div className="notif-settings-title">{t('桌面通知与提示音')}</div>
        <div className="notif-settings-desc">
          {t('当长时间运行的 Agent 任务完成或失败时，即使你切换了浏览器标签页也会收到通知。')}
        </div>
      </div>

      <div className="notif-settings-permission">
        <span className="notif-settings-permission-label">{t('通知权限状态')}</span>
        <span
          className={`notif-perm-badge notif-perm-${permissionVariant}`}
          role="status"
        >
          {t(PERMISSION_LABEL[permission])}
        </span>
        {permission === 'default' ? (
          <button
            type="button"
            className="btn btn-primary btn-sm notif-perm-request"
            onClick={() => void handleRequestPermission()}
          >
            {t('请求通知权限')}
          </button>
        ) : null}
        {permission === 'denied' ? (
          <span className="notif-perm-hint">
            {t('浏览器已拒绝。请在站点设置中重新允许通知。')}
          </span>
        ) : null}
        {permission === 'unsupported' ? (
          <span className="notif-perm-hint">{t('当前浏览器不支持桌面通知。')}</span>
        ) : null}
      </div>

      <div className="notif-settings-toggles">
        <NotifToggle
          title={t('桌面通知')}
          desc={t('任务完成或失败时弹出系统级桌面通知')}
          checked={settings.desktopEnabled}
          onChange={(v) => update({ desktopEnabled: v })}
        />
        <NotifToggle
          title={t('通知声音')}
          desc={t('任务完成或失败时播放一声轻柔提示音（音量已限制在较低水平）')}
          checked={settings.soundEnabled}
          onChange={(v) => update({ soundEnabled: v })}
        />
        <NotifToggle
          title={t('仅标签页失焦时通知')}
          desc={t('开启后仅在你切走当前标签页时通知；关闭则停留在页面内时也通知')}
          checked={settings.onlyWhenHidden}
          onChange={(v) => update({ onlyWhenHidden: v })}
        />
      </div>

      <div className="notif-settings-actions">
        <button
          type="button"
          className="btn btn-secondary btn-sm notif-test-btn"
          onClick={handleTest}
        >
          {t('测试通知')}
        </button>
        {testHint ? (
          <span className="notif-perm-hint notif-test-hint" role="status">{testHint}</span>
        ) : null}
      </div>

      {outbound ? (
        <div className="notif-outbound">
          <div className="notif-settings-head">
            <div className="notif-settings-title">{t('站外通知')}</div>
            <div className="notif-settings-desc">
              {t(
                '应用没开着的时候，把运行的完成、失败、等待输入，以及定时任务没起来，推送到一个 Webhook（Slack、飞书、企业微信机器人或 n8n 均可）。',
              )}
            </div>
          </div>
          <div className="notif-settings-permission">
            <span className="notif-settings-permission-label">{t('状态')}</span>
            {outbound.configured ? (
              <span className="notif-perm-badge notif-perm-granted" role="status" data-testid="run-events-status">
                {t('已配置：{host}', { host: outbound.urlHost ?? '' })}
                {outbound.signed ? ' · HMAC' : ''}
              </span>
            ) : (
              <span className="notif-perm-badge notif-perm-default" role="status" data-testid="run-events-status">
                {t('未配置')}
              </span>
            )}
            {outbound.source === 'env' ? (
            <span className="notif-perm-hint" data-testid="run-events-env-note">
              {t('当前用的是网关环境变量里的配置；在这里保存后以这里为准。')}
            </span>
          ) : null}
          {outbound.configured ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm notif-perm-request"
              disabled={outboundBusy}
              onClick={() => void handleOutboundTest()}
            >
              {t('发送测试事件')}
            </button>
          ) : null}
          </div>
          <form
            className="notif-outbound-form"
            data-testid="run-events-form"
            onSubmit={(e) => {
              e.preventDefault()
              void handleOutboundSave()
            }}
          >
            <label className="notif-outbound-field">
              <span>{t('Webhook 地址')}</span>
              <input
                type="text"
                className="input"
                inputMode="url"
                autoComplete="off"
                value={outboundUrl}
                disabled={outboundBusy}
                placeholder={
                  outbound.configured
                    ? t('已保存：{host}。输入新地址可替换', { host: outbound.urlHost ?? '' })
                    : 'https://hooks.slack.com/services/…'
                }
                onChange={(e) => setOutboundUrl(e.target.value)}
              />
            </label>
            <label className="notif-outbound-field">
              <span>{t('签名密钥（可选）')}</span>
              <input
                type="password"
                className="input"
                autoComplete="off"
                value={outboundSecret}
                disabled={outboundBusy}
                placeholder={outbound.signed ? t('已设置（不修改请留空）') : ''}
                onChange={(e) => setOutboundSecret(e.target.value)}
              />
            </label>
            <div className="notif-settings-actions notif-outbound-actions">
              {outbound.source === 'db' ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={outboundBusy}
                  onClick={() => void handleOutboundClear()}
                >
                  {t('清除')}
                </button>
              ) : null}
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={outboundBusy || (!outboundUrl.trim() && !outboundSecret.trim())}
              >
                {t('保存')}
              </button>
            </div>
          </form>
          <div className="notif-perm-hint">
            {t(
              '填一个接收 JSON 的机器人地址即可。地址与密钥加密保存在本机数据库，保存后立即生效，不用重启。',
            )}
          </div>
          {outboundHint ? (
            <span className="notif-perm-hint notif-test-hint" role="status">{outboundHint}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

interface NotifToggleProps {
  title: string
  desc: string
  checked: boolean
  onChange: (value: boolean) => void
}

function NotifToggle({
  title,
  desc,
  checked,
  onChange,
}: NotifToggleProps): React.ReactElement {
  const handleToggle = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>): void => {
      onChange(e.target.checked)
    },
    [onChange],
  )
  return (
    <div className="toggle-row notif-toggle-row">
      <div className="info">
        <div className="t">{title}</div>
        <div className="d">{desc}</div>
      </div>
      <label className="switch notif-switch">
        <input
          type="checkbox"
          checked={checked}
          onChange={handleToggle}
          aria-label={title}
        />
        <span className="track" />
      </label>
    </div>
  )
}
