import { Match, Show, Switch } from 'solid-js'
import type { NetworkPhase } from '../lib/networkStatus'

export function ConnectionBar(props: {
  phase: NetworkPhase
  daylight?: boolean
  onRetry: () => void
}) {
  return (
    <Show when={props.phase !== 'online'}>
      <div
        class={`conn-bar conn-${props.phase} ${props.daylight ? 'conn-daylight' : ''}`}
        role="status"
        aria-live={props.phase === 'offline' ? 'assertive' : 'polite'}
        data-testid="connection-bar"
        data-state={props.phase}
      >
        <div class="conn-bar-main">
          <Switch>
            <Match when={props.phase === 'offline'}>
              <svg class="conn-icon" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M1.5 1.5l13 13" />
                <path d="M11.5 5.4A7.6 7.6 0 0 1 14.5 7" />
                <path d="M1.5 7a7.6 7.6 0 0 1 3.7-2.2" />
                <path d="M4.2 9.6a4.5 4.5 0 0 1 3.1-1.3" />
                <path d="M10.4 9.1c.5.2 1 .5 1.4.9" />
                <circle cx="8" cy="12.6" r="1" fill="currentColor" stroke="none" />
              </svg>
              <span class="conn-label">No internet connection</span>
              <span class="conn-sub">Waiting for network</span>
            </Match>

            <Match when={props.phase === 'reconnecting'}>
              <span class="conn-spinner" aria-hidden="true" />
              <span class="conn-label">Reconnecting…</span>
              <span class="conn-sub">Syncing with Feather</span>
            </Match>

            <Match when={props.phase === 'recovered'}>
              <svg class="conn-icon" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 8.5l3.2 3.2L13 4.8" />
              </svg>
              <span class="conn-label">Back online</span>
            </Match>
          </Switch>
        </div>

        <Show when={props.phase === 'offline' || props.phase === 'reconnecting'}>
          <button
            type="button"
            class="conn-retry-btn"
            data-testid="connection-retry-btn"
            onClick={props.onRetry}
          >
            Retry
          </button>
        </Show>
      </div>
    </Show>
  )
}
