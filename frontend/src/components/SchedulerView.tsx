import { For, Show, createEffect, createSignal } from 'solid-js'
import { deleteRule, fetchScheduler, runRule, saveRule, toggleRule } from '../api'

export function SchedulerView(props: { confirm: (title: string, msg?: string) => Promise<boolean> }) {
  const [rules, setRules] = createSignal<any[]>([])
  const [runs, setRuns] = createSignal<any[]>([])
  const [adding, setAdding] = createSignal(false)
  const [id, setId] = createSignal('')
  const [kind, setKind] = createSignal<'command' | 'chat'>('command')
  const [cwd, setCwd] = createSignal('/home/user')
  const [cron, setCron] = createSignal('')
  const [every, setEvery] = createSignal('1h')
  const [command, setCommand] = createSignal('')
  const [agent, setAgent] = createSignal('claude')
  const [prompt, setPrompt] = createSignal('')
  const [error, setError] = createSignal('')

  async function load() {
    const res = await fetchScheduler()
    setRules(res.rules); setRuns(res.runs)
  }

  createEffect(() => { void load() })

  async function submit() {
    setError('')
    try {
      await saveRule({
        id: id().trim(), kind: kind(), cwd: cwd().trim(),
        ...(cron().trim() ? { cron: cron().trim() } : { every: every().trim() }),
        ...(kind() === 'command' ? { command: command().trim() } : { agent: agent(), prompt: prompt().trim() }),
      })
      setAdding(false); setId(''); setCommand(''); setPrompt('')
      await load()
    } catch (e: any) { setError(e?.message || 'Save failed') }
  }

  return (
    <div class="scroll-body">
      <div class="page-wrap">
        <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
          <h2 style={{ margin: '0', flex: '1' }}>Scheduled Jobs</h2>
          <button class="btn" onClick={() => load()}>Refresh</button>
          <button class="btn btn-primary" onClick={() => setAdding(!adding())}>{adding() ? 'Cancel' : '+ New Job'}</button>
        </div>

        <Show when={error()}><div class="card" style={{ color: 'var(--danger)' }}>{error()}</div></Show>

        <Show when={adding()}>
          <div class="card">
            <div style={{ display: 'flex', gap: '8px', 'flex-wrap': 'wrap' }}>
              <input class="search-input" style={{ flex: '1' }} placeholder="Job ID (e.g. meta/backup)" value={id()} onInput={e => setId(e.currentTarget.value)} />
              <select class="search-input" style={{ width: '140px' }} value={kind()} onChange={e => setKind(e.currentTarget.value as any)}>
                <option value="command">Script</option>
                <option value="chat">Agent chat</option>
              </select>
            </div>
            <input class="search-input" placeholder="Working directory" value={cwd()} onInput={e => setCwd(e.currentTarget.value)} />
            <div style={{ display: 'flex', gap: '8px' }}>
              <input class="search-input" placeholder="Every (e.g. 30m, 4h)" value={every()} onInput={e => setEvery(e.currentTarget.value)} />
              <input class="search-input" placeholder="OR UTC Cron (e.g. 0 8 * * *)" value={cron()} onInput={e => setCron(e.currentTarget.value)} />
            </div>
            <Show when={kind() === 'command'} fallback={
              <>
                <select class="search-input" value={agent()} onChange={e => setAgent(e.currentTarget.value)}>
                  <option value="claude">Claude</option><option value="codex">Codex</option><option value="omp">OMP</option><option value="agy">Antigravity</option>
                </select>
                <textarea class="composer-textarea" placeholder="Prompt…" value={prompt()} onInput={e => setPrompt(e.currentTarget.value)} />
              </>
            }>
              <input class="search-input" placeholder="Executable path (relative to cwd or absolute)" value={command()} onInput={e => setCommand(e.currentTarget.value)} />
            </Show>
            <div><button class="btn btn-primary" onClick={submit}>Save job</button></div>
          </div>
        </Show>

        <For each={rules()} fallback={<div class="card" style={{ color: 'var(--text-muted)' }}>No scheduled jobs yet.</div>}>{(r) => (
          <div class="card">
            <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'flex-wrap': 'wrap' }}>
              <strong style={{ flex: '1' }}>{r.id}</strong>
              <span class="badge badge-claude">{r.kind}</span>
              <span style={{ color: 'var(--text-muted)', 'font-size': '12px' }}>{r.cron || `every ${Math.round((r.every || 0) / 60_000)}m`}</span>
              <button class="btn" onClick={async () => { await toggleRule(r.id, !r.enabled); await load() }}>{r.enabled ? 'Pause' : 'Enable'}</button>
              <button class="btn btn-primary" disabled={!!r.runtime?.running} onClick={async () => { await runRule(r.id); await load() }}>
                {r.runtime?.running ? 'Running…' : 'Run now'}
              </button>
              <button class="btn btn-danger" onClick={async () => {
                if (!(await props.confirm(`Delete job ${r.id}?`))) return
                await deleteRule(r.id); await load()
              }}>×</button>
            </div>
            <div style={{ 'font-size': '12px', color: 'var(--text-muted)' }}>
              {r.kind === 'command' ? r.command : `${r.agent}: ${r.prompt?.slice(0, 100)}`}
              <Show when={r.runtime?.lastOutcome}> · last: <strong>{r.runtime.lastOutcome}</strong></Show>
              <Show when={r.runtime?.lastDetail}> — {r.runtime.lastDetail}</Show>
            </div>
          </div>
        )}</For>

        <Show when={runs().length > 0}>
          <div class="card">
            <strong>Recent Runs</strong>
            <For each={runs().slice(0, 15)}>{(run) => (
              <div style={{ 'font-size': '12px', display: 'flex', gap: '8px', 'border-top': '1px solid var(--border-subtle)', 'padding-top': '6px' }}>
                <strong>{run.ruleId}</strong>
                <span style={{ color: run.outcome === 'done' ? 'var(--accent)' : 'var(--danger)' }}>{run.outcome}</span>
                <span style={{ flex: '1', color: 'var(--text-muted)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{run.detail || ''}</span>
                <span style={{ color: 'var(--text-muted)' }}>{String(run.finishedAt || '').slice(5, 16).replace('T', ' ')}</span>
              </div>
            )}</For>
          </div>
        </Show>
      </div>
    </div>
  )
}
