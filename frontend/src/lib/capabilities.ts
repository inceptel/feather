import { createSignal, onCleanup, onMount } from 'solid-js'
import { fetchHealth } from '../api'

const [capabilities, setCapabilities] = createSignal<Record<string, boolean>>()
let checking = false

async function check() {
  if (checking) return
  checking = true
  try { setCapabilities((await fetchHealth()).capabilities || {}) }
  catch (error) { console.warn('[health] could not check available features', error) }
  finally { checking = false }
}

export function useCapabilities() {
  onMount(() => {
    if (!capabilities()) void check()
    window.addEventListener('online', check)
    onCleanup(() => window.removeEventListener('online', check))
  })
  return capabilities
}
