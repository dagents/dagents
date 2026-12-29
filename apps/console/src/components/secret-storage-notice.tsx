'use client'

/**
 * SecretStorageNotice —— 设置「密钥」页顶部的两条存储事实（挑刺客户第 4 轮）。
 *
 * ENCRYPTION_KEY 没配时，新保存的 API Key 只是 Base64 可逆编码（能从数据库和备份里
 * 还原）——README 的 Security 一节写了，但用户贴 key 的这个界面此前一字不提：会去读
 * README 的人不需要这层提醒，需要的人只看得到这里。鉴权未开启在本机模式是正常的，
 * 但要让用户知道这是「只在本机访问时够用」。状态读不到（旧网关 / 出错）就什么都不说。
 */
import { useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import { useI18n } from '@/i18n'
import { fetchSecurityStatus, type SecurityStatus } from '@/lib/security'
import './secret-storage-notice.css'

export function SecretStorageNotice(): React.ReactElement | null {
  const { t } = useI18n()
  const [status, setStatus] = useState<SecurityStatus | null>(null)
  useEffect(() => {
    let alive = true
    void fetchSecurityStatus()
      .then((s) => {
        if (alive) setStatus(s)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  if (!status) return null
  const warn = !status.encryptionConfigured
  const authOff = !status.authRequired
  if (!warn && !authOff) return null
  return (
    <div
      className="secret-notice"
      data-testid="secret-storage-notice"
      data-encryption={status.encryptionConfigured ? 'on' : 'off'}
      data-auth={status.authRequired ? 'on' : 'off'}
    >
      {warn ? (
        <div className="secret-notice-warn" role="status">
          <Icon name="alertTriangle" className="ic-14" />
          <span>
            {t(
              '网关没有配置 ENCRYPTION_KEY：现在保存的 API Key 以可逆编码存库（能从数据库和备份里还原），不是加密。配置后新建 / 更新的密钥才走 AES-256-GCM。',
            )}
          </span>
        </div>
      ) : null}
      {authOff ? (
        <div className="secret-notice-muted">
          {t(
            '网关鉴权未开启（本机模式的缺省）：只在本机访问时够用；要暴露给其他设备或公网，先给网关配 GATEWAY_API_KEY（至少 16 字符）。',
          )}
        </div>
      ) : null}
    </div>
  )
}
