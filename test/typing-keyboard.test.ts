import test from 'node:test'
import assert from 'node:assert/strict'
import { checkedEdits } from '../frontend/src/writing/edits.ts'
import { completed, validSample } from '../frontend/src/writing/window.ts'
import { phoneSplit } from '../frontend/src/writing/keyboard.ts'
import { differences } from '../services/typing/align.mjs'
import { withHints } from '../services/typing/hints.mjs'

const sample=(draft:string)=>({draft,topic:'Feather',reply:'',recent:['Talking to Nivor about typing']})
const phrase='Let me see ifnfhisnautocoreect isbwrewllt working itndissnt seem to be...? Hownling shiuldninesit? Infuess itnmade one change...?!'
const fixed='Let me see if this autocorrect is really working it doesn’t seem to be...? How long should I wait? I guess it made one change...?!'
function apply(draft:string,answer:string,recent?:string[]) {
  const part=sample(draft)
  if (recent) part.recent=recent
  assert.ok(validSample(part))
  const edits=checkedEdits(part,differences(draft,answer))
  for (const c of [...edits].reverse()) draft=draft.slice(0,c.start)+c.to+draft.slice(c.start+c.from.length)
  return draft
}

test('reads several consecutive fused words from phone keys, even when an earlier example is in the chat',()=>{
  assert.equal(differences(phrase,fixed).length,7)
  assert.equal(apply(phrase,fixed,[phrase.slice(-120)]),fixed)
  assert.equal(apply(phrase.replace('itndissnt','it doesnt'),fixed),fixed)
  assert.equal(apply('Howndid mybphone break?','How did my phone break?'),'How did my phone break?')
  assert.equal(apply('I thinknwe are stillvtyping.','I think we are still typing.'),'I think we are still typing.')
  assert.equal(apply('When shouldnwevwait?','When should we wait?'),'When should we wait?')
  assert.equal(apply('Isnthis yournphone?','Is this your phone?'),'Is this your phone?')
  assert.equal(apply('Whybisnt this working?','Why isn’t this working?'),'Why isn’t this working?')
  assert.equal(apply('it is. Joy always easy','it is not always easy'),'it is not always easy')
  assert.equal(apply('How it. An work','How it can work'),'How it can work')
  assert.equal(completed('Hownling shiuldninesit?'),'Hownling shiuldninesit?')
  assert.equal(completed('Hownling shiu'),'')
  assert.equal(completed('Is it working...? Hownling shiu'),'Is it working...?')
  assert.equal(completed('Is it working...? Hownling shiuldninesit?'),'Is it working...? Hownling shiuldninesit?')
  assert.equal(completed('Is it working? Realy?'),'Is it working? Realy?')
  assert.equal(completed('mybphone '),'')
  assert.equal(completed('mybphone?'),'mybphone?')
})

test('applies independent spelling fixes around instructions without copying rewritten text, punctuation or layout',()=>{
  const text='Please  dont send teh file on Monday...?!'
  assert.equal(apply(text,'Please do send the file on Sunday.'),'Please  dont send the file on Monday...?!')
  assert.equal(apply(text,"Please don't send the file on Monday."),"Please  don't send the file on Monday...?!")
  assert.equal(apply('Send to Nivor please','Send to Rivor please'),'Send to Nivor please')
  for(const [from,to] of [
    ['cant','can'],['can’t','can'],['wont','want'],['doesnt','does'],['do','don’t'],['does','doesnt'],
    ['ten','then'],['eight','right'],['Tuesday','Thursday'],['Monday','Sunday'],['June','July'],
    ['shouldnIvsell','should I sell'],['pleasevpay','please pay'],['wevsend','we send'],
    ['plant','plan’t'],['Nivorvme','Nivor me'],['itndoes','it doesn’t'],
  ]){
    const part=sample(from+'?')
    part.recent.push('Nivorvme')
    assert.deepEqual(checkedEdits(part,[[from,to]]),[],from)
  }
  assert.equal(phoneSplit('maybe','may be'),false)
  assert.equal(phoneSplit('somebody','some body'),false)
  assert.equal(phoneSplit('feather','fix this'),false)
  assert.deepEqual(differences(phrase,'Here is an answer.'),[])
  assert.deepEqual(differences('Can you fix this?','Can you fix this?'),[])
  assert.deepEqual(differences('Try this','a '.repeat(24)),[])
  assert.deepEqual(checkedEdits(sample('Try teh phone'),Array(9).fill(['teh','the'])),[])
})
test('keyboard hints are optional and kept outside the browser payload',()=>{
  const clean=sample('Please fix the spelling')
  assert.deepEqual(withHints(clean),clean)
  const part=sample('How long shiuldninesit?')
  const result=withHints(part)
  assert.ok(!('keyboard' in part))
  assert.ok(validSample(part))
  if (result.keyboard) {
    assert.ok(result.keyboard.some(([word,choices]:[string,string[]])=>word==='shiuldninesit' && choices.includes('should I wait')))
    assert.equal(validSample(result),false)
  }
})
