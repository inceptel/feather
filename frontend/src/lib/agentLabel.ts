import { createSignal } from 'solid-js'
import type { AgentInfo } from '../api'

const NAMES = ['Claude Code', 'Codex', 'oh-my-pi', 'Gemini Neon', 'Gemini', 'Antigravity']

// Both installations use agy. Keep its server label wherever a session
// only has the harness ID, including old tabs and the phone directory.
const [agyName, setAgyName] = createSignal('Antigravity')
export { agyName }
export function rememberAgentNames(agents: AgentInfo[]) {
  const agy = agents.find(agent => agent.id === 'agy')
  if (agy?.label) setAgyName(splitAgentLabel(agy.label).name)
}

/** "Codex codex-cli 0.177.3" → Codex, v0.177.3. The CLI's own spelling of its name is dropped. */
export function splitAgentLabel(label: string): { name: string; version: string } {
  const text = label.trim()
  const number = /(\d+(?:\.\d+)+(?:-[\w.]+)?)/.exec(text)
  const known = NAMES.find(n => text.toLowerCase().startsWith(n.toLowerCase()))
  const name = known || (number ? text.slice(0, number.index).replace(/[\s/v]+$/i, '') : text) || text
  return { name, version: number ? 'v' + number[1] : '' }
}

export function agentTitle(label: string) {
  const { name, version } = splitAgentLabel(label)
  return version ? `${name} ${version}` : name
}
