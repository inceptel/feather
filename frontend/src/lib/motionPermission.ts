export type MotionPermissionState = 'unknown' | 'granted' | 'denied' | 'unsupported'

export interface MotionSnapshot {
  supported: boolean
  permission: MotionPermissionState
  enabled: boolean
  armed: boolean
}

export interface MotionEnv {
  isSecureContext?: boolean
  DeviceMotionEvent?: { requestPermission?: () => Promise<PermissionState> }
  DeviceOrientationEvent?: { requestPermission?: () => Promise<PermissionState> }
  storage?: Pick<Storage, 'getItem' | 'setItem'>
}

const STORAGE_KEY = 'feather3-mocap-enabled'

function defaultEnv(): MotionEnv {
  if (typeof window === 'undefined') return {}
  let storage: Pick<Storage, 'getItem' | 'setItem'> | undefined
  try { storage = window.localStorage } catch { storage = undefined }
  return {
    isSecureContext: window.isSecureContext,
    DeviceMotionEvent: (window as any).DeviceMotionEvent,
    DeviceOrientationEvent: (window as any).DeviceOrientationEvent,
    storage,
  }
}

export function isMotionSupported(env: MotionEnv = defaultEnv()): boolean {
  return Boolean(env.isSecureContext && env.DeviceMotionEvent)
}

export function needsMotionPrompt(env: MotionEnv = defaultEnv()): boolean {
  return (
    typeof env.DeviceMotionEvent?.requestPermission === 'function' ||
    typeof env.DeviceOrientationEvent?.requestPermission === 'function'
  )
}

function readStoredEnabled(env: MotionEnv): boolean {
  try {
    const raw = env.storage?.getItem(STORAGE_KEY)
    if (raw === '0' || raw === 'false') return false
    if (raw === '1' || raw === 'true') return true
  } catch {}
  return true
}

function writeStoredEnabled(env: MotionEnv, enabled: boolean) {
  try { env.storage?.setItem(STORAGE_KEY, enabled ? '1' : '0') } catch {}
}

export function createMotionController(env: MotionEnv = defaultEnv()) {
  const supported = isMotionSupported(env)
  let permission: MotionPermissionState = !supported ? 'unsupported' : needsMotionPrompt(env) ? 'unknown' : 'granted'
  let enabled = readStoredEnabled(env)
  let inFlight: Promise<MotionPermissionState> | null = null
  const listeners = new Set<(snap: MotionSnapshot) => void>()

  function getSnapshot(): MotionSnapshot {
    return { supported, permission, enabled, armed: supported && enabled && permission === 'granted' }
  }

  function emit() {
    const snap = getSnapshot()
    for (const fn of listeners) fn(snap)
  }

  function subscribe(fn: (snap: MotionSnapshot) => void): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  }

  function setEnabled(next: boolean) {
    if (enabled === next) return
    enabled = next
    writeStoredEnabled(env, next)
    emit()
  }

  // Must be invoked synchronously inside a click/tap handler on iOS Safari.
  function requestPermission(): Promise<MotionPermissionState> {
    if (!supported) {
      permission = 'unsupported'
      emit()
      return Promise.resolve('unsupported')
    }
    if (permission === 'granted') return Promise.resolve('granted')
    if (!needsMotionPrompt(env)) {
      permission = 'granted'
      emit()
      return Promise.resolve('granted')
    }
    if (inFlight) return inFlight

    const motionReq = env.DeviceMotionEvent?.requestPermission
    const orientReq = env.DeviceOrientationEvent?.requestPermission
    let p: Promise<PermissionState>
    try {
      p = typeof motionReq === 'function' ? motionReq() : orientReq!()
    } catch {
      permission = 'denied'
      emit()
      return Promise.resolve('denied')
    }

    inFlight = Promise.resolve(p)
      .then((res): MotionPermissionState => {
        permission = res === 'granted' ? 'granted' : 'denied'
        emit()
        return permission
      })
      .catch((): MotionPermissionState => {
        permission = 'denied'
        emit()
        return 'denied'
      })
      .finally(() => { inFlight = null })
    return inFlight
  }

  function toggleMocap(): Promise<MotionPermissionState> {
    if (!supported) return Promise.resolve('unsupported')
    if (permission !== 'granted') {
      return requestPermission().then(res => {
        if (res === 'granted') setEnabled(true)
        return res
      })
    }
    setEnabled(!enabled)
    return Promise.resolve('granted')
  }

  return { getSnapshot, subscribe, setEnabled, requestPermission, toggleMocap }
}

export const motionController = createMotionController()
