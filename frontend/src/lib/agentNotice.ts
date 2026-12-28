import type { IconName } from '../components/Icon'

// User-role messages that Feather or an automation injected, not the person:
// show them as one right-aligned collapsed line with an icon instead of a giant bubble.

export interface AgentNotice {
  icon: IconName
  label: string
  body: string
}

const PASTED = /^<pasted_content id="[^"]*">\n?([\s\S]*?)\n?<\/pasted_content id="[^"]*">\s*$/

export function agentNotice(text: string): AgentNotice | null {
  const trimmed = String(text || '').trim()
  const body = (PASTED.exec(trimmed)?.[1] ?? trimmed).trim()
  if (!body) return null
  if (/^\[feather-sidecar [^\]]+\]/.test(body)) {
    const m = /^\[feather-sidecar \S+ (\d+) ([^\]]+)\]/.exec(body)
    return { icon: 'sidecar', label: m ? `Sidecar · ${m[2]} #${m[1]}` : 'Sidecar message', body }
  }
  const auto = /^\[Feather autopilot · iteration (\d+)\]/.exec(body)
  if (auto) return { icon: 'repeat', label: `Autopilot · iteration ${auto[1]}`, body }
  if (/^(You are part of a Creator–Reviewer \(CR\) pair in Feather\.|# Feather Ralph:|You are a Feather \*\*sidecar\*\* agent\.|You are a Feather sidecar peer\.)/.test(body)) {
    return { icon: 'settings', label: 'Agent setup', body }
  }
  const ralph = /^<feather-ralph-callback\b([^>]*)>/.exec(body)
  if (ralph) {
    const iteration = /\biteration="(\d+)"/.exec(ralph[1])?.[1]
    return { icon: 'repeat', label: iteration ? `Ralph · iteration ${iteration}` : 'Ralph', body }
  }
  if (/^(Feather ongoing work is enabled|The user clicked Keep working\.|Wrapping up soon \(75% of timeout reached\))/.test(body)) {
    return { icon: 'repeat', label: 'Ralph', body }
  }
  if (/^This session is being continued from a previous conversation/.test(body)) {
    return { icon: 'compact', label: 'Compacted', body }
  }
  const inbox = /^Plannotator Inbox reply on "([^"\n]*)"/.exec(body)
  if (inbox) return { icon: 'inbox', label: `Inbox reply · ${inbox[1]}`, body }
  return null
}
