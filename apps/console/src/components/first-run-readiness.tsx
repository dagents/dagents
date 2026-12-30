'use client'

/**
 * FirstRunReadiness — 首次运行环境自检横幅（2026-09-18 PM 优化）。
 *
 * 新用户第一大死路：「零配置基线」的前提是本机装了 CLI 或配了 Provider ——
 * 两者皆无时，LLM/Agent 节点会在运行时才失败，用户在画布上得到的是一堵墙。
 * 本横幅在入口页提前把事实摆出来：检测 /api/cli-runtimes 与 /api/llm-providers，
 * 两者皆无 → 黄条警告 + 「去设置」直达；任一就绪 → 不渲染（沉默即健康）。「去设置」的落点按缺什么选 tab：
 * 本机缺 CLI → 「CLI 运行时」（行内有安装命令）；Docker / 已有 CLI 只缺 Provider →
 * 「LLM Provider 管理」（2026-12-31 产品经理走查第 3 轮 P3-5）。
 * 「不再提示」持久化 localStorage（版本化键，未来检测维度变化可重置）。
 *
 * 网关跑在 Docker 容器里时（/api/cli-runtimes 的 deployment = docker，2026-12-26）
 * 换一句话：容器里没有本机 CLI 是常态，缺的是一个 LLM Provider——照本机那套
 * 说法会让人以为要往电脑上装什么。
 */
import { useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import { useI18n } from '@/i18n'
import { fetchModelReadiness } from '@/lib/use-model-readiness'
import { SETTINGS_TAB_HREF } from '@/lib/run-error-explain'

const DISMISS_KEY = 'dagents.readiness.dismissed.v1'

export function FirstRunReadiness(): React.ReactElement | null {
  const { t } = useI18n()
  const [warn, setWarn] = useState(false)
  const [deployment, setDeployment] = useState<'native' | 'docker'>('native')
  const [hasProvider, setHasProvider] = useState(false)

  useEffect(() => {
    let cancelled = false
    try {
      if (window.localStorage.getItem(DISMISS_KEY) === '1') return
    } catch {
      /* 私隐模式等场景忽略 */
    }
    void (async () => {
      try {
        // 判定单源（2026-12-28）：与模板对话框的「能不能跑」同一份事实
        const readiness = await fetchModelReadiness()
        if (cancelled) return
        setDeployment(readiness.deployment)
        setHasProvider(readiness.hasProvider)
        setWarn(!readiness.hasCli && !readiness.hasProvider)
      } catch {
        // 检测失败不打扰 —— 宁可漏报不误报
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  if (!warn) return null

  const dismiss = (): void => {
    setWarn(false)
    try {
      window.localStorage.setItem(DISMISS_KEY, '1')
    } catch {
      /* 忽略 */
    }
  }

  return (
    <div className="readiness-banner" role="status">
      <Icon name="zap" />
      <span className="readiness-banner-text">
        {deployment === 'docker'
          ? t(
              'Dagents 正运行在 Docker 容器里：容器内没有 CLI 运行时，也没有配置 LLM Provider。在「设置」里添加一个 LLM Provider 就能开始；想用 CLI 模式请看 README 的 Docker 一节',
            )
          : t('未检测到任何 CLI 运行时，也未配置 LLM Provider —— LLM/Agent 节点将无法运行')}
      </span>
      {/* 落点按缺什么选 tab（2026-12-31 产品经理走查第 3 轮 P3-5）：此前落到缺省的
          Provider tab，想装 CLI 还要再找一下——那一页现在带安装命令与指南 */}
      <a
        className="readiness-banner-link"
        href={
          deployment === 'docker' || hasProvider
            ? SETTINGS_TAB_HREF.providers
            : SETTINGS_TAB_HREF.runtimes
        }
        data-testid="readiness-settings-link"
      >
        {t('去设置')}
      </a>
      <button type="button" className="readiness-banner-dismiss" onClick={dismiss}>
        {t('不再提示')}
      </button>
    </div>
  )
}
