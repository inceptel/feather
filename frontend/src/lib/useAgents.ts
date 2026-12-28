import { rememberAgentNames } from './agentLabel'
import { onMount } from 'solid-js'
import { createStore, reconcile } from 'solid-js/store'
import { fetchAgents, type AgentInfo } from '../api'

export function createAgentList() {
  // Keep the existing menu buttons and selection while updating labels by id.
  const [agents, setAgents] = createStore<AgentInfo[]>([])
  let agentRequest = 0
  async function refreshAgents() {
    const request = ++agentRequest
    try {
      const res = await fetchAgents()
      if (request === agentRequest) {
        rememberAgentNames(res.agents)
        setAgents(reconcile(res.agents))
      }
    } catch (err) { console.warn('[agents] refresh failed:', err) }
  }
  onMount(refreshAgents)
  return { agents, refreshAgents }
}
