import { createUniqueId, Show } from 'solid-js'
import { AGENT_ART } from './agentArt'
import '../styles/ai-icons.css'

/** Inline, so hovering or focusing the surrounding .ai-row can animate it. */
export function AgentIcon(props: { label: string }) {
  const uid = createUniqueId()
  const art = () => {
    const found = AGENT_ART.find(a => props.label.toLowerCase().startsWith(a.name.toLowerCase()))
    return found?.svg.replace(/\bid="([^"]+)"/g, `id="$1-${uid}"`).replace(/url\(#([^)]+)\)/g, `url(#$1-${uid})`)
  }
  return <Show when={art()} fallback={<span class="ai-icon ai-plain"/>}>{svg => <span class="ai-icon" innerHTML={svg()}/>}</Show>
}
