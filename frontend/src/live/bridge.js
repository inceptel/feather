// Runs only in the sandbox. Never give the parent a selector, function, file
// path or HTML. A page reports an event name, not the contents of its DOM.
;(() => {
  const {port1: port, port2} = new MessageChannel()
  const listeners = new Map()
  let watching = false
  function watch() {
    if (!watching) port.postMessage({kind:'watch'})
    watching = true
  }
  const feather = Object.freeze({
    watch,
    on(name, fn) {
      if (!['data','file','visibility'].includes(name) || typeof fn !== 'function') throw new TypeError('Unknown event')
      if (!listeners.has(name)) listeners.set(name, new Set())
      const fns = listeners.get(name)
      fns.add(fn)
      if (name === 'data') watch()
      if (name === 'file') port.postMessage({kind:'files', enabled:true})
      return () => {
        fns.delete(fn)
        if (!fns.size && name === 'file') port.postMessage({kind:'files', enabled:false})
      }
    },
    emit(name) {
      if (typeof name === 'string' && /^[\w.-]{1,64}$/.test(name)) port.postMessage({kind:'event', name})
    },
  })
  Object.defineProperty(window, 'feather', {value:feather, configurable:false})
  let observer
  function observe(ids) {
    observer?.disconnect()
    if (!ids.length) return
    const values = new Map()
    function read() {
      for (const id of ids) {
        const text = document.getElementById(id)?.textContent?.trim()
        const n = text ? Number(text) : NaN
        if (Number.isFinite(n) && n > values.get(id)) port.postMessage({kind:'increase', name:id})
        values.set(id, n)
      }
    }
    read()
    observer = new MutationObserver(read)
    observer.observe(document.documentElement, {subtree:true, childList:true, characterData:true})
  }
  port.onmessage = ({data}) => {
    if (data.kind === 'observe') { observe(data.value); return }
    for (const fn of listeners.get(data.kind) || []) {
      try { fn(data.value) } catch (error) { console.error('[feather] live page listener failed', error) }
    }
  }
  addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.defaultPrevented) port.postMessage({kind:'escape'})
  })
  addEventListener('pagehide', () => port.postMessage({kind:'leave'}), {once:true})
  parent.postMessage('feather.live.v1', '*', [port2])
})()
