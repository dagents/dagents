'use client'

/**
 * FlowsEmptyHero — Workflow-First 首页空态（PRD F1；PX-F03 重设计）。
 *
 * 新用户第一屏的转化入口。旧版「对称三卡 + 彩底图标」是典型 AI 落地页
 * 姿势（feature-grid 黑名单款），改为纵向入口清单：每行 20px 图标槽 +
 * 标题 + 描述 + 右缘箭头，整组限宽 560px 居中；主入口（AI 组队）用
 * accent-soft 微底，其余素卡；入场 stagger 38ms × 4。
 *
 * 四入口：AI 组队（/factory 点将 → 协作方案）/ 从模板开始（模板库·团队
 * 分类）/ 一句话生成 / 空白画布。下方内置模板横滑卡按分类轮转取样，每张卡
 * 直达该模板。
 */
import { useEffect, useRef, useState } from 'react'
import { Icon } from '@/components/icon'
import { type FlowTemplateSummary, fetchFlowTemplates } from '@/lib/flow-templates'
import { useI18n } from '@/i18n'
import { localizeTemplate } from '@/lib/builtin-template-i18n'
import '@/styles/flows-empty-hero.css'

/** 横滑卡张数上限（560px 容器约露 3 张半，其余横滑）。 */
const HERO_TEMPLATE_LIMIT = 8

/**
 * 横滑卡取样：只取内置模板，按分类轮转（每个分类先出一张，再出第二张…）——
 * 让「团队 / 开发 / 调研…」各门类都在首屏露脸，而不是被列表靠前的分类占满。
 */
function pickHeroTemplates(templates: FlowTemplateSummary[]): FlowTemplateSummary[] {
  const byCategory = new Map<string, FlowTemplateSummary[]>()
  for (const tpl of templates) {
    if (tpl.source !== 'builtin') continue
    const group = byCategory.get(tpl.category) ?? []
    group.push(tpl)
    byCategory.set(tpl.category, group)
  }
  const out: FlowTemplateSummary[] = []
  for (let rank = 0; out.length < HERO_TEMPLATE_LIMIT; rank++) {
    const layer = [...byCategory.values()].flatMap((group) => group[rank] ?? [])
    if (layer.length === 0) break
    out.push(...layer.slice(0, HERO_TEMPLATE_LIMIT - out.length))
  }
  return out
}

export interface FlowsEmptyHeroProps {
  /** 「AI 组队」→ /factory。 */
  onFactory: () => void
  /** 「从模板开始」→ 打开模板库。 */
  onTemplate: () => void
  /** 模板横滑卡 → 直达该模板（画廊带 initialTemplateId 打开）。 */
  onTemplateCard: (templateId: string) => void
  onGenerate: () => void
  onCreate: () => void
}

export function FlowsEmptyHero({
  onFactory,
  onTemplate,
  onTemplateCard,
  onGenerate,
  onCreate,
}: FlowsEmptyHeroProps): React.ReactElement {
  const { t, locale } = useI18n()
  const [templates, setTemplates] = useState<FlowTemplateSummary[]>([])
  // 横滑条右侧还有没有卡：有就亮出右缘渐隐（滚动条在 macOS 上平时是藏起来的，
  // 第三张卡被容器边缘切断，看着像布局坏了——2026-12-28 挑刺客户评审第 1 轮）
  const stripRef = useRef<HTMLDivElement>(null)
  const [hasMore, setHasMore] = useState(false)
  useEffect(() => {
    const el = stripRef.current
    if (!el) return
    const update = (): void => {
      setHasMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      el.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [templates.length])

  // 内置模板横滑卡（失败静默 —— 四入口仍可用，卡片是增强）。
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await fetchFlowTemplates()
        // 内置模板按界面语言换文案（2026-12-28）
        if (!cancelled)
          setTemplates(pickHeroTemplates(list).map((tpl) => localizeTemplate(tpl, locale)))
      } catch {
        // 静默降级
      }
    })()
    return () => {
      cancelled = true
    }
    // locale：切换语言时重新套译文
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale])

  const entries = [
    {
      key: 'factory',
      icon: 'lab',
      title: t('AI 组队'),
      desc: t('圈选智能体，AI 生成协作方案'),
      onClick: onFactory,
      primary: true,
    },
    {
      key: 'template',
      icon: 'dashboard',
      title: t('从模板开始'),
      desc: t('内置多 Agent 模板，一键启用'),
      onClick: onTemplate,
      primary: false,
    },
    {
      key: 'generate',
      icon: 'zap',
      title: t('一句话生成'),
      desc: t('描述目标，自动编排画布'),
      onClick: onGenerate,
      primary: false,
    },
    {
      key: 'create',
      icon: 'plus',
      title: t('空白画布'),
      desc: t('从零搭建节点与连线'),
      onClick: onCreate,
      primary: false,
    },
  ] as const

  return (
    <div className="flows-hero">
      <div className="flows-hero-head">
        <h1 className="flows-hero-title">{t('把你的 Agent 团队编成一条流程')}</h1>
        <p className="flows-hero-sub">{t('本地 CLI 执行 · 多 Agent 并行 · 运行可旁观')}</p>
      </div>

      {/* 纵向入口清单（PX-F03）：行卡 --radius-md、组限宽 560px 居中、
          stagger 38ms × 4（.enter-rise 消费 --enter-i）。布局清单不挂
          role="list"：条目是 button，挂 listitem 会覆盖按钮语义（读屏与
          e2e 都找不到按钮 —— PX-F03 引入的 a11y 回归，2026-09-06 修复）。 */}
      <div className="flows-hero-entries">
        {entries.map((e, i) => (
          <button
            key={e.key}
            type="button"
            className={`flows-hero-entry enter-rise${e.primary ? ' primary' : ''}`}
            style={{ '--enter-i': i } as React.CSSProperties}
            onClick={e.onClick}
          >
            <span className="flows-hero-entry-icon" aria-hidden="true">
              <Icon name={e.icon} style={{ width: 18, height: 18 }} />
            </span>
            <span className="flows-hero-entry-text">
              <span className="flows-hero-entry-title">{e.title}</span>
              <span className="flows-hero-entry-desc">{e.desc}</span>
            </span>
            <span className="flows-hero-entry-arrow" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M5 12h14" />
                <path d="m12 5 7 7-7 7" />
              </svg>
            </span>
          </button>
        ))}
      </div>

      {templates.length > 0 ? (
        <div className="flows-hero-templates">
          <div className="flows-hero-templates-label">{t('内置模板')}</div>
          <div className={`flows-hero-strip-wrap${hasMore ? ' has-more' : ''}`}>
          <div className="flows-hero-templates-strip" ref={stripRef}>
            {/* 每张卡直达该模板（此前全部落到同一个入口，点了哪张都一样）。 */}
            {templates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="flows-hero-tpl-card"
                onClick={() => onTemplateCard(tpl.id)}
                title={tpl.description || tpl.name}
              >
                <span className="flows-hero-tpl-name">{tpl.name}</span>
                {tpl.description ? (
                  <span className="flows-hero-tpl-desc">{tpl.description.slice(0, 40)}</span>
                ) : null}
              </button>
            ))}
          </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
