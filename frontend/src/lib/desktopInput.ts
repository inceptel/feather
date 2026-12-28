import { interruptChat } from '../api'
import { isEditableFocused } from './typeAhead'
import type { createChatLauncher } from './chatWindow'
import type { createChatSession } from './useChatSession'
import type { ComposerApi } from '../components/Composer'
import type { RouteView } from '../components/Sidebar'

export function bindDesktopInput(opts: {
  composer: () => ComposerApi | null
  blocked: () => boolean
  sidebarOpen: () => boolean
  setSidebarOpen: (flag: boolean) => void
  toggleSidebar: () => void
  currentChatId: () => string | null
  currentTab: () => string
  route: () => RouteView
  launcher: ReturnType<typeof createChatLauncher>
  chat: ReturnType<typeof createChatSession>
}) {
  const { composer, sidebarOpen, setSidebarOpen, toggleSidebar, currentChatId, currentTab, route, launcher, chat } = opts
  const onGlobalKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || (e.target instanceof Element && e.target.closest('.live-card, .clock-landing, .live-open'))) return
    // A focused button needs Space even when it has moved out of the composer.
    if (e.key === ' ' && e.target instanceof Element && e.target.closest('button')) return
    if (opts.blocked() || (e.target instanceof Element && e.target.closest('.codex-questions, .question-jump'))) return
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
      if (route().kind !== 'shell' && !(route().kind === 'chat' && currentTab() === 'terminal')) {
        e.preventDefault()
        toggleSidebar()
        return
      }
    }
    if (e.key === 'Escape') {
      if (composer()?.isExpanded()) { composer()?.collapse(); return }
      const cid = currentChatId()
      if (cid && chat.working()) {
        e.preventDefault()
        chat.clearWorking()
        void interruptChat(cid).catch(err => console.warn('[interrupt]', err))
      }
      return
    }
    // A new chat is starting: keep the keys and give them to its draft.
    if (launcher.creating()) { if (launcher.capture(e)) e.preventDefault(); return }
    if (route().kind !== 'chat' || currentTab() !== 'chat') return
    if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1 || isEditableFocused()) return
    e.preventDefault()
    composer()?.typeChar(e.key)
  }

  let touchStart: { x: number; y: number } | null = null
  const onTouchStart = (e: TouchEvent) => {
    if (opts.blocked() || (e.target instanceof Element && e.target.closest('.live-card'))) { touchStart = null; return }
    touchStart = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null
  }
  const onTouchEnd = (e: TouchEvent) => {
    if (!touchStart || !e.changedTouches.length) return
    const dx = e.changedTouches[0].clientX - touchStart.x
    const dy = Math.abs(e.changedTouches[0].clientY - touchStart.y)
    if (dy < 50) {
      if (!sidebarOpen() && touchStart.x < 30 && dx > 60) setSidebarOpen(true)
      else if (sidebarOpen() && dx < -60) setSidebarOpen(false)
    }
    touchStart = null
  }

  window.addEventListener('keydown', onGlobalKey)
  window.addEventListener('touchstart', onTouchStart, { passive: true })
  window.addEventListener('touchend', onTouchEnd, { passive: true })
  return () => {
    window.removeEventListener('keydown', onGlobalKey)
    window.removeEventListener('touchstart', onTouchStart)
    window.removeEventListener('touchend', onTouchEnd)
  }
}
