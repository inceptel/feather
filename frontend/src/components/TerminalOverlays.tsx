import { Show } from 'solid-js'

export function TerminalOverlays(props: {
  toast: string
  selectText: string | null
  selectedText: string
  copied: string
  onSelectBodyRef: (el: HTMLPreElement) => void
  onCopySelected: () => void
  onCopyAll: () => void
  onCloseSelect: () => void
  pasteOpen: boolean
  pasteDraft: string
  pasteHint: string
  onPasteInputRef: (el: HTMLTextAreaElement) => void
  onPasteDraftChange: (value: string) => void
  onSubmitPaste: () => void
  onClosePaste: () => void
}) {
  return (
    <>
      <Show when={props.toast}>
        <div class="terminal-toast" role="status" aria-live="polite">{props.toast}</div>
      </Show>
      <Show when={props.selectText !== null}>
        <div class="terminal-select" role="dialog" aria-label="Select and copy terminal text">
          <div class="terminal-select-bar">
            <span class="terminal-select-hint">
              {props.copied || (props.selectedText ? `${props.selectedText.length} chars selected` : 'Hold text to select it. Done shows the live screen.')}
            </span>
            <button
              type="button"
              class={`btn ${props.selectedText ? 'btn-primary' : ''}`}
              disabled={!props.selectedText}
              onPointerDown={e => e.preventDefault()}
              onMouseDown={e => e.preventDefault()}
              onClick={props.onCopySelected}
            >Copy</button>
            <button type="button" class="btn" onClick={props.onCopyAll}>Copy all</button>
            <button type="button" class="btn" onClick={props.onCloseSelect}>Done</button>
          </div>
          <pre class="terminal-select-text" ref={props.onSelectBodyRef}>{props.selectText}</pre>
        </div>
      </Show>
      <Show when={props.pasteOpen}>
        <div class="terminal-paste" role="dialog" aria-label="Paste text into terminal">
          <div class="terminal-select-bar">
            <span class="terminal-select-hint">{props.pasteHint || 'Tap and hold below to paste'}</span>
            <button
              type="button"
              class="btn btn-primary"
              disabled={!props.pasteDraft}
              onClick={props.onSubmitPaste}
            >Send</button>
            <button type="button" class="btn" onClick={props.onClosePaste}>Cancel</button>
          </div>
          <textarea
            class="terminal-paste-input"
            ref={props.onPasteInputRef}
            value={props.pasteDraft}
            placeholder="Tap and hold here to paste, or type text to send…"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck={false}
            onInput={e => props.onPasteDraftChange(e.currentTarget.value)}
            onKeyDown={e => {
              e.stopPropagation()
              if (e.key === 'Escape') { e.preventDefault(); props.onClosePaste() }
              else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); props.onSubmitPaste() }
            }}
          />
        </div>
      </Show>
    </>
  )
}
