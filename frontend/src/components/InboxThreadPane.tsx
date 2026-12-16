import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js'
import {
  fetchMessages, replyInbox, transcribeAudio, uploadFile,
  type ChatMessage, type InboxAttachment, type InboxCard,
} from '../api'
import {
  ageLabel, cardAvatarTone, cardBadgeLabel, cardInitials, hasArchiveAck,
  tightBubbleText, type SnoozePreset,
} from '../lib/inboxTriage'
import { renderMarkdown } from '../lib/markdown'
import { createVoiceRecorder } from '../lib/useVoiceRecorder'
import { InboxAttachmentCard } from './InboxRichCard'

function extractMessageText(msg: ChatMessage): string {
  return (msg.content || [])
    .filter(b => b.type === 'text' && b.text)
    .map(b => b.text!.trim())
    .filter(Boolean)
    .join('\n')
}

export function InboxThreadPane(props: {
  card: InboxCard
  onBack: () => void
  onOpenChat: (sessionId: string) => void
  onFullscreen: (card: InboxCard, att?: InboxAttachment | null) => void
  onClear: (card: InboxCard) => Promise<void>
  onSnooze: (card: InboxCard, preset: SnoozePreset) => Promise<void>
  onReload: () => Promise<void>
  onFocusRef?: (fn: () => void) => void
}) {
  const [snoozeOpen, setSnoozeOpen] = createSignal(false)
  const [draft, setDraft] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [voiceStatus, setVoiceStatus] = createSignal('')
  const [threadMsgs, setThreadMsgs] = createSignal<ChatMessage[]>([])
  const [threadLoading, setThreadLoading] = createSignal(false)

  let chatScrollRef: HTMLDivElement | undefined
  let replyInputRef: HTMLInputElement | undefined
  let fileInputRef: HTMLInputElement | undefined
  let msgAbort: AbortController | null = null

  props.onFocusRef?.(() => replyInputRef?.focus())

  createEffect(() => {
    const c = props.card
    msgAbort?.abort()
    setSnoozeOpen(false)
    setVoiceStatus('')
    if (!c.sessionId) { setThreadMsgs([]); setThreadLoading(false); return }
    const ac = new AbortController()
    msgAbort = ac
    setThreadLoading(true)
    void fetchMessages(c.sessionId, 16, 0, { signal: ac.signal })
      .then(res => {
        if (ac.signal.aborted) return
        const clean = (res.messages || []).filter(m => extractMessageText(m).length > 0).slice(-8)
        setThreadMsgs(clean)
        queueMicrotask(() => { if (chatScrollRef) chatScrollRef.scrollTop = chatScrollRef.scrollHeight })
      })
      .catch(err => { if (err?.name !== 'AbortError') setThreadMsgs([]) })
      .finally(() => { if (!ac.signal.aborted) setThreadLoading(false) })
  })

  async function sendReplyText(text: string) {
    const clean = text.trim()
    if (!clean || busy()) return
    const target = props.card
    setBusy(true)
    setVoiceStatus('')
    try {
      await replyInbox(target.id, clean, true)
      setDraft('')
      setThreadMsgs(prev => [...prev, { uuid: crypto.randomUUID(), role: 'user', content: [{ type: 'text', text: clean }] }])
      queueMicrotask(() => { if (chatScrollRef) chatScrollRef.scrollTop = chatScrollRef.scrollHeight })
      await props.onReload()
    } catch (err: any) {
      setVoiceStatus(err?.message || 'Send failed')
    } finally {
      setBusy(false)
    }
  }

  const voice = createVoiceRecorder({
    getSessionId: () => props.card.id,
    onError: (msg) => setVoiceStatus(msg),
    onCaptured: async (blob, _originId, autoSend) => {
      setVoiceStatus('Transcribing voice…')
      try {
        const transcript = await transcribeAudio(blob)
        if (!transcript) { setVoiceStatus('No speech heard'); return }
        const merged = [draft().trim(), transcript].filter(Boolean).join(' ')
        setVoiceStatus('')
        if (autoSend) await sendReplyText(merged)
        else { setDraft(merged); replyInputRef?.focus() }
      } catch (err: any) {
        setVoiceStatus(err?.message || 'Voice transcription failed')
      }
    },
  })

  onCleanup(() => { msgAbort?.abort(); voice.cleanup() })

  async function handleFilePick(files: FileList | null) {
    if (!files?.length) return
    const f = files[0]
    setVoiceStatus(`Uploading ${f.name}…`)
    try {
      const up = await uploadFile(f, f.name, crypto.randomUUID())
      const note = f.type.startsWith('image/') ? `[Attached image: ${up.path}]` : `[Attached file: ${up.path}]`
      setDraft(prev => [prev.trim(), note].filter(Boolean).join('\n'))
      setVoiceStatus('')
      replyInputRef?.focus()
    } catch (err: any) {
      setVoiceStatus(err?.message || 'Upload failed')
    }
  }

  function onReplySubmit(e: Event) {
    e.preventDefault()
    if (voice.recording()) { voice.stopAndSend(); return }
    void sendReplyText(draft())
  }

  return (
    <>
      <header class="imsg-mhead">
        <button type="button" class="imsg-back" aria-label="Back to list" onClick={props.onBack}>‹</button>
        <div class={`imsg-av ${cardAvatarTone(props.card)}`}>{cardInitials(props.card)}</div>
        <div class="imsg-mtitle">
          <strong>{props.card.chatTitle || props.card.headline}</strong>
          <span>
            <i class={`imsg-st ${props.card.kind === 'needs_you' ? 'needs' : 'unread'}`} aria-hidden="true" />
            {cardBadgeLabel(props.card)} · {props.card.kind === 'needs_you' ? 'Needs you' : 'Update'} · <time>{ageLabel(props.card.updatedAt)} ago</time>
          </span>
        </div>
        <Show when={props.card.sessionId}>
          <button type="button" class="imsg-btn imsg-desk-only" onClick={() => props.onOpenChat(props.card.sessionId!)}>Chat ↗</button>
        </Show>
        <Show when={props.card.rawText || (props.card.attachments?.length || 0) > 0}>
          <button type="button" class="imsg-btn imsg-desk-only" onClick={() => props.onFullscreen(props.card)}>⤢</button>
        </Show>
        <Show when={!props.card.archived}>
          <button type="button" class="imsg-btn" title="Snooze (s)" onClick={() => setSnoozeOpen(v => !v)}>⏰</button>
        </Show>
        <button type="button" class="imsg-btn" title={props.card.archived ? 'Restore' : 'Clear (e)'} onClick={() => void props.onClear(props.card)}>
          {props.card.archived ? '↩' : '✓'}
        </button>
      </header>

      <Show when={snoozeOpen()}>
        <div class="imsg-snooze-bar">
          <span>Snooze:</span>
          <button type="button" class="imsg-chip-btn" onClick={() => { setSnoozeOpen(false); void props.onSnooze(props.card, '4h') }}>In 4 hours</button>
          <button type="button" class="imsg-chip-btn" onClick={() => { setSnoozeOpen(false); void props.onSnooze(props.card, 'tomorrow') }}>Tomorrow 8am</button>
          <button type="button" class="imsg-chip-btn" onClick={() => { setSnoozeOpen(false); void props.onSnooze(props.card, 'week') }}>Next week</button>
        </div>
      </Show>

      <div class="imsg-chat" ref={chatScrollRef}>
        <div class="imsg-sep">{props.card.headline}</div>

        <div class="imsg-grp them imsg-enter">
          <div class={`imsg-bub ${hasArchiveAck(props.card) ? 'ack' : 'them'}`}>
            {tightBubbleText(props.card)}
          </div>

          <For each={props.card.attachments || []}>{(att) => (
            <InboxAttachmentCard
              attachment={att}
              onExpand={() => props.onFullscreen(props.card, att)}
            />
          )}</For>

          <Show when={props.card.question}>
            <div class="imsg-bub ask"><strong>Ask:</strong> {props.card.question}</div>
          </Show>

          <div class="imsg-chips">
            <Show when={props.card.rawText || (props.card.attachments?.length || 0) > 0}>
              <button type="button" class="imsg-chip-btn" onClick={() => props.onFullscreen(props.card)}>⤢ Fullscreen</button>
            </Show>
            <Show when={props.card.sessionId}>
              <button type="button" class="imsg-chip-btn" onClick={() => props.onOpenChat(props.card.sessionId!)}>Open chat ↗</button>
            </Show>
            <button type="button" class="imsg-chip-btn" onClick={() => void sendReplyText('huh')}>Send “huh”</button>
            <Show when={hasArchiveAck(props.card) && !props.card.archived}>
              <button type="button" class="imsg-chip-btn ack" onClick={() => void props.onClear(props.card)}>Archive thread ✓</button>
            </Show>
          </div>
        </div>

        <Show when={threadLoading()}>
          <div class="imsg-sep">Loading live conversation…</div>
        </Show>

        <For each={threadMsgs()}>{(msg) => {
          const txt = extractMessageText(msg)
          const isMe = msg.role === 'user'
          const clipped = txt.length > 520 ? `${txt.slice(0, 517).trimEnd()}…` : txt
          return (
            <div class={`imsg-grp ${isMe ? 'me' : 'them'}`}>
              <Show when={!isMe} fallback={<div class="imsg-bub me">{clipped}</div>}>
                <div
                  class="imsg-bub them imsg-bub-md"
                  innerHTML={renderMarkdown(clipped)}
                  onClick={() => { if (txt.length > 300) props.onFullscreen(props.card) }}
                />
              </Show>
            </div>
          )
        }}</For>
      </div>

      <div class="imsg-foot">
        <Show when={voice.recording()}>
          <div class="imsg-meter" aria-hidden="true">
            <div class="imsg-meter-fill" style={{ width: `${Math.max(8, Math.round(voice.audioLevel() * 100))}%` }} />
          </div>
        </Show>
        <Show when={voiceStatus()}>
          <div class="imsg-voice-status">{voiceStatus()}</div>
        </Show>
        <form class="imsg-bar" onSubmit={onReplySubmit}>
          <button type="button" class="imsg-bar-pill" title="Send quick huh check-in" onClick={() => void sendReplyText('huh')}>huh</button>
          <button
            type="button"
            class={`imsg-mic-btn ${voice.recording() ? 'recording' : ''}`}
            title={voice.recording() ? 'Stop recording' : 'Voice reply'}
            aria-label={voice.recording() ? 'Stop recording' : 'Record voice'}
            onClick={() => void voice.toggleMic()}
          >
            {voice.recording() ? `${voice.recSec()}s` : '🎙'}
          </button>
          <button type="button" class="imsg-bar-icon" title="Attach photo or file" aria-label="Attach photo or file" onClick={() => fileInputRef?.click()}>＋</button>
          <input ref={fileInputRef} type="file" style={{ display: 'none' }} onChange={e => { void handleFilePick(e.currentTarget.files); e.currentTarget.value = '' }} />
          <input
            ref={replyInputRef}
            data-reply-id={props.card.id}
            class="imsg-bar-input"
            placeholder={voice.recording() ? 'Recording… tap ↑ to transcribe & send' : 'iMessage reply…'}
            value={draft()}
            onInput={e => setDraft(e.currentTarget.value)}
          />
          <button type="submit" class="imsg-send" disabled={busy()} aria-label="Send">{busy() ? '…' : '↑'}</button>
        </form>
      </div>
    </>
  )
}
