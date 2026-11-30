export const DEFAULT_PAGE_TITLE = 'Feather v3'

// Browser tab / home-screen title: the open chat's title, so several Feather tabs can be told apart.
export function pageTitle(chatTitle?: string | null): string {
  const title = (chatTitle || '').replace(/\s+/g, ' ').trim()
  return title || DEFAULT_PAGE_TITLE
}
