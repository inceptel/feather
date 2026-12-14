import { ChatLink } from './ChatLink'
import { For, Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import { fetchUsage, fetchCodexQuota, type CodexQuota } from '../api'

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

function fmtReset(iso?: string | null): string {
  if (!iso) return ''
  const ms = Date.parse(iso) - Date.now()
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const mins = Math.ceil(ms / 60_000)
  if (mins < 60) return `resets in ${mins}m`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  if (h < 24) return m ? `resets in ${h}h ${m}m` : `resets in ${h}h`
  return `resets in ${Math.floor(h / 24)}d ${h % 24}h`
}

function fmtAgo(iso?: string | null): string {
  if (!iso) return ''
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60_000)
  if (!Number.isFinite(m) || m < 0) return ''
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`
}

function QuotaBar(props: { name: string; utilization: number; resetsAt?: string | null }) {
  const pct = () => Math.max(0, Math.min(100, Math.round((props.utilization > 1.5 ? props.utilization : props.utilization * 100))))
  const color = () => pct() >= 90 ? 'var(--danger)' : pct() >= 70 ? 'var(--warn)' : 'var(--accent)'
  const reset = () => fmtReset(props.resetsAt)
  return (
    <div style={{ display: 'flex', 'flex-direction': 'column', gap: '3px' }}>
      <div style={{ display: 'grid', 'grid-template-columns': '96px 1fr 44px', gap: '8px', 'align-items': 'center', 'font-size': '12.5px' }}>
        <span style={{ color: 'var(--text-secondary)' }}>{props.name.replace(/_/g, ' ')}</span>
        <div style={{ height: '8px', background: 'var(--bg-base)', 'border-radius': '4px', overflow: 'hidden' }}>
          <div style={{ width: `${pct()}%`, height: '100%', background: color() }} />
        </div>
        <span style={{ 'text-align': 'right', 'font-variant-numeric': 'tabular-nums' }}>{pct()}%</span>
      </div>
      <Show when={reset()}>
        <div style={{ 'font-size': '11px', color: 'var(--text-muted)', 'text-align': 'right' }}>{reset()}</div>
      </Show>
    </div>
  )
}

function CodexAllowance(props: { quota: CodexQuota }) {
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone:'America/New_York', weekday:'short', month:'short', day:'numeric', hour:'numeric', minute:'2-digit',
  })
  return (
    <div class="card" aria-label="OpenAI Codex allowance">
      <div style={{ display:'flex', 'justify-content':'space-between', 'flex-wrap':'wrap', gap:'4px' }}>
        <strong>OpenAI Codex</strong>
        <Show when={props.quota.observedAt}>{at => <small style={{ color:'var(--text-muted)' }}>seen {fmtAgo(at())}</small>}</Show>
      </div>
      <For each={props.quota.windows} fallback={<span>No recent Codex allowance available.</span>}>{w => {
        const used = Math.max(0, Math.min(100, Math.round(w.utilization > 1.5 ? w.utilization : w.utilization*100)))
        const reset = Date.parse(w.resetsAt || '')
        const expired = Number.isFinite(reset) && reset <= Date.now()
        const period = w.name === '7d' ? 'Weekly' : w.name
        return (
          <Show when={!expired} fallback={<span>The {period.toLowerCase()} window ended. Waiting for a fresh reading.</span>}>
            <div style={{ display:'flex', 'align-items':'baseline', 'flex-wrap':'wrap', gap:'8px' }}>
              <strong style={{ 'font-size':'22px' }}>{100-used}% left</strong>
              <span>{period} allowance</span>
            </div>
            <QuotaBar name="Used" utilization={used/100} />
            <Show when={Number.isFinite(reset)}><span>Resets {Number.isFinite(reset) ? date.format(reset) : ''} ET</span></Show>
          </Show>
        )
      }}</For>
    </div>
  )
}

export function CostsView(props: { onOpenChat: (id: string) => void }) {
  const [data, setData] = createSignal<any>(null)
  const [winKey, setWinKey] = createSignal<'5h' | '24h' | '7d'>('24h')
  const [loading, setLoading] = createSignal(false)

  const [quick, setQuick] = createSignal<CodexQuota>()
  const [failed, setFailed] = createSignal(false)
  const quota = () => {
    const full: CodexQuota | undefined = data()?.providers?.codex
    const fast = quick()
    if (!fast?.windows?.length) return full
    if (!full?.windows?.length) return fast
    return (Date.parse(full.observedAt || '')||0) >= (Date.parse(fast.observedAt || '')||0) ? full : fast
  }
  let generation = 0
  async function load(refresh = false) {
    const request = ++generation
    setFailed(false)
    void fetchCodexQuota().then(q => {
      if (request === generation) setQuick(q)
    }).catch(() => { /* The full cost response supplies the same meter. */ })
    setLoading(true)
    try {
      const result = await fetchUsage(refresh)
      if (request === generation) setData(result)
    } catch { if (request === generation) setFailed(true) }
    finally { if (request === generation) setLoading(false) }
  }

  createEffect(() => { void load() })

  onMount(() => {
    const t = setInterval(() => { if (!document.hidden) void load(false) }, 2 * 60_000)
    onCleanup(() => clearInterval(t))
  })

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

        <Show when={quota()}>{q => <CodexAllowance quota={q()} />}</Show>
        <Show when={failed()}><div role="status">Couldn’t refresh the full breakdown. Check the reading time or try Refresh.</div></Show>
        <Show when={data()?.incomplete > 0}><div role="status">Some chat histories could not be read. The totals are incomplete.</div></Show>
        <Show when={data()}>{(d) => (
          <>
            <div class="grid-auto">
              <div class="card">
                <div style={{ display: 'flex', 'justify-content': 'space-between', 'align-items': 'baseline' }}>
                  <strong>Anthropic</strong>
                  <Show when={d().providers?.anthropic?.lastGoodAt}>
                    <span style={{ 'font-size': '11px', color: 'var(--text-muted)' }}>read {fmtAgo(d().providers.anthropic.lastGoodAt)}</span>
                  </Show>
                </div>
                <For each={d().providers?.anthropic?.windows || []} fallback={<span style={{ color: 'var(--text-muted)', 'font-size': '12px' }}>{d().providers?.anthropic?.error || 'No quota data'}</span>}>
                  {(w: any) => <QuotaBar name={w.name} utilization={w.utilization} resetsAt={w.resetsAt} />}
                </For>
                <Show when={d().providers?.anthropic?.error && (d().providers?.anthropic?.windows?.length || 0) > 0}>
                  <span style={{ 'font-size': '11px', color: 'var(--warn)' }}>{d().providers.anthropic.error}</span>
                </Show>
              </div>

              <div class="card">
                <div style={{ display: 'flex', 'justify-content': 'space-between', 'align-items': 'baseline' }}>
                  <strong>OpenRouter</strong>
                  <Show when={d().providers?.openrouter?.lastGoodAt}>
                    <span style={{ 'font-size': '11px', color: 'var(--text-muted)' }}>read {fmtAgo(d().providers.openrouter.lastGoodAt)}</span>
                  </Show>
                </div>
                <Show when={d().providers?.openrouter?.totalCredits != null} fallback={<span style={{ color: 'var(--text-muted)', 'font-size': '12px' }}>{d().providers?.openrouter?.error || 'Unavailable'}</span>}>
                  <div style={{ 'font-size': '18px', 'font-weight': '700' }}>
                    {fmtUsd(d().providers.openrouter.remaining)}{' '}
                    <span style={{ 'font-size': '12px', color: 'var(--text-muted)', 'font-weight': '400' }}>left of {fmtUsd(d().providers.openrouter.totalCredits)}</span>
                  </div>
                  <Show when={d().providers.openrouter.totalCredits > 0}>
                    <QuotaBar name="used" utilization={d().providers.openrouter.totalUsage / d().providers.openrouter.totalCredits} />
                  </Show>
                  <Show when={d().providers.openrouter.usageDaily != null}>
                    <div style={{ 'font-size': '11.5px', color: 'var(--text-muted)' }}>
                      day {fmtUsd(d().providers.openrouter.usageDaily)} · wk {fmtUsd(d().providers.openrouter.usageWeekly)} · mo {fmtUsd(d().providers.openrouter.usageMonthly)}
                    </div>
                  </Show>
                </Show>
              </div>

              <Show when={d().providers?.anthropicApi}>{(api) => (
                <div class="card">
                  <strong>Anthropic API (Metered)</strong>
                  <Show when={!api().error} fallback={<span style={{ 'font-size': '12px', color: 'var(--warn)' }}>{api().error}</span>}>
                    <div style={{ 'font-size': '18px', 'font-weight': '700' }}>
                      {fmtUsd(api().todayUsd)} <span style={{ 'font-size': '12px', color: 'var(--text-muted)', 'font-weight': '400' }}>today · {fmtUsd(api().weekUsd)} 7d</span>
                    </div>
                  </Show>
                </div>
              )}</Show>
            </div>

            <Show when={win()}>{(w) => (
              <>
                <div class="grid-auto">
                  <div class="card"><span style={{ color: 'var(--text-muted)', 'font-size': '11px' }}>REQUESTS</span><strong style={{ 'font-size': '22px' }}>{w().totals.requests}</strong></div>
                  <div class="card"><span style={{ color: 'var(--text-muted)', 'font-size': '11px' }}>INPUT + CACHE WRITE</span><strong style={{ 'font-size': '22px' }}>{fmtTokens(w().totals.input + w().totals.cacheWrite)}</strong></div>
                  <div class="card"><span style={{ color: 'var(--text-muted)', 'font-size': '11px' }}>OUTPUT</span><strong style={{ 'font-size': '22px' }}>{fmtTokens(w().totals.output)}</strong></div>
                  <div class="card"><span style={{ color: 'var(--text-muted)', 'font-size': '11px' }}>CACHE READS</span><strong style={{ 'font-size': '22px' }}>{fmtTokens(w().totals.cacheRead)}</strong></div>
                  <div class="card"><span style={{ color: 'var(--text-muted)', 'font-size': '11px' }}>EST. LIST VALUE</span><strong style={{ 'font-size': '22px' }}>{fmtUsd(w().totals.cost)}</strong></div>
                </div>

                <div class="card">
                  <strong>By Model</strong>
                  <For each={w().byModel} fallback={<span style={{ color: 'var(--text-muted)' }}>No usage in this window.</span>}>{(r: any) => (
                    <div style={{ display: 'flex', gap: '8px', 'align-items': 'center', 'font-size': '13px', 'border-top': '1px solid var(--border-subtle)', 'padding-top': '6px', 'flex-wrap': 'wrap' }}>
                      <span class={`badge badge-${r.harness}`}>{r.harness}</span>
                      <span style={{ flex: '1', overflow: 'hidden', 'text-overflow': 'ellipsis' }}>{r.model}</span>
                      <span>{r.requests} req</span>
                      <span style={{ color: 'var(--text-muted)' }}>in {fmtTokens(r.input)} · out {fmtTokens(r.output)} · cache {fmtTokens(r.cacheRead)}</span>
                      <strong>{fmtUsd(r.cost)}</strong>
                    </div>
                  )}</For>
                </div>

                <div class="card">
                  <strong>Top Sessions (all harnesses clickable)</strong>
                  <For each={w().bySession} fallback={<span style={{ color: 'var(--text-muted)' }}>No sessions in this window.</span>}>{(r: any) => (
                    <ChatLink chatId={r.sessionId} class="chat-row" style={{ padding: '8px' }} open={() => r.sessionId && props.onOpenChat(r.sessionId)}>
                      <div class="chat-row-top">
                        <span class={`badge badge-${r.harness}`}>{r.harness}</span>
                        <span class="chat-row-title">{r.title}</span>
                        <span style={{ 'font-size': '12px', color: 'var(--text-muted)' }}>{fmtTokens(r.input + r.cacheRead + r.output)}</span>
                        <strong style={{ 'font-size': '12px' }}>{fmtUsd(r.cost)}</strong>
                      </div>
                    </ChatLink>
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
