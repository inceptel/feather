import { sanitizeModel } from './common.js'

const levels = new Set(['minimal','low','medium','high','xhigh','max','persistent','auto','off','none'])
export function modelInfo(name, effort, source) {
  const model = sanitizeModel(name)
  if (!model || /^(unknown|default|auto|none|null|synthetic)$/i.test(model)) return null
  const level = typeof effort === 'string' ? effort.toLowerCase() : ''
  return { model, ...(levels.has(level) ? { effort: level } : {}), source }
}
