const DEFAULT_DELAYS_MS = [25, 100, 250]
const sleeper = new Int32Array(new SharedArrayBuffer(4))

// Neither the process error nor its output is safe to log. Both can repeat argv.
export function processFailure(error) {
  const code = Number.isInteger(error.code) || (typeof error.code === 'string' && /^E[A-Z0-9_]+$/.test(error.code)) ? error.code : undefined
  const signal = typeof error.signal === 'string' && /^SIG[A-Z0-9]+$/.test(error.signal) ? error.signal : undefined
  // execFileSync uses status, execFile uses code. Keep both separate from HTTP status.
  const exitCode = [error.status, error.exitCode, code].find(Number.isInteger)
  return { code, signal, exitCode }
}

export function exitReason(error) {
  const { code, signal, exitCode } = processFailure(error)
  return signal || (exitCode == null ? code || 'unknown error' : `exit ${exitCode}`)
}

export function isSpawnCapacityError(error) {
  return error?.code === 'EAGAIN'
    || (error?.errno === -11 && String(error?.syscall || '').startsWith('spawn '))
}

function blockFor(ms) {
  Atomics.wait(sleeper, 0, 0, ms)
}

export function retrySpawnCapacitySync(operation, { delaysMs = DEFAULT_DELAYS_MS, sleep = blockFor } = {}) {
  let attempt = 0
  while (true) {
    try {
      return operation()
    } catch (error) {
      if (!isSpawnCapacityError(error) || attempt >= delaysMs.length) throw error
      sleep(delaysMs[attempt++])
    }
  }
}
