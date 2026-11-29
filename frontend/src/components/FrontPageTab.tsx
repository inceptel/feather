import { For, Show, createEffect, createSignal } from 'solid-js'
import { addChatLink, fetchChatLinks, removeChatLink, reorderChatLinks, type ChatLink } from '../api'
import { fileKind, fileUrl, pageUrl } from '../lib/path'
import { renderMarkdown } from '../lib/markdown'

export function FrontPageTab(props: {
  sessionId: string
  refreshTick: number
  onOpenFile: (path: string) => void
  confirm: (title: string, msg?: string) => Promise<boolean>
}) {
  const [links, setLinks] = createSignal<ChatLink[]>([])
  const [mdText, setMdText] = createSignal('')
  const [strictHtml, setStrictHtml] = createSignal(false)
  const [adding, setAdding] = createSignal(false)
  const [newLabel, setNewLabel] = createSignal('')
  const [newTarget, setNewTarget] = createSignal('')
  const [newFront, setNewFront] = createSignal(false)
  const [error, setError] = createSignal('')

  const front = () => links().find(l => l.front)

  async function load() {
    try {
      const res = await fetchChatLinks(props.sessionId)
      setLinks(res.links)
      setError('')
      const f = res.links.find(l => l.front && l.kind === 'file' && !l.missing)
      if (f && ['md', 'text'].includes(fileKind(f.target))) {
        const txt = await fetch(fileUrl(f.target, f.mtimeMs), { cache: 'no-store' }).then(r => r.text())
        setMdText(txt)
      }
    } catch (e: any) { setError(e?.message || 'Could not load links') }
  }

  createEffect(() => {
    props.sessionId
    props.refreshTick
    void load()
  })

  async function submitLink() {
    if (!newTarget().trim()) return
    try {
      const res = await addChatLink(props.sessionId, { label: newLabel().trim() || undefined, target: newTarget().trim(), front: newFront() })
      setLinks(res.links)
      setNewLabel(''); setNewTarget(''); setNewFront(false); setAdding(false)
    } catch (e: any) { setError(e?.message || 'Add failed') }
  }

  async function move(idx: number, delta: number) {
    const order = links().map(l => l.target)
    const [item] = order.splice(idx, 1)
    order.splice(idx + delta, 0, item)
    const res = await reorderChatLinks(props.sessionId, order)
    setLinks(res.links)
  }

  async function remove(link: ChatLink) {
    if (!(await props.confirm(`Remove "${link.label}"?`, link.front ? 'This is currently the Front Page.' : undefined))) return
    const res = await removeChatLink(props.sessionId, link.target)
    setLinks(res.links)
  }

  return (
    <div class="scroll-body">
      <div class="page-wrap">
        <Show when={error()}><div class="card" style={{ color: 'var(--danger)' }}>{error()}</div></Show>

        <Show when={front()}>{(f) => {
          const kind = () => fileKind(f().target)
          return (
            <div class="card" data-testid="front-page">
              <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'flex-wrap': 'wrap' }}>
                <strong style={{ flex: '1' }}>{f().label} <Show when={f().auto}><span class="badge badge-claude">auto</span></Show></strong>
                <Show when={kind() === 'html'}>
                  <button class="btn" onClick={() => setStrictHtml(!strictHtml())}>{strictHtml() ? 'Strict' : 'Live HTML'}</button>
                  <a class="btn" href={pageUrl(f().target, f().mtimeMs)} target="_blank" rel="noopener">Full tab ↗</a>
                </Show>
                <button class="btn" onClick={() => props.onOpenFile(f().target)}>Open file</button>
              </div>
              <Show when={kind() === 'html'}>
                <iframe
                  class="front-frame"
                  title={f().label}
                  sandbox={strictHtml() ? '' : 'allow-scripts allow-same-origin allow-forms allow-popups'}
                  src={pageUrl(f().target, f().mtimeMs)}
                />
              </Show>
              <Show when={kind() === 'md'}>
                <div class="markdown" innerHTML={renderMarkdown(mdText())} />
              </Show>
              <Show when={kind() === 'image'}>
                <img src={fileUrl(f().target, f().mtimeMs)} style={{ 'max-width': '100%', 'border-radius': '8px' }} />
              </Show>
              <Show when={kind() === 'text'}>
                <pre class="tool-pre">{mdText()}</pre>
              </Show>
            </div>
          )
        }}</Show>

        <div class="card">
          <div style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between' }}>
            <strong>Links ({links().length})</strong>
            <button class="btn" onClick={() => setAdding(!adding())}>{adding() ? 'Cancel' : '+ Add link'}</button>
          </div>
          <Show when={adding()}>
            <div style={{ display: 'flex', 'flex-direction': 'column', gap: '8px' }}>
              <input class="search-input" placeholder="Label (optional)" value={newLabel()} onInput={e => setNewLabel(e.currentTarget.value)} />
              <input class="search-input" placeholder="/absolute/path or https://…" value={newTarget()} onInput={e => setNewTarget(e.currentTarget.value)} />
              <label style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'font-size': '13px' }}>
                <input type="checkbox" checked={newFront()} onChange={e => setNewFront(e.currentTarget.checked)} />
                Set as Front Page
              </label>
              <button class="btn btn-primary" onClick={submitLink}>Save link</button>
            </div>
          </Show>
          <For each={links()} fallback={<div style={{ color: 'var(--text-muted)', 'font-size': '13px' }}>No links yet. Drop a <code>FRONT.md</code> or <code>front.html</code> in this chat's folder to auto-create a Front Page.</div>}>{(link, i) => (
            <div style={{ display: 'flex', 'align-items': 'center', gap: '6px', 'border-top': '1px solid var(--border-subtle)', 'padding-top': '8px' }}>
              <button class="btn btn-ghost" style={{ flex: '1', 'justify-content': 'flex-start', 'text-align': 'left', overflow: 'hidden' }}
                onClick={() => link.kind === 'web' ? window.open(link.target, '_blank', 'noopener') : props.onOpenFile(link.target)}>
                <span style={{ overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>
                  {link.label} <Show when={link.front}><span class="badge badge-claude">front</span></Show>
                </span>
              </button>
              <button class="btn btn-icon" disabled={i() === 0} onClick={() => move(i(), -1)}>↑</button>
              <button class="btn btn-icon" disabled={i() === links().length - 1} onClick={() => move(i(), 1)}>↓</button>
              <button class="btn btn-danger btn-icon" onClick={() => remove(link)}>×</button>
            </div>
          )}</For>
        </div>
      </div>
    </div>
  )
}
