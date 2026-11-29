'use client'

/**
 * AppNavSidebar — Workflow-First IA 的主导航（PRD F2，docs/prd-workflow-first.md）。
 *
 * 侧栏 = 三段：主导航（NAV_ITEMS 单源：工作流 / 智能体 / 工厂 / 技能 / 终端 /
 * 守护进程）+ 全局命令面板入口（⌘K）+ 设置页脚。
 *   模板不占导航位（入口在工作流工具栏「从模板创建」）；运行历史同理
 *   （2026-08-30 用户裁决：/runs 页已删，历史在 flow 卡片展开区 ——
 *   FlowRunsPanel）；项目目录的增删改在 /settings「项目目录」tab（会话树
 *   2026-11 随 Chat 会话面整体退役）。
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
import '@/styles/chat-nav-sidebar.css'
import '@/styles/app-nav.css'

export function AppNavSidebar({
  collapsed,
  onToggle,
}: {
  collapsed: boolean
  onToggle: () => void
}): React.ReactElement {
  const pathname = usePathname() ?? '/'
  const { t } = useI18n()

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
        {NAV_ITEMS.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className={`app-nav-item${isActive(pathname, item) ? ' active' : ''}`}
            aria-current={isActive(pathname, item) ? 'page' : undefined}
            title={collapsed ? t(item.label) : undefined}
          >
            <Icon name={item.icon} className="nav-icon" style={{ width: 16, height: 16 }} />
            {!collapsed ? (
              <span className="app-nav-item-label">{t(item.label)}</span>
            ) : null}
          </Link>
        ))}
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
