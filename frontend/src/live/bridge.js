// Runs in the sandbox. The only information sent to a page is its visibility.
;(() => {
  const {port1: port, port2} = new MessageChannel()
  const listeners = new Set()
  const feather = Object.freeze({
    on(name, fn) {
      if (name !== 'visibility' || typeof fn !== 'function') throw new TypeError('Unknown event')
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  })
  Object.defineProperty(window, 'feather', {value:feather, configurable:false})
  port.onmessage = ({data}) => {
    for (const fn of listeners) {
      try { fn(data) } catch (error) { console.error('[feather] visibility listener failed', error) }
    }
  }
  addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.defaultPrevented) port.postMessage('escape')
  })
  addEventListener('pagehide', () => port.postMessage('leave'), {once:true})
  parent.postMessage('feather.live.v1', '*', [port2])
})()
