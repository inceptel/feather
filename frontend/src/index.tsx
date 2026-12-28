import { render } from 'solid-js/web'
import './styles/app.css'
import './styles/chat.css'
import './styles/sidebar.css'
import './styles/media.css'
import './styles/lightbox.css'
import './styles/inbox.css'
import './styles/bug.css'
import './styles/fonts.css'
import './styles/shape.css'
import './styles/motion.css'
import { startFonts } from './lib/fonts'
import { installBugErrorCapture } from './lib/bugCapture'
import { beginWindow } from './lib/chatWindow'
import { isPhoneLayout, resolveBookmark } from './lib/navigation'

installBugErrorCapture()
startFonts()
const root = document.getElementById('root')!
async function start() {
  const phone = isPhoneLayout()
  if (phone && !location.hash && /\/inbox\/?$/.test(location.pathname)) history.replaceState(null, '', '#inbox')
  const entry = phone ? import('./mobile/MobileApp') : import('./App')
  const [leaving, { default: App }, enter] = await Promise.all([resolveBookmark(), entry, beginWindow(root)])
  if (leaving || (enter && !enter())) return
  root.replaceChildren()
  render(() => <App />, root)
  if (enter) requestAnimationFrame(() => {
    const input = document.querySelector<HTMLTextAreaElement>('.composer-input')
    input?.focus()
    if (input) input.setSelectionRange(input.value.length, input.value.length)
  })
  if (phone && 'serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' })
      .catch(error => console.warn('[Feather] offline page unavailable:', error))
  }
}

void start().catch(error => {
  console.error('[Feather] unable to start:', error)
  const panel = document.createElement('main')
  panel.className = 'card'
  panel.textContent = 'Feather couldn’t load. Check your connection and try again.'
  const button = document.createElement('button')
  button.className = 'btn'
  button.textContent = 'Reload Feather'
  button.onclick = () => window.location.reload()
  panel.appendChild(button)
  root.replaceChildren(panel)
})
