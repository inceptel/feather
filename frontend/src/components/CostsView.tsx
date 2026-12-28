import { ChatLink } from './ChatLink'
import { For, Show, createSignal, onCleanup, onMount, type JSX } from 'solid-js'
import { fetchUsage, fetchCodexQuota, fetchClaudeLimits, type CodexQuota } from '../api'
import '../styles/usage.css'

const PROVIDERS = [
  { key: 'claude', name: 'Claude' },
  { key: 'openai', name: 'OpenAI' },
  { key: 'gemini', name: 'Gemini' },
] as const

function fmtTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}k`
  return String(Math.round(n || 0))
}

function fmtUsd(n: number): string {
  if (!Number.isFinite(n)) return '—'
  if (n >= 100) return `$${Math.round(n).toLocaleString('en-US')}`
  return `$${n.toFixed(2)}`
}

const fmtCredits = (n: number) => Math.round(n).toLocaleString('en-US')

function fmtIn(iso?: string | null): string {
  if (!iso) return ''
  const ms = Date.parse(iso) - Date.now()
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const mins = Math.ceil(ms / 60_000)
  if (mins < 60) return `in ${mins}m`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  if (h < 24) return m ? `in ${h}h ${m}m` : `in ${h}h`
  return `in ${Math.floor(h / 24)}d ${h % 24}h`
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

const eastern = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...options })
const resetDate = eastern({ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const dayDate = eastern({ month: 'short', day: 'numeric' })

const percent = (utilization: number) => Math.max(0, Math.min(100, Math.round(utilization > 1.5 ? utilization : utilization * 100)))

function QuotaBar(props: { name: string; utilization: number }) {
  const pct = () => percent(props.utilization)
  const color = () => pct() >= 90 ? 'var(--danger)' : pct() >= 70 ? 'var(--warn)' : 'var(--accent)'
  return (
    <div class="usage-bar">
      <span>{props.name}</span>
      <div><div style={{ width: `${pct()}%`, background: color() }} /></div>
      <span>{pct()}%</span>
    </div>
  )
}

// One allowance: how much is left, how much is used, and when it starts over.
function Allowance(props: { label: string; used: number; resetsAt?: string | null }) {
  const reset = () => Date.parse(props.resetsAt || '')
  return (
    <div class="usage-allowance">
      <div class="usage-left">
        <strong>{100 - props.used}% left</strong>
        <span>{props.label}</span>
      </div>
      <QuotaBar name="Used" utilization={props.used / 100} />
      <Show when={Number.isFinite(reset())}>
        <span class="usage-note">Resets {resetDate.format(reset())} ET <Show when={fmtIn(props.resetsAt)}>({fmtIn(props.resetsAt)})</Show></span>
      </Show>
    </div>
  )
}

function ClaudeLimits(props: { limits: any }) {
  const rows = () => {
    const listed = (props.limits?.limits || []) as any[]
    if (listed.length) {
      return [...listed].sort((a, b) => +!!b.model - +!!a.model).map(l => ({
        label: `${l.model || 'All models'} · ${l.group === 'weekly' ? 'weekly' : l.group || l.kind}`,
        used: percent(l.usedPercent), resetsAt: l.resetsAt,
      }))
    }
    return ((props.limits?.windows || []) as any[]).map(w => ({
      label: String(w.name).replace(/_/g, ' '), used: percent(w.utilization), resetsAt: w.resetsAt,
    }))
  }
  return (
    <div class="card" aria-label="Claude allowance">
      <div class="usage-card-head">
        <strong>Claude</strong>
        <Show when={props.limits?.lastGoodAt}><small>read {fmtAgo(props.limits.lastGoodAt)}</small></Show>
      </div>
      <For each={rows()} fallback={<span class="usage-note">{props.limits?.error || 'No limit reading yet.'}</span>}>
        {row => <Allowance {...row} />}
      </For>
      <Show when={rows().length && props.limits?.extraUsage === false}>
        <span class="usage-note">Extra usage is off, so Claude stops at a limit until it resets.</span>
      </Show>
      <Show when={rows().length && props.limits?.extraUsage === true}>
        <span class="usage-note">Extra usage is on, so work past a limit is billed.</span>
      </Show>
      <Show when={props.limits?.error && rows().length}><span class="usage-note usage-warn">{props.limits.error}</span></Show>
    </div>
  )
}

function CodexAllowance(props: { quota: CodexQuota; periods?: any[] }) {
  const spent = (key: string) => props.periods?.find(p => p.key === key)?.codexCredits
  return (
    <div class="card" aria-label="OpenAI Codex allowance">
      <div class="usage-card-head">
        <strong>OpenAI Codex</strong>
        <Show when={props.quota.observedAt}>{at => <small>seen {fmtAgo(at())}</small>}</Show>
      </div>
      <For each={props.quota.windows} fallback={<span>No recent Codex allowance available.</span>}>{w => {
        const used = percent(w.utilization)
        const reset = Date.parse(w.resetsAt || '')
        const expired = Number.isFinite(reset) && reset <= Date.now()
        const period = w.name === '7d' ? 'Weekly' : w.name
        return (
          <Show when={!expired} fallback={<span>The {period.toLowerCase()} window ended. Waiting for a fresh reading.</span>}>
            <Allowance label={`${period} allowance`} used={used} resetsAt={w.resetsAt} />
            <Show when={used >= 100 && props.quota.creditBalance}>
              <span class="usage-note usage-warn">The {period.toLowerCase()} allowance is used up. Work is drawing on credits until the reset.</span>
            </Show>
          </Show>
        )
      }}</For>
      <Show when={props.quota.creditBalance != null}>
        <div class="usage-credits">
          <strong>{fmtCredits(props.quota.creditBalance!)}</strong> credits left
          <Show when={props.periods}>
            <span class="usage-note">Used {fmtCredits(spent('today') || 0)} today · {fmtCredits(spent('yesterday') || 0)} yesterday · {fmtCredits(spent('7d') || 0)} in 7 days</span>
          </Show>
        </div>
      </Show>
    </div>
  )
}

function PeriodTable(props: { periods: any[]; selected: string; select: (key: string) => void }) {
  const span = (p: any) => {
    const from = dayDate.format(Date.parse(p.start))
    const to = dayDate.format(Date.parse(p.end) - 1)
    return from === to ? from : `${from} to ${to}`
  }
  return (
    <div class="card">
      <strong>Value used, by period</strong>
      <div class="usage-table" role="table">
        <div role="row" class="usage-row usage-head">
          <span role="columnheader">Period</span>
          <For each={PROVIDERS}>{p => <span role="columnheader">{p.name}</span>}</For>
          <span role="columnheader">Total</span>
        </div>
        <For each={props.periods}>{p => (
          <button role="row" class="usage-row" classList={{ active: props.selected === p.key }} onClick={() => props.select(p.key)}>
            <span role="cell"><b>{p.label}</b><small>{span(p)}</small></span>
            <For each={PROVIDERS}>{prov => <span role="cell">{fmtUsd(p.byProvider[prov.key].cost)}</span>}</For>
            <span role="cell"><b>{fmtUsd(p.totals.cost)}</b></span>
          </button>
        )}</For>
      </div>
      <span class="usage-note">
        Dollar figures price each request at the provider’s API list rate. Subscription plans are flat-rate, so this is the value used and not a bill. Days are Eastern time. Tap a row for its detail.
      </span>
    </div>
  )
}

function DailyChart(props: { days: any[] }) {
  const total = (d: any) => d.claude + d.openai + d.gemini + d.other
  const top = () => Math.max(1, ...props.days.map(total))
  return (
    <div class="card">
      <div class="usage-card-head">
        <strong>Daily value, last 30 days</strong>
        <small>peak {fmtUsd(top())}</small>
      </div>
      <div class="usage-days" role="img" aria-label="Daily value used over the last 30 days, stacked by provider">
        <For each={props.days}>{d => (
          <div title={`${dayDate.format(Date.parse(d.start))}: ${fmtUsd(total(d))} (Claude ${fmtUsd(d.claude)}, OpenAI ${fmtUsd(d.openai)}, Gemini ${fmtUsd(d.gemini)})`}>
            <i class="usage-gemini" style={{ height: `${(d.gemini + d.other) / top() * 100}%` }} />
            <i class="usage-openai" style={{ height: `${d.openai / top() * 100}%` }} />
            <i class="usage-claude" style={{ height: `${d.claude / top() * 100}%` }} />
          </div>
        )}</For>
      </div>
      <div class="usage-axis">
        <span>{dayDate.format(Date.parse(props.days[0].start))}</span>
        <span class="usage-legend"><i class="usage-claude" />Claude <i class="usage-openai" />OpenAI <i class="usage-gemini" />Gemini</span>
        <span>Today</span>
      </div>
    </div>
  )
}

export function CostsView(props: { onOpenChat: (id: string) => void; head?: JSX.Element }) {
  const [data, setData] = createSignal<any>(null)
  const [picked, setPicked] = createSignal('today')
  const [loading, setLoading] = createSignal(false)
  const [quick, setQuick] = createSignal<CodexQuota>()
  const [claudeQuick, setClaudeQuick] = createSignal<any>()
  const [failed, setFailed] = createSignal(false)
  const quota = () => {
    const full: CodexQuota | undefined = data()?.providers?.codex
    const fast = quick()
    if (!fast?.windows?.length) return full
    if (!full?.windows?.length) return fast
    return (Date.parse(full.observedAt || '') || 0) >= (Date.parse(fast.observedAt || '') || 0) ? full : fast
  }
  const claude = () => data()?.providers?.anthropic || claudeQuick()
  let generation = 0
  async function load(refresh = false) {
    const request = ++generation
    setFailed(false)
    // The limits answer at once; the history read behind the totals can take half a minute.
    void fetchCodexQuota().then(q => { if (request === generation) setQuick(q) }).catch(() => {})
    void fetchClaudeLimits().then(l => { if (request === generation) setClaudeQuick(l) }).catch(() => {})
    setLoading(true)
    try {
      const result = await fetchUsage(refresh)
      if (request === generation) setData(result)
    } catch { if (request === generation) setFailed(true) }
    finally { if (request === generation) setLoading(false) }
  }

  onMount(() => {
    void load()
    const t = setInterval(() => { if (!document.hidden) void load(false) }, 2 * 60_000)
    onCleanup(() => clearInterval(t))
  })

  // Calendar periods plus the two rolling windows that match provider limits.
  const choices = () => [
    ...(data()?.periods || []),
    ...((data()?.windows || []) as any[]).filter(w => w.key !== '7d').map(w => ({ ...w, label: `Last ${w.label}` })),
  ]
  const detail = () => choices().find(c => c.key === picked()) || choices()[0]

  return (
    <div class="scroll-body usage">
      <div class="page-wrap">
        <div class="usage-title">
          {props.head}
          <h2>Usage</h2>
          <button class="btn" disabled={loading()} onClick={() => load(true)}>{loading() ? 'Refreshing…' : 'Refresh'}</button>
        </div>

        <div class="grid-auto">
          <Show when={claude()}>{l => <ClaudeLimits limits={l()} />}</Show>
          <Show when={quota()}>{q => <CodexAllowance quota={q()} periods={data()?.periods} />}</Show>
          <Show when={data()?.providers?.openrouter?.totalCredits != null}>
            <div class="card">
              <div class="usage-card-head"><strong>OpenRouter</strong><small>read {fmtAgo(data().providers.openrouter.lastGoodAt)}</small></div>
              <div class="usage-credits"><strong>{fmtUsd(data().providers.openrouter.remaining)}</strong> left of {fmtUsd(data().providers.openrouter.totalCredits)}</div>
              <span class="usage-note">day {fmtUsd(data().providers.openrouter.usageDaily)} · week {fmtUsd(data().providers.openrouter.usageWeekly)} · month {fmtUsd(data().providers.openrouter.usageMonthly)}</span>
            </div>
          </Show>
          <Show when={data()?.providers?.anthropicApi}>{api => (
            <div class="card">
              <strong>Anthropic API (metered)</strong>
              <Show when={!api().error} fallback={<span class="usage-note usage-warn">{api().error}</span>}>
                <div class="usage-credits"><strong>{fmtUsd(api().todayUsd)}</strong> today · {fmtUsd(api().weekUsd)} in 7 days</div>
              </Show>
            </div>
          )}</Show>
        </div>
        <Show when={data()}>
          <span class="usage-note">Gemini through Antigravity reports no allowance or reset that Feather can read, so only its usage appears below.</span>
        </Show>

        <Show when={failed()}><div role="status">Couldn’t refresh the full breakdown. Check the reading time or try Refresh.</div></Show>
        <Show when={!data() && !failed()}><div role="status" class="usage-note">Reading chat histories for the totals. This can take half a minute the first time.</div></Show>
        <Show when={data()?.incomplete > 0}><div role="status">Some chat histories could not be read. The totals are incomplete.</div></Show>

        <Show when={data()?.periods}>
          <PeriodTable periods={data().periods} selected={picked()} select={setPicked} />
          <DailyChart days={data().days} />
          <div class="usage-pills">
            <For each={choices()}>{c => (
              <button class={`pill ${picked() === c.key ? 'active' : ''}`} onClick={() => setPicked(c.key)}>{c.label}</button>
            )}</For>
          </div>
        </Show>

        <Show when={detail()}>{w => (
          <>
            <div class="usage-tiles">
              <div class="card"><span>REQUESTS</span><strong>{w().totals.requests.toLocaleString('en-US')}</strong></div>
              <div class="card"><span>INPUT + CACHE WRITE</span><strong>{fmtTokens(w().totals.input + w().totals.cacheWrite)}</strong></div>
              <div class="card"><span>OUTPUT</span><strong>{fmtTokens(w().totals.output)}</strong></div>
              <div class="card"><span>CACHE READS</span><strong>{fmtTokens(w().totals.cacheRead)}</strong></div>
              <div class="card"><span>EST. LIST VALUE</span><strong>{fmtUsd(w().totals.cost)}</strong></div>
              <Show when={w().codexCredits > 0}>
                <div class="card"><span>CODEX CREDITS USED</span><strong>{fmtCredits(w().codexCredits)}</strong></div>
              </Show>
            </div>
            <Show when={w().unpriced > 0}>
              <span class="usage-note usage-warn">{w().unpriced} requests used a model with no known list price and add nothing to the dollar figures.</span>
            </Show>

            <div class="card">
              <strong>By model · {w().label}</strong>
              <For each={w().byModel} fallback={<span class="usage-note">No usage in this period.</span>}>{(r: any) => (
                <div class="usage-model">
                  <span class={`badge badge-${r.harness}`}>{r.harness}</span>
                  <span>{r.model}</span>
                  <strong>{fmtUsd(r.cost)}</strong>
                  <small>{r.requests.toLocaleString('en-US')} req · in {fmtTokens(r.input)} · out {fmtTokens(r.output)} · cache {fmtTokens(r.cacheRead)}</small>
                </div>
              )}</For>
            </div>

            <div class="card">
              <strong>Top chats · {w().label}</strong>
              <For each={w().bySession} fallback={<span class="usage-note">No chats in this period.</span>}>{(r: any) => (
                <ChatLink chatId={r.sessionId} class="chat-row" style={{ padding: '8px' }} open={() => r.sessionId && props.onOpenChat(r.sessionId)}>
                  <div class="chat-row-top">
                    <span class={`badge badge-${r.harness}`}>{r.harness}</span>
                    <span class="chat-row-title">{r.title}</span>
                    <span class="usage-note">{fmtTokens(r.input + r.cacheRead + r.output)}</span>
                    <strong style={{ 'font-size': '12px' }}>{fmtUsd(r.cost)}</strong>
                  </div>
                </ChatLink>
              )}</For>
            </div>
          </>
        )}</Show>
      </div>
    </div>
  )
}
