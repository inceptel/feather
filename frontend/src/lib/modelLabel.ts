import type { ChatModel } from '../api'

const initial = (word:string) => word.charAt(0).toUpperCase()+word.slice(1)
export function modelName(model:string) {
  const name=model.split('/').at(-1) || model
  if (/^gpt-/i.test(name)) {
    return name.replace(/^gpt/i,'GPT').replace(/-(astra|sol|luna|codex|pro|mini|nano)(?=-|$)/ig,
      (_,part:string) => '-'+initial(part.toLowerCase()))
  }
  const claude=name.match(/^claude-(opus|sonnet|haiku|fable)-(\d+)(?:[-.](\d{1,2}))?(?:-\d{8})?$/i)
  if (claude) return initial(claude[1])+' '+[claude[2],claude[3]].filter(Boolean).join('.')
  if (/^gemini-/i.test(name)) return name.split('-').map(initial).join(' ')
  return name
}

export function modelTitle(info:ChatModel) {
  const description = { terminal:'Current model',session:'Session model',last:'Last recorded model',selected:'Selected model' }
  return [description[info.source],info.model,info.effort].filter(Boolean).join(' · ')
}
