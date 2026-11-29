import { For, Show, createEffect, createSignal } from 'solid-js'
import { fetchUsage } from '../api'

function fmtTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}k`
  return String(Math.round(n || 0))
}

function fmtUsd(n: number): string {
  if (!Number.isFinite(n)) return '—'
  return n >= 100 ? `$${n.toFixed(0)}` : `$${n.toFixed(2)}`
}

function QuotaBar(props: { name: string; utilization: number }) {
  const pct = () => Math.max(0, Math.min(100, Math.round((props.utilization > 1.5 ? props.utilization : props.utilization * 100))))
  const color = () => pct() >= 90 ? 'var(--danger)' : pct() >= 70 ? 'var(--warn)' : 'var(--accent)'
  return (
    <div style={{ display: 'grid', 'grid-template-columns': '90px 1fr 44px', gap: '8px', 'align-items': 'center', 'font-size': '12.5px' }}>
      <span style={{ color: 'var(--text-secondary)' }}>{props.name.replace(/_/g, ' ')}</span>
      <div style={{ height: '8px', background: 'var(--bg-base)', 'border-radius': '4px', overflow: 'hidden' }}>
        <div style={{ width: `${pct()}%`, height: '100%', background: color() }} />
      </div>
      <span style={{ 'text-align': 'right', 'font-variant-numeric': 'tabular-nums' }}>{pct()}%</span>
    </div>
  )
}

export function CostsView(props: { onOpenChat: (id: string) => void }) {
  const [data, setData] = createSignal<any>(null)
  const [winKey, setWinKey] = createSignal<'5h' | '24h' | '7d'>('24h')
  const [loading, setLoading] = createSignal(false)

  async function load(refresh = false) {
    setLoading(true)
    try { setData(await fetchUsage(refresh)) }
    finally { setLoading(false) }
  }

  createEffect(() => { void load() })
  const win = () => data()?.windows?.find((w: any) => w.key === winKey())

  return (
    <div class="scroll-body">
      <div class="page-wrap">
        <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'flex-wrap': 'wrap' }}>
          <h2 style={{ margin: '0', flex: '1' }}>Costs & Quotas</h2>
          <For each={['5h', '24h', '7d'] as const}>{(k) => (
            <button class={`pill ${winKey() === k ? 'active' : ''}`} onClick={() => setWinKey(k)}>{k}</button>
          )}</For>
          <button class="btn" disabled={loading()} onClick={() => load(true)}>{loading() ? 'Refreshing…' : 'Refresh'}</button>
        </div>

        <Show when={data()}>{(d) => (
          <>
            <div class="grid-auto">
              <div class="card">
                <strong>Anthropic</strong>
                <For each={d().providers?.anthropic?.windows || []} fallback={<span style={{ color: 'var(--text-muted)', 'font-size': '12px' }}>{d().providers?.anthropic?.error || 'No quota data'}</span>}>
                  {(w: any) => <QuotaBar name={w.name} utilization={w.utilization} />}
                </For>
              </div>
              <div class="card">
                <strong>OpenAI Codex</strong>
                <For each={d().providers?.codex?.windows || []} fallback={<span style={{ color: 'var(--text-muted)', 'font-size': '12px' }}>No quota data yet</span>}>
                  {(w: any) => <QuotaBar name={w.name} utilization={w.utilization} />}
                </For>
              </div>
              <div class="card">
                <strong>OpenRouter</strong>
                <Show when={d().providers?.openrouter?.totalCredits != null} fallback={<span style={{ color: 'var(--text-muted)', 'font-size': '12px' }}>{d().providers?.openrouter?.error || 'Unavailable'}</span>}>
                  <div style={{ 'font-size': '18px', 'font-weight': '700' }}>{fmtUsd(d().providers.openrouter.remaining)} <span style={{ 'font-size': '12px', color: 'var(--text-muted)', 'font-weight': '400' }}>left of {fmtUsd(d().providers.openrouter.totalCredits)}</span></div>
                </Show>
              </div>
            </div>

            <Show when={win()}>{(w) => (
              <>
                <div class="grid-auto">
                  <div class="card"><span style={{ color: 'var(--text-muted)', 'font-size': '11px' }}>REQUESTS</span><strong style={{ 'font-size': '22px' }}>{w().totals.requests}</strong></div>
                  <div class="card"><span style={{ color: 'var(--text-muted)', 'font-size': '11px' }}>INPUT + CACHE WRITE</span><strong style={{ 'font-size': '22px' }}>{fmtTokens(w().totals.input + w().totals.cacheWrite)}</strong></div>
                  <div class="card"><span style={{ color: 'var(--text-muted)', 'font-size': '11px' }}>CACHE READS</span><strong style={{ 'font-size': '22px' }}>{fmtTokens(w().totals.cacheRead)}</strong></div>
                  <div class="card"><span style={{ color: 'var(--text-muted)', 'font-size': '11px' }}>EST. LIST VALUE</span><strong style={{ 'font-size': '22px' }}>{fmtUsd(w().totals.cost)}</strong></div>
                </div>

                <div class="card">
                  <strong>By Model</strong>
                  <For each={w().byModel} fallback={<span style={{ color: 'var(--text-muted)' }}>No usage in this window.</span>}>{(r: any) => (
                    <div style={{ display: 'flex', gap: '8px', 'align-items': 'center', 'font-size': '13px', 'border-top': '1px solid var(--border-subtle)', 'padding-top': '6px' }}>
                      <span class={`badge badge-${r.harness}`}>{r.harness}</span>
                      <span style={{ flex: '1', overflow: 'hidden', 'text-overflow': 'ellipsis' }}>{r.model}</span>
                      <span>{r.requests} req</span>
                      <span style={{ color: 'var(--text-muted)' }}>{fmtTokens(r.input + r.cacheRead + r.output)}</span>
                      <strong>{fmtUsd(r.cost)}</strong>
                    </div>
                  )}</For>
                </div>

                <div class="card">
                  <strong>Top Sessions (all harnesses clickable)</strong>
                  <For each={w().bySession} fallback={<span style={{ color: 'var(--text-muted)' }}>No sessions in this window.</span>}>{(r: any) => (
                    <button class="chat-row" style={{ padding: '8px' }} onClick={() => r.sessionId && props.onOpenChat(r.sessionId)}>
                      <div class="chat-row-top">
                        <span class={`badge badge-${r.harness}`}>{r.harness}</span>
                        <span class="chat-row-title">{r.title}</span>
                        <span style={{ 'font-size': '12px', color: 'var(--text-muted)' }}>{fmtTokens(r.input + r.cacheRead + r.output)}</span>
                        <strong style={{ 'font-size': '12px' }}>{fmtUsd(r.cost)}</strong>
                      </div>
                    </button>
                  )}</For>
                </div>
              </>
            )}</Show>
          </>
        )}</Show>
      </div>
    </div>
  )
}
