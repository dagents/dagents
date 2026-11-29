'use client'

/**
 * AppNavSidebar — Workflow-First IA 的主导航（PRD F2，docs/prd-workflow-first.md）。
 *
 * 侧栏 = 三段：主导航（NAV_ITEMS 单源：工作流 / 运行 / 智能体 / 工厂 / 技能）
 * + 全局命令面板入口（⌘K）+ 设置页脚。
 *   模板不占导航位（入口在工作流工具栏「从模板创建」）；单流程的运行历史
 *   同理（flow 卡片展开区 —— FlowRunsPanel）。全局运行页 `/runs` 于 2026-11
 *   随「后台工作流」回归主导航（2026-08-30 曾删除）：定时 / Webhook 起跑的
 *   运行没有人盯着画布，需要一个不依赖具体流程的集中视图；「运行」项带
 *   进行中角标（lib/use-run-activity 的页面级共享水位）。项目目录的增删改
 *   在 /settings「项目目录」tab（会话树 2026-11 随 Chat 会话面整体退役）。
 *
 * DOM 类名沿用 chat-nav-* 体系 —— 类名不随 Chat 退役做机械改名：品牌行 /
 * 折叠钮 / 页脚的骨架规则在 chat-nav-sidebar.css（由本组件 import），
 * 导航项与 ⌘K 胶囊在 app-nav.css；双主题 token 自动生效。
 */
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Icon } from '@/components/icon'
import { NAV_ITEMS, isActive } from '@/components/nav'
import { useI18n } from '@/i18n'
import { useRunActivity } from '@/lib/use-run-activity'
import '@/styles/chat-nav-sidebar.css'
import '@/styles/app-nav.css'

/** 主导航里带「进行中」角标的项（全局运行页）。 */
const ACTIVE_BADGE_HREF = '/runs'

export function AppNavSidebar({
  collapsed,
  onToggle,
}: {
  collapsed: boolean
  onToggle: () => void
}): React.ReactElement {
  const pathname = usePathname() ?? '/'
  const { t } = useI18n()
  // 全局 run 活动水位（页面级单例：侧栏常驻，与 /runs 页共用一份轮询/通配订阅）
  const activity = useRunActivity()
  const activeRuns = activity.loaded ? activity.stats.active : 0

  return (
    <div className="chat-nav-sidebar">
      {/* Brand row — 60px 行；折叠 rail 态下品牌标即展开开关。 */}
      <div className={`chat-nav-brand${collapsed ? ' collapsed' : ''}`}>
        {collapsed ? (
          <button
            type="button"
            className="chat-nav-brand-rail"
            onClick={onToggle}
            aria-label={t('展开侧栏')}
            title={t('展开侧栏')}
          >
            <span className="chat-nav-brand-mark">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ width: 16, height: 16 }}>
                <circle cx="6" cy="6" r="2.5" fill="currentColor" stroke="none" />
                <circle cx="18" cy="6" r="2.5" />
                <circle cx="12" cy="18" r="2.5" fill="currentColor" stroke="none" />
                <path d="M7.5 7.5 L10.5 16" />
                <path d="M16.5 7.5 L13.5 16" />
                <path d="M8.5 6 L15.5 6" />
              </svg>
            </span>
            <span className="chat-nav-brand-expand-icon" aria-hidden="true">
              <Icon name="panelLeft" style={{ width: 16, height: 16 }} />
            </span>
          </button>
        ) : (
          <>
            <Link href="/" style={{ display: 'flex', alignItems: 'center', textDecoration: 'none' }}>
              <span className="chat-nav-brand-mark">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ width: 16, height: 16 }}>
                  <circle cx="6" cy="6" r="2.5" fill="currentColor" stroke="none" />
                  <circle cx="18" cy="6" r="2.5" />
                  <circle cx="12" cy="18" r="2.5" fill="currentColor" stroke="none" />
                  <path d="M7.5 7.5 L10.5 16" />
                  <path d="M16.5 7.5 L13.5 16" />
                  <path d="M8.5 6 L15.5 6" />
                </svg>
              </span>
              <span className="chat-nav-brand-name">Dagents</span>
            </Link>
            <button
              type="button"
              className="chat-nav-collapse-btn"
              onClick={onToggle}
              aria-label={t('折叠侧栏')}
              title={t('折叠侧栏')}
            >
              <Icon name="panelLeft" style={{ width: 15, height: 15 }} />
            </button>
          </>
        )}
      </div>

      {/* 主导航 */}
      <nav className="app-nav-section" aria-label={t('主导航')}>
        {NAV_ITEMS.map((item) => {
          const active = isActive(pathname, item)
          // 进行中角标：仅运行项、且水位 > 0 时渲染（视觉装饰，计数经 title 暴露给 AT）
          const badge = item.href === ACTIVE_BADGE_HREF && activeRuns > 0 ? activeRuns : 0
          const badgeText = badge > 99 ? '99+' : String(badge)
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`app-nav-item${active ? ' active' : ''}`}
              aria-current={active ? 'page' : undefined}
              title={
                collapsed || badge > 0
                  ? `${t(item.label)}${badge > 0 ? ` · ${t('{n} 个进行中', { n: badge })}` : ''}`
                  : undefined
              }
            >
              <Icon name={item.icon} className="nav-icon" style={{ width: 16, height: 16 }} />
              {!collapsed ? (
                <>
                  <span className="app-nav-item-label">{t(item.label)}</span>
                  {badge > 0 ? (
                    <span
                      className="app-nav-badge tnum"
                      data-testid="nav-active-runs"
                      aria-hidden="true"
                    >
                      {badgeText}
                    </span>
                  ) : null}
                </>
              ) : badge > 0 ? (
                /* 折叠 rail：56px 列放不下计数，用角点提示 */
                <span className="app-nav-badge-dot" aria-hidden="true" />
              ) : null}
            </Link>
          )
        })}
      </nav>

      {/* 全局命令面板入口（⌘K）—— 可发现性：快捷键已全局生效，但用户
       * 看不见就等于不存在。紧随主导航，Linear 式搜索胶囊。 */}
      <button
        type="button"
        className="chat-nav-palette-btn"
        onClick={() => window.dispatchEvent(new CustomEvent('dagents:palette-open'))}
        aria-label={t('搜索或跳转')}
        title={`${t('搜索或跳转')} · ⌘K`}
      >
        <Icon name="search" style={{ width: 13, height: 13 }} />
        <span className="chat-nav-palette-label">{t('搜索…')}</span>
        <kbd className="chat-nav-palette-kbd">⌘K</kbd>
      </button>

      <div className="chat-nav-footer">
        <Link
          href="/settings"
          className="chat-nav-settings-btn"
          aria-label={t('设置')}
          title={t('设置')}
          aria-current={isActive(pathname, '/settings') ? 'page' : undefined}
        >
          <Icon name="settings" className="nav-icon" style={{ width: 15, height: 15 }} />
        </Link>
      </div>
    </div>
  )
}
