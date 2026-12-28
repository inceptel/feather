import { createSignal, For, onMount, Show } from 'solid-js'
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
  const current = () => devices().find(d => d.id === local()?.id)
  const reason = () => {
    if (data()?.readOnly) return 'Feather is in read-only mode. Alerts are paused.'
    const blocked = unavailable()
    if (blocked) return blocked
    const sub = local()?.subscription
    if (sub && !compatible(sub, data()?.publicKey || null)) {
      return 'This browser has an older subscription. Turn it off in the service that set it up, or use another browser. Your existing alerts are unchanged.'
    }
    return ''
  }

  async function load() {
    setData(await settings())
    setLocal(await localDevice())
  }

  async function run(action: () => Promise<void>) {
    if (busy()) return
    setBusy(true)
    setProblem('')
    setFeedback('')
    try { await action() }
    catch (err) {
      setProblem(err instanceof DOMException ? unavailable() || 'This browser couldn’t start alerts. Check notification permissions and try again.'
        : err instanceof Error ? err.message : 'Couldn’t update phone alerts.')
      if (action !== load) {
        try { await load() }
        catch { setData(undefined) }
      }
    } finally { setBusy(false) }
  }

  async function enable() {
    const { data, device } = await turnOn()
    setData(data)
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

  onMount(() => void run(load))
  return <div class="phone-alerts" aria-busy={busy()}>
    <p>Get a notification when a chat you wrote in needs an answer or finishes a longer reply. Read it within a minute to skip the alert.</p>
    <Show when={data()} fallback={<Show when={!busy()} fallback={<p>Checking this device…</p>}>
      <button onClick={() => void run(load)}>Retry</button>
    </Show>}>
      <Show when={reason()} fallback={
        <Show when={current()} fallback={<>
          <p class="alert-privacy">Your lock screen may show the chat title and part of the reply.</p>
          <button class="alert-primary" disabled={busy()} onClick={() => void run(enable)}><Bell size={18}/>Turn on for this device</button>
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
