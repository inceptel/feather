import { Show } from 'solid-js'
import type { MediaOutboxRecord } from '../lib/mediaOutbox'
import { isRetryableVoiceMemo } from '../lib/mediaRetry'
import { downloadBlob } from '../lib/composerUtils'

export function ComposerStatus(props: {
  status: string
  memo: MediaOutboxRecord | null
  retry: (memo: MediaOutboxRecord) => void
  dismiss: (memo: MediaOutboxRecord) => void
}) {
  return <Show when={props.status || props.memo}>
    <div class="composer-status-bar" role="status">
      <span style={{ flex: '1' }}>{props.status}</span>
      <Show when={props.memo}>{memo => <>
        <Show when={isRetryableVoiceMemo(memo())}>
          <button type="button" class="btn" onClick={() => props.retry(memo())}>Retry</button>
        </Show>
        <button type="button" class="btn" onClick={() => downloadBlob(memo().blob, memo().name)}>Download</button>
        <button type="button" class="btn btn-ghost" onClick={() => props.dismiss(memo())}>Dismiss</button>
      </>}</Show>
    </div>
  </Show>
}
