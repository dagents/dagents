'use client'

/**
 * DirectoryOpenButton —— 「打开目录」菜单按钮（2026-12-26，产品走查）。
 *
 * 此前界面上没有任何打开项目目录的入口：看完一次运行的产出想接着干，得自己去
 * 文件管理器里找那个目录。一个按钮展开菜单——各 IDE（「用 VS Code 打开」）+ 系统
 * 文件管理器（按网关所在机器的平台叫名字：访达 / 资源管理器 / 文件管理器）。
 *
 * 三条边界：
 *   - 没有可用的打开器就不渲染（Docker 里、或无桌面机器上没装任何 IDE）；
 *   - 目录只按 id 交给网关（lib/directories.ts 的 openDirectory），网页不传路径；
 *     失败的原因网关已经写成一句人话，toast 出来（「目录已不在磁盘上：…」）；
 *   - `reveal` 给了就是另一件事——「在文件管理器里显示目录里的这个文件」，
 *     只有文件管理器一个选项，所以不出菜单、点了直接开。
 *
 * 菜单 portal 到 body 再按按钮的位置定位：设置页的目录表在一个会裁切溢出内容的
 * 容器里，就地展开会被切掉一半。定位是节点挂上那一刻算出来的几何值，走回调 ref
 * 直接赋 DOM（`el.style.top/left`）而不是 JSX 内联样式——内联样式棘轮只降不升。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/toast'
import { useI18n } from '@/i18n'
import {
  fetchDirectoryOpeners,
  openDirectory,
  openerMenuItemLabel,
  type DirectoryOpener,
  type DirectoryOpeners,
} from '@/lib/directories'
import './directory-open-button.css'

export function DirectoryOpenButton({
  directoryId,
  reveal,
  variant = 'button',
  name,
}: {
  directoryId: string
  /** 在文件管理器里显示目录里的这个文件（相对路径）；不给 = 打开目录本身。 */
  reveal?: string
  /** button = 带文字的次要按钮；icon = 设置页表格行里的小图标钮。 */
  variant?: 'button' | 'icon'
  /** 无障碍名称里的目录名（表格里一行一个按钮，靠它区分）。 */
  name?: string
}): React.ReactElement | null {
  const { t } = useI18n()
  const toast = useToast()
  const [openers, setOpeners] = useState<DirectoryOpeners | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    fetchDirectoryOpeners().then(
      (o) => {
        if (!cancelled) setOpeners(o)
      },
      () => {
        /* 读不到打开器 = 不渲染这一项；主流程（看结果 / 管目录）不受影响 */
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

  // 菜单开着时：点外面 / Esc / 滚动 / 窗口变化都关掉（位置是打开那一刻算的）
  useEffect(() => {
    if (!open) return
    const close = (): void => setOpen(false)
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return
      close()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  // 菜单按按钮定位：默认在按钮下方右对齐，贴着屏幕底就翻到上方。走**回调 ref**
  // ——菜单节点挂上的那一刻拿到的就是节点本身，不依赖 effect 与 portal 子节点挂
  // ref 的先后。赋值必须带单位：不带 px 的值浏览器与 jsdom 都静默丢弃（真机上
  // 菜单因此落在视口外、点不到，而 jsdom 里一切都「正常」），单测钉住赋上了值。

  const attachMenu = useCallback((el: HTMLDivElement | null): void => {
    menuRef.current = el
    const btn = btnRef.current
    if (!el || !btn) return
    const r = btn.getBoundingClientRect()
    const left = Math.min(r.right - el.offsetWidth, window.innerWidth - el.offsetWidth - 8)
    const below = r.bottom + 4
    const flip = below + el.offsetHeight > window.innerHeight - 8
    el.style.left = `${Math.max(8, left)}px`
    el.style.top = `${flip ? Math.max(8, r.top - el.offsetHeight - 4) : below}px`
  }, [])

  const list = openers?.openers ?? []
  // 「显示这个文件」只对文件管理器有意义：不出菜单，点了直接开
  const direct = reveal ? list.find((o) => o.kind === 'files') : undefined
  if (reveal ? !direct : list.length === 0) return null

  const actionLabel = reveal
    ? t('显示这个文件')
    : name
      ? t('打开目录「{name}」', { name })
      : t('打开目录')

  const pick = async (opener: DirectoryOpener): Promise<void> => {
    setOpen(false)
    setBusy(true)
    try {
      await openDirectory(directoryId, {
        opener: opener.id,
        ...(reveal ? { reveal } : {}),
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err), 6000)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {variant === 'icon' ? (
        <button
          ref={btnRef}
          type="button"
          className="mini-btn dir-open-trigger"
          aria-label={actionLabel}
          title={actionLabel}
          aria-haspopup={direct ? undefined : 'menu'}
          aria-expanded={direct ? undefined : open}
          disabled={busy}
          onClick={direct ? () => void pick(direct) : () => setOpen((v) => !v)}
          data-testid="dir-open-trigger"
        >
          <Icon name="folder" className="ic-12" aria-hidden="true" />
        </button>
      ) : (
        <button
          ref={btnRef}
          type="button"
          className="btn btn-ghost btn-sm dir-open-trigger"
          aria-label={actionLabel}
          title={actionLabel}
          aria-haspopup={direct ? undefined : 'menu'}
          aria-expanded={direct ? undefined : open}
          disabled={busy}
          onClick={direct ? () => void pick(direct) : () => setOpen((v) => !v)}
          data-testid="dir-open-trigger"
        >
          <Icon name="folder" className="ic-12" aria-hidden="true" />
          {t('打开目录')}
          {direct ? null : <Icon name="chevronDown" className="ic-12" aria-hidden="true" />}
        </button>
      )}
      {open && !direct
        ? createPortal(
            <div
              ref={attachMenu}
              role="menu"
              aria-label={t('打开目录')}
              className="dir-open-menu"
              data-testid="dir-open-menu"
            >
              {list.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  role="menuitem"
                  className="dir-open-item"
                  disabled={busy}
                  onClick={() => void pick(o)}
                >
                  {openerMenuItemLabel(o, openers?.platform ?? '', t)}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}

export default DirectoryOpenButton
