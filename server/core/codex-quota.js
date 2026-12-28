import { open } from 'node:fs/promises'
import { listCodexFiles } from '../harnesses/codex.js'
import { normalizeCodexRateLimits } from './provider-limits.js'

// First paint for Costs. Read only the ends of recent rollouts, without sending
// a prompt, reading credentials or waiting for the historical cost breakdown.
export async function recentCodexQuota(config) {
  const files = listCodexFiles(config).sort((a,b) => b.mtimeMs - a.mtimeMs)
  let best = 0, windows = [], latest = null
  for (const { fpath, size, mtimeMs } of files.slice(0,8)) {
    if (mtimeMs < best - 1000) break
    let fd
    try {
      fd = await open(fpath,'r')
      const length = Math.min(256*1024, size)
      const buffer = Buffer.allocUnsafe(length)
      const {bytesRead} = await fd.read(buffer,0,length,size-length)
      const lines = buffer.toString('utf8',0,bytesRead).split('\n')
      if (size > length) lines.shift()
      for (let i=lines.length-1; i>=0; i--) {
        if (!lines[i].includes('"rate_limits"')) continue
        let e
        try { e=JSON.parse(lines[i]) } catch { continue }
        if (e?.type !== 'event_msg' || e.payload?.type !== 'token_count') continue
        const r=e.payload.rate_limits, at=Date.parse(e.timestamp)
        if (!r || (r.limit_id && r.limit_id !== 'codex') || !(at > best)) continue
        const next=normalizeCodexRateLimits(r)
        if (next.length) { best=at; windows=next; latest=r }
      }
    } catch (e) {
      if (e.code !== 'ENOENT') console.warn('[usage] cannot check recent Codex allowance',e.code || e.name)
    } finally { await fd?.close() }
  }
  const balance = latest?.credits && !latest.credits.unlimited ? Number.parseFloat(latest.credits.balance) : NaN
  return {
    windows, observedAt: best ? new Date(best).toISOString() : null,
    planType: typeof latest?.plan_type === 'string' ? latest.plan_type : null,
    creditBalance: Number.isFinite(balance) ? balance : null,
  }
}
