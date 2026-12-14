import fs from 'node:fs/promises'
import { modelInfo } from './model-info.js'
import { codexFooter, codexSettings } from './codex-models.js'
import { activeTmuxSessions, captureStatusRows } from '../tmux.js'
import { httpError } from '../config.js'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const CHUNK = 64 * 1024
const LIMIT = 2 * 1024 * 1024

// Ignore message text, prompts, tool payloads and synthetic placeholders.
// These are the structured records written by the respective harnesses.
export function recordedModel(agent, d) {
  if (agent==='codex' && d.type==='turn_context') {
    const p=d.payload
    return modelInfo(p?.model,p?.effort ?? p?.collaboration_mode?.settings?.reasoning_effort,'last')
  }
  if (agent==='claude' && d.type==='assistant' && !d.isSidechain) {
    return modelInfo(d.message?.model,d.effort,'last')
  }
  if (agent==='omp') {
    if (d.type==='model_change') return modelInfo(d.model || d.modelId,null,'last')
    if (d.type==='message' && d.message?.role==='assistant') return modelInfo(d.message.model,d.message.thinkingLevel,'last')
  }
  if (agent==='agy' && d.type==='PLANNER_RESPONSE') return modelInfo(d.model,null,'last')
  return null
}

// Read backwards only for the open chat and live sessions without a stronger
// signal. A partial write or a giant tool result mustn't trigger a full scan.
async function tailModel(file, size, agent) {
  let pos=size, carry=Buffer.alloc(0)
  const floor=Math.max(0,size-LIMIT)
  const marker=Buffer.from(agent==='codex' ? '"turn_context"' : '"model')
  while (pos>floor) {
    const len=Math.min(CHUNK,pos-floor)
    const buf=Buffer.allocUnsafe(len)
    pos-=len
    const {bytesRead}=await file.read(buf,0,len,pos)
    if (bytesRead!==len) return null
    const data=carry.length ? Buffer.concat([buf,carry]) : buf
    let end=data.length
    while (end>0) {
      const nl=data.lastIndexOf(10,end-1)
      if (nl<0 && pos>0) break
      const row=data.subarray(nl+1,end)
      end=nl
      if (!row.includes(marker)) continue
      let record
      try { record=JSON.parse(row.toString('utf8')) } catch { continue }
      if (!record) continue
      const info=recordedModel(agent,record)
      if (info) return info
    }
    carry=data.subarray(0,Math.max(0,end))
  }
  return null
}

function transcriptReader() {
  const cache=new Map()
  return async ({agent,fpath})=>{
    if (!fpath) return null
    let file
    try {
      file=await fs.open(fpath,'r')
      const {size,mtimeMs,ino}=await file.stat()
      const key=agent+' '+fpath
      const prev=cache.get(key)
      if (prev && prev.size===size && prev.mtimeMs===mtimeMs && prev.ino===ino) return prev.info
      const info=await tailModel(file,size,agent)
      if (cache.size>=100) cache.delete(cache.keys().next().value)
      cache.set(key,{size,mtimeMs,ino,info})
      return info
    } catch (e) {
      if (e.code!=='ENOENT') console.warn('[models] cannot read transcript',e.code || e.name)
      return null
    } finally { await file?.close() }
  }
}

export function createModelLookup({ config, targets, active=activeTmuxSessions, capture=captureStatusRows }) {
  const recorded=transcriptReader()
  return async function lookup(raw) {
    const ids=[...new Set(String(raw || '').split(','))]
    if (ids.length>48 || !ids.every(id=>uuid.test(id))) throw httpError(400,'Expected up to 48 chat IDs')
    const rows=targets(ids)
    if (!rows.length) return {}
    const running=active()
    for (const row of rows) row.live=running.has(row.id.slice(0,8))
    const codex=rows.filter(r=>r.agent==='codex')
    const selected=new Map()
    const live=codex.filter(r=>r.live)
    // Only the normalized label is returned. The client never fetches a
    // terminal screen or the Codex thread ID to render a chat header.
    const panes=await capture(live.map(r=>r.id))
    for (const [id,lines] of panes) {
      const info=codexFooter(lines)
      if (info) selected.set(id,info)
    }
    const settings=await codexSettings(codex.filter(r=>!selected.has(r.id)),config)
    for (const [id,info] of settings) selected.set(id,info)
    const remaining=rows.filter(r=>!selected.has(r.id))
    for (let i=0;i<remaining.length;i+=4) {
      await Promise.all(remaining.slice(i,i+4).map(async row=>{
        const info=await recorded(row)
        if (info) selected.set(row.id,info)
        else if (!row.fpath && row.entry?.model) {
          const requested=modelInfo(row.entry.model,null,'selected')
          if (requested) selected.set(row.id,requested)
        }
      }))
    }
    return Object.fromEntries(selected)
  }
}
