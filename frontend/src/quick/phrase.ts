// Normalize a spoken project number for matching only. Preserve the request.
const digits = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
function digit(word: string) {
  if (/^\d+$/.test(word)) return word
  if (word === 'oh') return '0'
  const idx = digits.indexOf(word)
  return idx < 0 ? '' : String(idx)
}

function spokenNumber(text: string) {
  const prefix = text.match(/^(?:(?:data|course|class|project|section)\s*#?\s*|#\s*)?/i)![0]
  const words = [...text.slice(prefix.length).matchAll(/[a-z]+|\d+/gi)].slice(0,9)
  const at = (i: number) => words[i]?.[0].toLowerCase() || ''
  let result = '', end = 0, scale = 0
  for (let i=0;i<words.length;i++) {
    const gap = text.slice(prefix.length+end,prefix.length+words[i].index!)
    if (!/^[\s,-]*$/.test(gap)) break
    const word = at(i), ten = tens.indexOf(word)
    if (ten >= 0) {
      const unit = digit(at(i+1))
      result += String(ten+2) + (unit.length === 1 ? digit(at(++i)) : '0')
    } else if (digit(word)) result += digit(word)
    else if ((word === 'thousand' || word === 'hundred') && result.length === 1) {
      scale += Number(result) * (word === 'thousand' ? 1000 : 100)
      result = ''
    } else if (word !== 'and' || !scale) break
    end = words[i].index! + words[i][0].length
    if ((!scale && result.length >= 4) || (scale && result.length >= 2)) break
  }
  if (scale) result = String(scale + Number(result))
  if (!/^\d{3,6}$/.test(result)) return text
  return prefix + result + text.slice(prefix.length+end)
}

export function keyFor(word: string) {
  const clean = word.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
  if (/^(?:messages?|emails?|mails?|inbox|texts?)$/.test(clean)) return 'message'
  if (/^grad(?:e[sd]?|ing)$/.test(clean)) return 'grade'
  if (/^(?:revise[sd]?|revisions?)$/.test(clean)) return 'revision'
  return clean.length > 4 && /[^sui]s$/.test(clean) ? clean.slice(0,-1) : clean
}

export function wordsOf(text: string) {
  return [...text.matchAll(/\p{L}[\p{L}\p{M}]*|[0-9]+/gu)].map(match => ({
    key: keyFor(match[0]), start:match.index!, end:match.index!+match[0].length,
  }))
}

const leading = /^(?:(?:hey|okay|ok)[ ,]+)?(?:please\s+)?(?:(?:tell|ask|message|send (?:a message )?to|say to)\s+)?(?:(?:the |my )?(?:chat|class|course)(?: (?:for|about|called|named|on))?\s+)?/i

export function readPhrase(value: string) {
  const text = value.trim()
  const colon = text.match(/^([^:!?]{1,70}):(?!(?:\/\/|\d{2}\b))\s*([\s\S]*)$/)
  const source = (colon?.[1] || text).trim()
  const address = spokenNumber(source.replace(leading,'') || source)
  return { address, literal: !!colon, body: colon?.[2].trim() }
}
