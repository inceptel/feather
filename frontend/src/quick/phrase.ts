// Voice transcribers can render a course as "42 70", "4,270", "forty-two
// seventy" or "four two seven oh". Only normalize a leading address. The
// message can contain dates, amounts and other numbers which must stay intact.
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
const goEnding = /(?:[\s,;—]+|(?<=[.!?]))go[.!?,…]*$/i
const literalGo = /\b(?:to|let|it|me|them|not|don['’]t|should|can|will|we|you|i|a|the|and|please|must|might|would|did|could|may|where|why|when|how|never|ready set)\s+go[.!?]*$/i

export function withoutGo(value: string) {
  const raw = value.trim()
  if (literalGo.test(raw) && !/\b(?:messages?|e-?mails?) please go[.!?]*$/i.test(raw)) return raw
  return raw.replace(goEnding,'').trim()
}

export function readPhrase(value: string) {
  const raw = value.trim()
  const text = withoutGo(raw)
  const go = text !== raw
  // A colon marks an explicit destination. Do not interpret colons in URLs
  // or times later in a command as addressing syntax.
  const colon = text.match(/^([^:!?]{1,70}):(?!(?:\/\/|\d{2}\b))\s*([\s\S]*)$/)
  const source = (colon?.[1] || text).trim()
  const trimmed = source.replace(leading,'').replace(/^(?:check|open)\s+(?:my\s+|the\s+)?(?=(?:data\s*)?\d)/i,'')
  const reversed = trimmed.match(/^((?:more |new )?(?:messages?|e-?mails?)) (?:for|in|on) (.+)$/i)
  const address = spokenNumber(reversed?.[2] || trimmed || source)
  const words = wordsOf(address)
  return { raw, go, address, words, literal: !!colon, body: colon ? colon[2].trim() : reversed?.[1] }
}

export type Phrase = ReturnType<typeof readPhrase>
const note = 'More messages came in. Please check what’s new and continue where we left off. Leave any email replies for me to send.'
const mail = 'More emails came in. Please check what’s new and continue where we left off. Leave replies for me to send.'
const keepGoing = 'Please continue where we left off.'
const boundary = /^(?:and|please|message|now|more|new|again|check|make|look|can|could|review|continue|do|draft|finish|send|run|update|try|see|is|are|has|how|what|when|who|why|where|tell|find|add|fix|keep|any|read|work|start|go|to|that|the|i|we|you|there)$/

export function messageFor(p: Phrase, titleWords: ReadonlySet<string>) {
  if (p.literal) return p.body || ''
  let body = p.body ?? p.address
  if (p.body === undefined) {
    // Drop a leading chat name or course number. Stop at a verb, punctuation
    // or a word we don't recognize. Never rewrite a detailed instruction.
    let end = 0
    for (const word of p.words) {
      if (end && (boundary.test(word.key) || /[,.:!?—]/.test(p.address.slice(end,word.start)))) break
      if (!titleWords.has(word.key) && !(word.key === 'data' && /^\d/.test(p.words[1]?.key))) break
      end = word.end
    }
    if (end) body = body.slice(end).replace(/^[\s,.!—:;-]+/,'').replace(/^(?:chat\b[,\s]*|(?:to|that)\s+)/i,'')
  }
  const short = body.trim().replace(/[.!,?]+$/,'').trim()
  if (!short) return p.go ? keepGoing : ''
  if (/^(?:(?:some|more|new|another|student|check|the|my|any)\s+)*(?:messages?|e-?mails?)(?:\s+(?:came in|arrived|please))?$/i.test(short)) {
    return /mail/i.test(short) ? mail : note
  }
  return body.trim()
}
