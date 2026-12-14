/**
 * AppShell regression tests:
 *
 *   §1 ⌘K / Ctrl+K toggles the command palette — there is no navbar, so the
 *      keyboard listener is one of only two entry points; if it breaks the
 *      palette becomes keyboard-unreachable.
 *   §2 Escape-side close is the palette's own concern; here we only pin
 *      the second ⌘K press closing it (toggle semantics).
 *   §3 The sidebar collapse preference is restored from localStorage
 *      (storage key `od:chat-sidebar` is historical and intentionally not
 *      renamed with the component).
 *   §4 The sidebar's visible「搜索… ⌘K」button opens the palette through the
 *      `dagents:palette-open` window event (palette state lives in the shell,
 *      the button sits deep in the sidebar).
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { AppShell } from '@/components/app-shell'

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/components/app-nav-sidebar', () => ({
  AppNavSidebar: () => <div data-testid="app-sidebar" />,
}))
vi.mock('@/components/command-palette', () => ({
  CommandPalette: ({ open }: { open: boolean }) => (open ? <div data-testid="palette" /> : null),
}))
vi.mock('@/lib/use-run-event-notifications', () => ({
  useRunEventNotifications: () => {},
}))
vi.mock('@/components/keyboard-shortcuts', () => ({
  KeyboardShortcuts: () => null,
}))

describe('AppShell — palette stays reachable, collapse preference restored', () => {
  it('§1: ⌘K opens the command palette', () => {
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(screen.queryByTestId('palette')).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(screen.getByTestId('palette')).toBeInTheDocument()
  })

  it('§1b: Ctrl+K also opens the palette', () => {
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(screen.getByTestId('palette')).toBeInTheDocument()
  })

  it('§2: a second ⌘K closes the palette (toggle)', () => {
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(screen.queryByTestId('palette')).not.toBeInTheDocument()
  })

  it('§3: collapses the sidebar when localStorage says so', () => {
    localStorage.setItem('od:chat-sidebar', 'collapsed')
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    // The aside's class is the observable contract for AppNavSidebar.
    expect(document.querySelector('.chat-layout-sidebar')?.classList.contains('collapsed')).toBe(
      true,
    )
    localStorage.removeItem('od:chat-sidebar')
  })

  it('§4: the sidebar palette button opens the palette via dagents:palette-open', () => {
    render(
      <AppShell>
        <div />
      </AppShell>,
    )
    expect(screen.queryByTestId('palette')).not.toBeInTheDocument()
    fireEvent(window, new Event('dagents:palette-open'))
    expect(screen.getByTestId('palette')).toBeInTheDocument()
  })
})
