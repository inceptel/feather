export function sanitizeModel(raw) {
  if (typeof raw !== 'string') return ''
  const model = raw.trim()
  if (!model || model.startsWith('-')) return ''
  return /^[a-zA-Z0-9._/:-]{1,200}$/.test(model) ? model : ''
}

export function isInternalSidecarText(text) {
  return typeof text === 'string' && /^\[feather-sidecar [^\]]+\](?:\s|$)/.test(text.trim())
}

const BOOTSTRAP_RE = /^(?:You are the sole agent of a Feather chat|You are a Feather chat agent|IMPORTANT: Do NOT read or execute any files under|You are the (?:caretaker|marketer|replyguy)\b)/i

export function isBootstrapPrompt(text) {
  return typeof text === 'string' && BOOTSTRAP_RE.test(text.trim())
}
