import { createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import { Bell, BellRing, CircleCheck, Smartphone } from 'lucide-solid'
import { compatible, localDevice, removeDevice, sendTest, settings, turnOn, unavailable, type AlertSettings, type LocalDevice } from '../lib/phoneAlerts'
import '../styles/phone-alerts.css'

export function PhoneAlerts() {
  const [data, setData] = createSignal<AlertSettings>()
  const [local, setLocal] = createSignal<LocalDevice>()
  const [busy, setBusy] = createSignal(false)
  const [problem, setProblem] = createSignal('')
  const [feedback, setFeedback] = createSignal('')
  const devices = () => data()?.devices || []
  const previous = () => {
    const device = local()
    return device && !compatible(device.subscription, data()?.publicKey || null) ? device : undefined
  }
  const current = () => previous() ? undefined : devices().find(d => d.id === local()?.id)
  const reason = () => data()?.readOnly ? 'Feather is in read-only mode. Alerts are paused.' : unavailable()

  async function load() {
    const state = await settings()
    setLocal(unavailable() ? undefined : await localDevice())
    setData(state)
  }

  function message(error: unknown) {
    if (error instanceof DOMException) return 'This browser couldn’t update alerts. Check notification permissions and try again.'
    return error instanceof Error ? error.message : 'Couldn’t update phone alerts.'
  }

  async function run(action: () => Promise<void>) {
    if (busy()) return
    setBusy(true)
    setProblem('')
    setFeedback('')
    try { await action() }
    catch (err) {
      if (action !== enable || !unavailable()) setProblem(message(err))
      if (action !== load) {
        try { await load() }
        catch (error) {
          setData(undefined)
          setProblem(message(error))
        }
      }
    } finally { setBusy(false) }
  }

  async function enable() {
    const { data: state, device } = await turnOn(data()!, previous())
    setData(state)
    setLocal(device)
  }

  async function test() {
    setData(await sendTest(current()!.id))
    setFeedback('Test sent. Check your notifications.')
  }

  async function disable(id: string) {
    const here = local()
    setData(await removeDevice(id))
    if (here?.id === id && compatible(here.subscription, data()?.publicKey || null)) {
      await here.subscription.unsubscribe()
      setLocal(undefined)
    }
    setFeedback(here?.id === id ? 'Alerts are off on this device.' : 'Device removed.')
  }

  onMount(() => {
    const refresh = () => { if (!document.hidden) void run(load) }
    window.addEventListener('focus', refresh)
    window.addEventListener('pageshow', refresh)
    document.addEventListener('visibilitychange', refresh)
    onCleanup(() => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('pageshow', refresh)
      document.removeEventListener('visibilitychange', refresh)
    })
    void run(load)
  })
  return <div class="phone-alerts" aria-busy={busy()}>
    <p>Get a notification when a chat you wrote in needs an answer or finishes a longer reply. Read it within a minute to skip the alert.</p>
    <Show when={data()} fallback={<Show when={!busy()} fallback={<p>Checking this device…</p>}>
      <button onClick={() => void run(load)}>Retry</button>
    </Show>}>
      <Show when={reason()} fallback={
        <Show when={current()} fallback={<>
          <p class="alert-privacy">Your lock screen may show the chat title and part of the reply.</p>
          <Show when={previous()}><p>Alerts from the earlier service on this phone will stop.</p></Show>
          <button class="alert-primary" disabled={busy()} onClick={() => void run(enable)}>
            <Bell size={18}/>{previous() ? 'Switch alerts to Feather' : 'Turn on for this device'}
          </button>
        </>}>
          <div class="alerts-on"><CircleCheck size={18}/>On for this device</div>
          <div class="alert-actions">
            <button class="alert-primary" disabled={busy()} onClick={() => void run(test)}><BellRing size={17}/>Send a test</button>
            <button disabled={busy()} onClick={() => void run(() => disable(current()!.id))}>Turn off</button>
          </div>
        </Show>
      }>{message => <p class="alert-help">{message()}</p>}</Show>
    </Show>
    <Show when={problem()}><p class="alert-problem" role="alert">{problem()}</p></Show>
    <Show when={feedback()}><p role="status">{feedback()}</p></Show>
    <Show when={devices().length}>
      <section>
        <h3>Devices</h3>
        <For each={devices()}>{d => <div class="alert-device">
          <Smartphone size={19}/><div><strong>{d.name}</strong>
            <small>{current()?.id === d.id ? 'This device · ' : ''}Added {new Date(d.addedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</small>
          </div>
          <Show when={!data()?.readOnly && (current()?.id !== d.id || reason())}>
            <button aria-label={'Remove ' + d.name} disabled={busy()} onClick={() => void run(() => disable(d.id))}>Remove</button>
          </Show>
        </div>}</For>
      </section>
    </Show>
  </div>
}
