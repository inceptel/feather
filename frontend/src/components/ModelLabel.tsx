import { Show } from 'solid-js'
import type { ChatModel } from '../api'
import { modelName, modelTitle } from '../lib/modelLabel'
import '../styles/modelLabel.css'

export function ModelLabel(props:{ info:ChatModel }) {
  const prefix=()=>props.info.source==='last' ? 'Last ' : props.info.source==='selected' ? 'Selected ' : ''
  return <span class="model-label" title={modelTitle(props.info)}>
    <span class="model-name">{prefix()}{modelName(props.info.model)}</span>
    <Show when={props.info.effort}>{effort=>
      <span class="model-effort"> {effort()}</span>
    }</Show>
  </span>
}
