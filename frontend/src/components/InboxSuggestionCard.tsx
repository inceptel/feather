import { Show } from 'solid-js'
import type { InboxCard } from '../api'

export function InboxSuggestionCard(props: {
  card: InboxCard
  busy: boolean
  onApply?: (card: InboxCard) => Promise<void>
  onDismiss?: (card: InboxCard) => Promise<void>
  onSendDraft: (draft: string) => Promise<void>
  onEditDraft: (draft: string) => void
}) {
  return (
    <Show when={!props.card.archived && props.card.suggestion ? props.card.suggestion : null} keyed>{(sug) => (
      <div class={`imsg-copilot-card act-${sug.action}`} data-testid="thread-suggestion-card">
        <div class="imsg-copilot-head">
          <strong>✨ Suggested: {sug.label}</strong>
          <Show when={props.onDismiss}>
            <button
              type="button"
              class="imsg-hotmic-x"
              title="Dismiss suggestion"
              aria-label="Dismiss suggestion"
              onClick={() => void props.onDismiss?.(props.card)}
            >×</button>
          </Show>
        </div>
        <Show when={sug.reason}>
          <div class="imsg-copilot-why">{sug.reason}</div>
        </Show>
        <Show when={sug.action === 'reply' && sug.draft}>
          <div class="imsg-copilot-draft">“{sug.draft}”</div>
        </Show>
        <div class="imsg-copilot-acts">
          <Show
            when={sug.action === 'reply' && sug.draft}
            fallback={
              <button
                type="button"
                class="imsg-copilot-go"
                disabled={props.busy}
                onClick={() => void props.onApply?.(props.card)}
              >
                {sug.action === 'archive' ? '✓ Archive' : sug.action === 'snooze' ? `⏰ Snooze (${sug.snoozePreset || 'weekend'})` : sug.action === 'list' ? `☰ Save to ${(sug.listBucket || 'read').toUpperCase()}` : '⚡ Send “huh”'}
              </button>
            }
          >
            <button
              type="button"
              class="imsg-copilot-go"
              disabled={props.busy}
              onClick={() => void props.onSendDraft(sug.draft!)}
            >Send draft ↑</button>
            <button
              type="button"
              class="imsg-chip-btn"
              onClick={() => props.onEditDraft(sug.draft || '')}
            >Edit in box</button>
          </Show>
        </div>
      </div>
    )}</Show>
  )
}
