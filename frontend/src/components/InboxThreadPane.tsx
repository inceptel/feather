import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js'
import {
  fetchMessages, replyInbox, transcribeAudio, uploadFile,
  type ChatMessage, type InboxAttachment, type InboxCard,
} from '../api'
import {
  ageLabel, cardBadgeLabel, cardInitials, formatElapsedDuration, hasArchiveAck,
  tightBubbleText,
} from '../lib/inboxTriage'
import { apiUrl } from '../lib/path'
import { toolIntentTransition } from '../lib/toolIntentStatus'
import { resizeImage } from '../lib/attachments'
import { extractPastedImages, isImageFile } from '../lib/composerUtils'
import { renderMarkdown } from '../lib/markdown'
import { createVoiceRecorder } from '../lib/useVoiceRecorder'
import { AttachButton } from './AttachButton'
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
  onArchive: (card: InboxCard) => Promise<void>
  onRequestSnooze: (card: InboxCard) => void
  onRequestList: (card: InboxCard) => void
  onApplySuggestion?: (card: InboxCard) => Promise<void>
  onDismissSuggestion?: (card: InboxCard) => Promise<void>
  onReload: () => Promise<void>
  onFocusRef?: (fn: () => void) => void
}) {
  const [draft, setDraft] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [voiceStatus, setVoiceStatus] = createSignal('')
  const [threadMsgs, setThreadMsgs] = createSignal<ChatMessage[]>([])
  const [threadLoading, setThreadLoading] = createSignal(false)
  const [isWorking, setIsWorking] = createSignal(false)
  const [activityLabel, setActivityLabel] = createSignal('')
  const [workingSince, setWorkingSince] = createSignal<number | null>(null)
  const [nowTick, setNowTick] = createSignal(Date.now())

  let chatScrollRef: HTMLDivElement | undefined
  let replyInputRef: HTMLInputElement | undefined
  let msgAbort: AbortController | null = null
  let streamEs: EventSource | null = null
  let elapsedTimer: ReturnType<typeof setInterval> | null = null

  props.onFocusRef?.(() => replyInputRef?.focus())

  function closeLiveStream() {
    if (streamEs) { streamEs.close(); streamEs = null }
  }

  function startLiveStream(sessionId: string, cursor: number) {
    closeLiveStream()
    if (typeof EventSource === 'undefined') return
    const es = new EventSource(apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/stream?cursor=${cursor}`))
    streamEs = es
    es.addEventListener('message', (ev: MessageEvent) => {
      if (streamEs !== es) return
      let msg: ChatMessage
      try { msg = JSON.parse(ev.data) } catch { return }
      const next = toolIntentTransition({ status: activityLabel(), working: isWorking() }, msg)
      setIsWorking(next.working)
      if (next.status) setActivityLabel(next.status)
      if (next.working && !workingSince()) setWorkingSince(Date.now())
      const txt = extractMessageText(msg)
      if (txt) {
        setThreadMsgs(prev => [...prev, msg].slice(-10))
        queueMicrotask(() => { if (chatScrollRef) chatScrollRef.scrollTop = chatScrollRef.scrollHeight })
      }
      if (msg.turnEnd || !next.working) {
        setIsWorking(false)
        setActivityLabel('')
        setWorkingSince(null)
        void props.onReload()
      }
    })
  }

  createEffect(() => {
    if (!isWorking()) {
      if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null }
      return
    }
    setNowTick(Date.now())
    if (!elapsedTimer) elapsedTimer = setInterval(() => setNowTick(Date.now()), 1000)
  })

  createEffect(() => {
    const c = props.card
    msgAbort?.abort()
    closeLiveStream()
    setVoiceStatus('')
    setThreadMsgs([])
    setIsWorking(Boolean(c.liveActivity?.working))
    setActivityLabel(c.liveActivity?.status || '')
    setWorkingSince(c.liveActivity?.since || null)
    if (!c.sessionId) { setThreadMsgs([]); setThreadLoading(false); return }
    const ac = new AbortController()
    msgAbort = ac
    setThreadLoading(true)
    void fetchMessages(c.sessionId, 16, 0, { signal: ac.signal })
      .then(res => {
        if (ac.signal.aborted) return
        const clean = (res.messages || []).filter(m => extractMessageText(m).length > 0).slice(-8)
        setThreadMsgs(clean)
        setIsWorking(Boolean(res.working))
        setActivityLabel(res.activeToolIntent || (res.working ? 'Processing…' : ''))
        setWorkingSince(res.working ? (res.workingSince || c.liveActivity?.since || Date.now()) : null)
        startLiveStream(c.sessionId!, res.cursor || 0)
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
      setIsWorking(true)
      setWorkingSince(Date.now())
      setActivityLabel('Processing…')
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

  onCleanup(() => {
    msgAbort?.abort()
    closeLiveStream()
    if (elapsedTimer) clearInterval(elapsedTimer)
    voice.cleanup()
  })

  async function handleFilePick(files: FileList | File[] | null) {
    if (!files?.length) return
    const items = Array.from(files)
    const notes: string[] = []
    try {
      for (const raw of items) {
        const isImg = isImageFile(raw)
        const name = raw.name || (isImg ? `pasted-${Date.now().toString(36)}.png` : 'attachment')
        setVoiceStatus(`Uploading ${name}…`)
        const blob = isImg ? await resizeImage(raw) : raw
        const up = await uploadFile(blob, name, crypto.randomUUID())
        notes.push(isImg ? `[Attached image: ${up.path}]` : `[Attached file: ${up.path}] (${name})`)
      }
      if (notes.length) {
        setDraft(prev => [prev.trim(), ...notes].filter(Boolean).join('\n'))
      }
      setVoiceStatus('')
      replyInputRef?.focus()
    } catch (err: any) {
      setVoiceStatus(err?.message || 'Upload failed')
    }
  }

  function handlePaste(e: ClipboardEvent) {
    const pasted = extractPastedImages(e.clipboardData)
    if (pasted.length) {
      e.preventDefault()
      void handleFilePick(pasted)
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
        <div class="imsg-av">{cardInitials(props.card)}</div>
        <div class="imsg-mtitle">
          <strong>{props.card.chatTitle || props.card.headline}</strong>
          <span>
            {cardBadgeLabel(props.card)} · <time>{ageLabel(props.card.updatedAt)} ago</time>
          </span>
        </div>
        <Show when={props.card.sessionId}>
          <button type="button" class="imsg-btn imsg-desk-only" onClick={() => props.onOpenChat(props.card.sessionId!)}>Chat ↗</button>
        </Show>
        <Show when={props.card.rawText || (props.card.attachments?.length || 0) > 0}>
          <button type="button" class="imsg-btn imsg-desk-only" onClick={() => props.onFullscreen(props.card)}>⤢</button>
        </Show>
        <Show when={!props.card.archived}>
          <button type="button" class="imsg-btn imsg-desk-only" title="Move to List (l)" aria-label="Move to List" onClick={() => props.onRequestList(props.card)}>☰</button>
          <button type="button" class="imsg-btn" title="Snooze (s)" aria-label="Snooze" onClick={() => props.onRequestSnooze(props.card)}>⏰</button>
        </Show>
        <button
          type="button"
          class={`imsg-btn ${props.card.archived ? '' : 'arch'}`}
          title={props.card.archived ? 'Restore to Inbox' : 'Archive (e)'}
          onClick={() => void props.onArchive(props.card)}
        >
          {props.card.archived ? '↩ Restore' : '✓ Archive'}
        </button>
      </header>

      <div class="imsg-chat" ref={chatScrollRef}>
        <div class="imsg-sep">{props.card.headline}</div>

        <div class="imsg-grp them">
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
            <Show when={!props.card.archived}>
              <button type="button" class="imsg-chip-btn" onClick={() => props.onRequestList(props.card)}>☰ Lists</button>
            </Show>
            <button type="button" class="imsg-chip-btn" onClick={() => void sendReplyText('huh')}>Send “huh”</button>
            <Show when={hasArchiveAck(props.card) && !props.card.archived}>
              <button type="button" class="imsg-chip-btn ack" onClick={() => void props.onArchive(props.card)}>Archive thread ✓</button>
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

      <Show when={isWorking()}>
        <div class="imsg-activity-bar" role="status" data-testid="thread-activity-bar">
          <i class="imsg-work-dot" aria-hidden="true" />
          <strong>Working · {formatElapsedDuration(workingSince(), nowTick())}</strong>
          <span class="imsg-activity-txt">{activityLabel() || 'Processing…'}</span>
        </div>
      </Show>

      <Show when={!props.card.archived && props.card.suggestion}>{(sug) => (
        <div class={`imsg-copilot-card act-${sug().action}`} data-testid="thread-suggestion-card">
          <div class="imsg-copilot-head">
            <strong>✨ Suggested: {sug().label}</strong>
            <Show when={props.onDismissSuggestion}>
              <button
                type="button"
                class="imsg-hotmic-x"
                title="Dismiss suggestion"
                aria-label="Dismiss suggestion"
                onClick={() => void props.onDismissSuggestion?.(props.card)}
              >×</button>
            </Show>
          </div>
          <Show when={sug().reason}>
            <div class="imsg-copilot-why">{sug().reason}</div>
          </Show>
          <Show when={sug().action === 'reply' && sug().draft}>
            <div class="imsg-copilot-draft">“{sug().draft}”</div>
          </Show>
          <div class="imsg-copilot-acts">
            <Show
              when={sug().action === 'reply' && sug().draft}
              fallback={
                <button
                  type="button"
                  class="imsg-copilot-go"
                  disabled={busy()}
                  onClick={() => void props.onApplySuggestion?.(props.card)}
                >
                  {sug().action === 'archive' ? '✓ Archive' : sug().action === 'snooze' ? `⏰ Snooze (${sug().snoozePreset || 'weekend'})` : sug().action === 'list' ? `☰ Save to ${(sug().listBucket || 'read').toUpperCase()}` : '⚡ Send “huh”'}
                </button>
              }
            >
              <button
                type="button"
                class="imsg-copilot-go"
                disabled={busy()}
                onClick={() => void sendReplyText(sug().draft!)}
              >Send draft ↑</button>
              <button
                type="button"
                class="imsg-chip-btn"
                onClick={() => { setDraft(sug().draft || ''); replyInputRef?.focus() }}
              >Edit in box</button>
            </Show>
          </div>
        </div>
      )}</Show>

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
          <AttachButton
            buttonClass="imsg-bar-icon"
            label="＋"
            multiple
            light
            onFiles={list => { void handleFilePick(list) }}
            onText={t => { setDraft(prev => prev ? `${prev}${t}` : t); replyInputRef?.focus() }}
            onError={msg => setVoiceStatus(msg)}
          />
          <input
            ref={replyInputRef}
            data-reply-id={props.card.id}
            class="imsg-bar-input"
            placeholder={voice.recording() ? 'Recording… tap ↑ to transcribe & send' : 'iMessage reply…'}
            value={draft()}
            onInput={e => setDraft(e.currentTarget.value)}
            onPaste={handlePaste}
          />
          <button type="submit" class="imsg-send" disabled={busy()} aria-label="Send">{busy() ? '…' : '↑'}</button>
        </form>
      </div>
    </>
  )
}
