import { createSignal } from 'solid-js'
import { createChat } from '../api'
import { readDraft, writeDraft } from './drafts'
import { desktopUrl, sessionPattern } from './navigation'
import { createTypeAhead, isEditableFocused } from './typeAhead'

const key = (id: string) => 'feather.newChat.' + id

// Opening must happen synchronously in the click. Only the new window gets the
// request, so following a shared link can never create a chat.
function openWindow(agent: string, requestId: string) {
  let child: Window | null = null
  try {
    child = window.open('about:blank', '_blank', 'popup=yes,width=1120,height=820,resizable=yes,scrollbars=yes')
    if (!child || child.closed) return false
    child.opener = null
    child.sessionStorage.setItem(key(requestId), agent)
    child.location.replace(new URL(desktopUrl('new/' + requestId), location.href).href)
    return true
  } catch (error) {
    console.warn('[new chat] using this tab because a new window was unavailable', error)
    child?.close()
    return false
  }
}

export function createChatLauncher(openHere: (id: string) => void) {
  const [creating, setCreating] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const typeAhead = createTypeAhead()
  let retry: { agent: string; requestId: string } | undefined
  async function launch(agent = 'codex') {
    if (creating()) return
    const requestId = retry?.agent === agent ? retry.requestId : crypto.randomUUID()
    if (!retry && openWindow(agent, requestId)) return
    // Blocked popups still work in place. Keep early keystrokes on retry.
    if (retry?.agent !== agent) typeAhead.reset()
    setCreating(true)
    setFailed(false)
    try {
      const created = await createChat({agent, requestId})
      typeAhead.flushTo(created.id)
      retry = undefined
      openHere(created.id)
    } catch (error) {
      console.warn('[new chat] unable to open chat', error)
      retry = {agent, requestId}
      setFailed(true)
    } finally { setCreating(false) }
  }
  const capture = (e: KeyboardEvent) => typeAhead.capture(e, isEditableFocused())
  return { creating, failed, capture, launch }
}

export async function beginWindow(root: HTMLElement) {
  if (!location.hash.startsWith('#new/')) return
  const requestId = location.hash.slice(5)
  const agent = sessionPattern.test(requestId) && sessionStorage.getItem(key(requestId))
  if (!agent) {
    history.replaceState(null, '', '#')
    return
  }

  const panel = document.createElement('main')
  panel.className = 'chat-start card'
  const status = document.createElement('strong')
  status.setAttribute('role','status')
  const draft = document.createElement('textarea')
  draft.className = 'composer-textarea'
  draft.placeholder = 'Write your message…'
  draft.setAttribute('aria-label', 'New chat draft')
  const saved = key(requestId) + '.draft'
  draft.value = sessionStorage.getItem(saved) || ''
  draft.oninput = () => {
    try { sessionStorage.setItem(saved, draft.value) }
    catch (error) { console.warn('[new chat] temporary draft unavailable', error) }
  }
  const retry = document.createElement('button')
  retry.className = 'btn'
  retry.textContent = 'Try again'
  panel.append(status, draft, retry)
  root.replaceChildren(panel)
  draft.focus()

  // Retrying a failed connection or reloading uses the same server receipt.
  for (;;) {
    retry.hidden = true
    status.textContent = 'Starting ' + (agent === 'codex' ? 'Codex' : agent) + '…'
    try {
      const {id} = await createChat({agent, requestId})
      if (!sessionPattern.test(id)) throw new Error('Invalid chat ID')
      return () => {
        if (draft.value && !writeDraft(id, readDraft(id) + draft.value)) {
          status.textContent = 'Copy your draft before opening the chat. Browser storage is full.'
          const link = document.createElement('a')
          link.href = '#' + id
          link.textContent = 'Open chat'
          link.onclick = e => { e.preventDefault(); history.replaceState(null, '', link.href); location.reload() }
          panel.append(link)
          return false
        }
        history.replaceState(null, '', '#' + id)
        sessionStorage.removeItem(key(requestId))
        sessionStorage.removeItem(saved)
        return true
      }
    } catch (error) {
      console.warn('[new chat] unable to start chat', error)
      status.textContent = 'Couldn’t open this chat. Your draft is still here.'
      retry.hidden = false
      await new Promise<void>(resolve => { retry.onclick = () => resolve() })
    }
  }
}
