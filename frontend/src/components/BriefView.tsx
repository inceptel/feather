import { Count, Icon } from './Icon'
import { ChatLink } from './ChatLink'
import { For, Show, createEffect, createSignal, onMount } from 'solid-js'
import {
  captureIntake, createChat, deleteBriefItem, discussBriefItem, fetchBrief,
  fetchIntakeConfig, fetchPrefs, fetchScratchpad, rotateIntakeToken, savePrefs,
  saveScratchpad, updateBriefItem, type BriefCounts, type BriefItem,
} from '../api'

type Tab = 'read' | 'buy' | 'watch' | 'write' | 'prefs' | 'shortcut'

export function BriefView(props: {
  refreshTick: number
  onOpenChat: (id: string) => void
  confirm: (title: string, message?: string) => Promise<boolean>
}) {
  const [tab, setTab] = createSignal<Tab>('read')
  const [showArchived, setShowArchived] = createSignal(false)
  const [items, setItems] = createSignal<BriefItem[]>([])
  const [loaded, setLoaded] = createSignal(false)
  const [counts, setCounts] = createSignal<BriefCounts>({ read: 0, buy: 0, watch: 0, archived: 0, totalOpen: 0 })
  const [captureInput, setCaptureInput] = createSignal('')
  const [captureBucket, setCaptureBucket] = createSignal<'auto' | 'read' | 'buy' | 'watch'>('auto')
  const [capturing, setCapturing] = createSignal(false)
  const [statusMsg, setStatusMsg] = createSignal('')

  const [scratch, setScratch] = createSignal('')
  const [scratchDirty, setScratchDirty] = createSignal(false)
  const [prefs, setPrefs] = createSignal('')
  const [prefsDirty, setPrefsDirty] = createSignal(false)
  const [intakeCfg, setIntakeCfg] = createSignal<{ token: string; publicUrl: string; localUrl: string } | null>(null)
  const [copied, setCopied] = createSignal('')

  async function loadItems() {
    const t = tab()
    const bucket = (t === 'read' || t === 'buy' || t === 'watch') ? t : 'all'
    const res = await fetchBrief(bucket, showArchived() ? 'archived' : 'open')
    setItems(res.items)
    setCounts(res.counts)
    setLoaded(true)
  }

  async function loadTabData(nextTab: Tab) {
    if (nextTab === 'read' || nextTab === 'buy' || nextTab === 'watch') {
      await loadItems()
    } else if (nextTab === 'write') {
      const r = await fetchScratchpad()
      setScratch(r.content)
      setScratchDirty(false)
    } else if (nextTab === 'prefs') {
      const r = await fetchPrefs()
      setPrefs(r.content)
      setPrefsDirty(false)
    } else if (nextTab === 'shortcut') {
      setIntakeCfg(await fetchIntakeConfig())
    }
  }

  onMount(() => { void loadTabData(tab()) })
  createEffect(() => { void props.refreshTick; if (tab() === 'read' || tab() === 'buy' || tab() === 'watch') void loadItems() })

  function selectTab(next: Tab) {
    setTab(next)
    setStatusMsg('')
    void loadTabData(next)
  }

  async function handleCapture(e?: Event) {
    e?.preventDefault()
    const raw = captureInput().trim()
    if (!raw || capturing()) return
    setCapturing(true)
    setStatusMsg('Routing & distilling…')
    try {
      const res = await captureIntake({
        text: raw,
        bucket: captureBucket() === 'auto' ? undefined : captureBucket(),
      })
      setCaptureInput('')
      setStatusMsg(`Saved to ${res.item.bucket.toUpperCase()}: ${res.item.title}`)
      if (tab() === 'read' || tab() === 'buy' || tab() === 'watch') {
        setTab(res.item.bucket)
        setShowArchived(false)
      }
      await loadItems()
      if (res.chatId) props.onOpenChat(res.chatId)
    } catch (err: any) {
      setStatusMsg(err?.message || 'Capture failed')
    } finally {
      setCapturing(false)
    }
  }

  async function handleToggleArchive(item: BriefItem) {
    await updateBriefItem(item.id, { status: item.status === 'archived' ? 'open' : 'archived' })
    await loadItems()
  }

  async function handleDelete(item: BriefItem) {
    if (!(await props.confirm('Delete saved item?', item.title))) return
    await deleteBriefItem(item.id)
    await loadItems()
  }

  async function handleDiscuss(item: BriefItem) {
    setStatusMsg('Opening chat…')
    try {
      const res = await discussBriefItem(item.id)
      props.onOpenChat(res.session.id)
    } catch (err: any) {
      setStatusMsg(err?.message || 'Could not start chat')
    }
  }

  async function handleSaveScratch() {
    await saveScratchpad(scratch())
    setScratchDirty(false)
    setStatusMsg('Scratchpad saved to ~/wiki/SCRATCHPAD.md')
  }

  async function handleSendScratchToChat() {
    const content = scratch().trim()
    if (!content) return
    if (scratchDirty()) await saveScratchpad(scratch())
    const session = await createChat({ title: content.split('\n')[0].replace(/^#+\s*/, '').slice(0, 64) || 'Draft note', prompt: content })
    props.onOpenChat(session.id)
  }

  async function handleSavePrefs() {
    await savePrefs(prefs())
    setPrefsDirty(false)
    setStatusMsg('Saved ~/wiki/PREFS.md — active for all new chats & intake captures')
  }

  async function copyText(label: string, val: string) {
    try { await navigator.clipboard.writeText(val); setCopied(label); setTimeout(() => setCopied(''), 1800) }
    catch { setStatusMsg('Copy failed — select manually') }
  }

  const wordCount = () => scratch().trim() ? scratch().trim().split(/\s+/).length : 0

  return (
    <div class="scroll-body">
      <div class="page-wrap">
        <form class="card" onSubmit={e => void handleCapture(e)}>
          <div style={{ display: 'flex', gap: '8px', 'flex-wrap': 'wrap', 'align-items': 'center' }}>
            <input
              class="search-input"
              style={{ flex: '1', 'min-width': '200px', 'min-height': '44px' }}
              placeholder="Paste any URL, X link, product, show, or quick thought…"
              value={captureInput()}
              onInput={e => setCaptureInput(e.currentTarget.value)}
            />
            <select
              aria-label="Capture bucket"
              class="search-input"
              style={{ width: '110px', 'min-height': '44px' }}
              value={captureBucket()}
              onChange={e => setCaptureBucket(e.currentTarget.value as any)}
            >
              <option value="auto">Auto</option>
              <option value="read">Read</option>
              <option value="buy">Buy</option>
              <option value="watch">Watch</option>
            </select>
            <button type="submit" class="btn btn-primary" disabled={capturing() || !captureInput().trim()}>
              {capturing() ? 'Routing…' : 'Capture'}
            </button>
          </div>
          <Show when={statusMsg()}>
            <div style={{ 'font-size': '12.5px', color: 'var(--accent)' }}>{statusMsg()}</div>
          </Show>
        </form>

        <div style={{ display: 'flex', gap: '6px', 'flex-wrap': 'wrap', 'align-items': 'center' }}>
          <button class={`pill ${tab() === 'read' ? 'active' : ''}`} onClick={() => selectTab('read')}>Read <Show when={loaded()}><Count n={counts().read}/></Show></button>
          <button class={`pill ${tab() === 'buy' ? 'active' : ''}`} onClick={() => selectTab('buy')}>Buy <Show when={loaded()}><Count n={counts().buy}/></Show></button>
          <button class={`pill ${tab() === 'watch' ? 'active' : ''}`} onClick={() => selectTab('watch')}>Watch <Show when={loaded()}><Count n={counts().watch}/></Show></button>
          <button class={`pill ${tab() === 'write' ? 'active' : ''}`} onClick={() => selectTab('write')}>Write</button>
          <button class={`pill ${tab() === 'prefs' ? 'active' : ''}`} onClick={() => selectTab('prefs')}>Prefs</button>
          <button class={`pill ${tab() === 'shortcut' ? 'active' : ''}`} onClick={() => selectTab('shortcut')}>iOS Shortcut</button>
          <Show when={tab() === 'read' || tab() === 'buy' || tab() === 'watch'}>
            <button class="btn btn-ghost" style={{ 'margin-left': 'auto' }} onClick={() => { setShowArchived(v => !v); void loadItems() }}>
              {showArchived() ? 'Show open' : <>Archived <Show when={loaded()}><Count n={counts().archived}/></Show></>}
            </button>
          </Show>
        </div>

        <Show when={tab() === 'read' || tab() === 'buy' || tab() === 'watch'}>
          <For each={items()} fallback={
            <div class="card muted" style={{ padding: '24px', 'text-align': 'center' }}>
              {loaded()
                ? `No ${showArchived() ? 'archived' : 'open'} items in ${tab()} yet. Paste any link above or share from iOS.`
                : 'Loading…'}
            </div>
          }>{(item) => (
            <article class="card">
              <div style={{ display: 'flex', 'align-items': 'flex-start', gap: '8px', 'justify-content': 'space-between', 'flex-wrap': 'wrap' }}>
                <div style={{ flex: '1', 'min-width': '0' }}>
                  <div style={{ 'font-weight': '650', 'font-size': '15px', 'line-height': '1.35' }}>{item.title}</div>
                  <div class="muted" style={{ 'font-size': '12px', 'margin-top': '2px' }}>
                    {item.source} · {new Date(item.updatedAt).toLocaleDateString()}
                  </div>
                </div>
                <Show when={item.price}>
                  <span class="badge badge-claude" style={{ 'font-size': '12px', padding: '4px 9px' }}>{item.price}</span>
                </Show>
              </div>
              <Show when={item.summary}>
                <div style={{ color: 'var(--text-secondary)', 'font-size': '13.5px', 'line-height': '1.5' }}>{item.summary}</div>
              </Show>
              <Show when={item.takeaways?.length > 0}>
                <ul style={{ margin: '0', 'padding-left': '18px', color: 'var(--text-secondary)', 'font-size': '13px', 'line-height': '1.5' }}>
                  <For each={item.takeaways}>{(t) => <li>{t}</li>}</For>
                </ul>
              </Show>
              <Show when={item.note}>
                <div class="muted" style={{ 'font-size': '12.5px' }}>Note: {item.note}</div>
              </Show>
              <div style={{ display: 'flex', gap: '8px', 'flex-wrap': 'wrap', 'margin-top': '4px' }}>
                <Show when={item.url}>
                  <a class="btn" href={item.url} target="_blank" rel="noopener">Open<Icon name="open" size={15}/></a>
                </Show>
                <Show when={item.chatId} fallback={
                  <button class="btn" onClick={() => void handleDiscuss(item)}>Discuss in chat</button>
                }>
                  <ChatLink class="btn" chatId={item.chatId} open={props.onOpenChat}>Open chat</ChatLink>
                </Show>
                <button class="btn" onClick={() => void handleToggleArchive(item)}>
                  {item.status === 'archived' ? 'Restore' : 'Archive'}
                </button>
                <button class="btn btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => void handleDelete(item)}>Delete</button>
              </div>
            </article>
          )}</For>
        </Show>

        <Show when={tab() === 'write'}>
          <div class="card">
            <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'flex-wrap': 'wrap' }}>
              <strong style={{ flex: '1' }}>Scratchpad <span class="muted" style={{ 'font-weight': '400', 'font-size': '12px' }}>({wordCount()} words · ~/wiki/SCRATCHPAD.md)</span></strong>
              <button class="btn" onClick={() => void handleSendScratchToChat()} disabled={!scratch().trim()}>Send to chat</button>
              <button class="btn btn-primary" onClick={() => void handleSaveScratch()} disabled={!scratchDirty()}>
                {scratchDirty() ? 'Save' : 'Saved'}
              </button>
            </div>
            <textarea
              class="composer-input"
              style={{ 'min-height': '56vh', 'max-height': 'none', 'font-size': '15.5px', 'line-height': '1.65', padding: '14px' }}
              placeholder="Write freely — notes, essays, drafts. Syncs to ~/wiki/SCRATCHPAD.md across devices."
              value={scratch()}
              onInput={e => { setScratch(e.currentTarget.value); setScratchDirty(true) }}
            />
          </div>
        </Show>

        <Show when={tab() === 'prefs'}>
          <div class="card">
            <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'flex-wrap': 'wrap' }}>
              <div style={{ flex: '1' }}>
                <strong>Personal Preferences</strong>
                <div class="muted" style={{ 'font-size': '12px' }}>Human-edited in ~/wiki/PREFS.md — injected into every new chat, mail digest, and link router.</div>
              </div>
              <button class="btn btn-primary" onClick={() => void handleSavePrefs()} disabled={!prefsDirty()}>
                {prefsDirty() ? 'Save PREFS.md' : 'Saved'}
              </button>
            </div>
            <textarea
              class="composer-input"
              style={{ 'min-height': '52vh', 'max-height': 'none', 'font-family': 'var(--mono)', 'font-size': '13px', 'line-height': '1.55', padding: '14px' }}
              value={prefs()}
              onInput={e => { setPrefs(e.currentTarget.value); setPrefsDirty(true) }}
            />
          </div>
        </Show>

        <Show when={tab() === 'shortcut' ? intakeCfg() : null} keyed>{(cfg) => (
          <div class="card">
            <strong>iOS Share Sheet to Feather Auto-Router</strong>
            <div class="muted" style={{ 'font-size': '13px', 'line-height': '1.5' }}>
              Create a 3-step Apple Shortcut (enable “Show in Share Sheet” for URLs &amp; Text) to flick any link from X, Safari, Amazon, or YouTube straight into Feather with zero prompting:
            </div>
            <ol style={{ margin: '0', 'padding-left': '20px', color: 'var(--text-secondary)', 'font-size': '13px', 'line-height': '1.6' }}>
              <li>Action: <strong>Get Contents of URL</strong>, Method <code>POST</code></li>
              <li>URL: <code>{cfg.publicUrl || cfg.localUrl}</code></li>
              <li>Header: <code>Authorization</code> = <code>Bearer &lt;token&gt;</code> · JSON body: <code>{`{"text": Shortcut Input}`}</code></li>
            </ol>
            <div style={{ display: 'flex', gap: '8px', 'flex-wrap': 'wrap' }}>
              <button class="btn" onClick={() => void copyText('url', cfg.publicUrl || cfg.localUrl)}>
                {copied() === 'url' ? <><Icon name="check" size={15}/>Copied URL</> : 'Copy Endpoint URL'}
              </button>
              <button class="btn" onClick={() => void copyText('token', `Bearer ${cfg.token}`)}>
                {copied() === 'token' ? <><Icon name="check" size={15}/>Copied Header</> : 'Copy Bearer Header'}
              </button>
              <button class="btn btn-ghost" style={{ color: 'var(--warn)' }} onClick={async () => {
                if (!(await props.confirm('Rotate intake token?', 'Existing shortcuts will need the new token.'))) return
                const next = await rotateIntakeToken()
                setIntakeCfg({ ...cfg, token: next.token })
                setStatusMsg('Intake token rotated')
              }}>Rotate token</button>
            </div>
          </div>
        )}</Show>
      </div>
    </div>
  )
}
