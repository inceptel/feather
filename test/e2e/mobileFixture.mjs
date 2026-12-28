import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { createFeatherServer } from '../../server/index.js'

const require = createRequire(import.meta.url)
function playwright() {
  try { return require('playwright') }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    return require(process.env.FEATHER_PLAYWRIGHT || 'playwright')
  }
}

// Small, real, multipage PDF with a different color rectangle on each page.
function makePdf(count) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>']
  const children = Array.from({ length: count }, (_,i) => (3+i*2)+' 0 R')
  objs.push('<< /Type /Pages /Kids [ '+children.join(' ')+' ] /Count '+count+' >>')
  for (let i=0; i<count; i++) {
    objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 500] /Resources << >> /Contents '+(4+2*i)+' 0 R >>')
    const body = '0.1 0.'+(i+1)+' 0.4 rg 20 20 260 460 re f\n'
    objs.push('<< /Length '+body.length+' >>\nstream\n'+body+'endstream')
  }
  let pdf = '%PDF-1.4\n', offsets = []
  objs.forEach((v,i) => { offsets.push(pdf.length); pdf += (i+1)+' 0 obj\n'+v+'\nendobj\n' })
  const xref = pdf.length
  pdf += 'xref\n0 '+(objs.length+1)+'\n0000000000 65535 f \n'
  for (const n of offsets) pdf += String(n).padStart(10,'0')+' 00000 n \n'
  return pdf+'trailer\n<< /Size '+(objs.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n'
}

export function setup(t, engine, desktop = false, serviceWorkers = 'allow', expectedPopups = 0) {
  return fixture(t, engine, desktop, serviceWorkers, expectedPopups)
}

export function setupInbox(t, engine, desktop, seed) {
  return fixture(t, engine, desktop, 'block', 0, seed)
}

async function fixture(t, engine, desktop, serviceWorkers, expectedPopups, seed) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-'))
  const dir = path.join(root,'.codex','sessions')
  const state = path.join(root,'state')
  for (const folder of [dir,state]) fs.mkdirSync(folder,{recursive:true})
  const meta = {}
  function chat(title, alias=false) {
    const id = randomUUID()
    const externalId = alias ? randomUUID() : id
    const file = path.join(dir,'rollout-'+externalId+'.jsonl')
    meta[id] = {agent:'codex',title,externalId,cwd:root,ownedByV3:true}
    function say(text,role='assistant') {
      const payload = {type:'message',role,id:randomUUID(),content:[{type:role === 'user' ? 'input_text' : 'output_text',text}]}
      fs.appendFileSync(file, JSON.stringify({type:'response_item',timestamp:new Date().toISOString(),payload})+'\n')
    }
    say('Please collect the notes.','user')
    say('Here is the [report]('+root+'/index.html), the [source](https://example.org/study) and [brief](notes.md).')
    return {id,externalId,say}
  }
  const a = chat('Story plan for autumn',true)
  const b = chat('Second project')
  b.say('Rendezvous in the mountains')
  const hidden = chat('# AGENTS.md')
  fs.writeFileSync(path.join(state,'chats.json'), JSON.stringify(meta))
  fs.writeFileSync(path.join(root,'index.html'), '<!doctype html><html><head><title>Results</title></head><body>'+
    '<a href="notes.md" target="_blank">Details</a><button onclick="window.open(&quot;book.pdf&quot;)">Book</button>'+
    '<script>parent.postMessage({url:"/tmp/other.md",label:"Untrusted"},"*")</script></body></html>')
  fs.writeFileSync(path.join(root,'notes.md'), '# Field notes\n\n[Appendix](book.pdf)\n\n[Return](index.html)\n\n'+'Evidence.  \n'.repeat(300))
  fs.writeFileSync(path.join(root,'book.pdf'),makePdf(7))

  if (seed) fs.writeFileSync(path.join(state,'inbox.json'), JSON.stringify({cards:seed(a,b)}))
  const instance = createFeatherServer({ HOME: root, FEATHER_STATE_DIR: state, FEATHER_READ_ONLY:seed?'0':'1', FEATHER_LLM_GATEWAYS:'[]' })
  await new Promise(resolve => instance.server.listen(0,'127.0.0.1',resolve))
  const base = 'http://127.0.0.1:'+instance.server.address().port
  const browser = await playwright()[engine].launch()
  const page = await browser.newPage({serviceWorkers, ...(desktop ? {} : {isMobile:true,hasTouch:true,viewport:{width:368,height:800}})})
  page.setDefaultTimeout(13000)
  const errors = [], writes = [], popups = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('popup', p => popups.push(p.url()))
  await page.route('**/*', route => {
    const req = route.request()
    if (seed && req.method() === 'POST' && req.url().startsWith(base+'/api/inbox/') &&
        /^\/api\/inbox\/(bulk|session\/[a-f0-9-]{36}\/clear|[\w-]+\/mark)$/.test(new URL(req.url()).pathname))
      return route.continue()
    if (req.method() === 'POST' && req.url().startsWith(base+'/api/inbox/session/') &&
        /^\/api\/inbox\/session\/[a-f0-9-]{36}\/clear$/.test(new URL(req.url()).pathname))
      return route.fulfill({ json: { ok:true, cleared:0, ids:[] } })
    if (req.method() !== 'GET') { writes.push(req.method()+' '+new URL(req.url()).pathname); return route.abort() }
    const u = new URL(req.url())
    if (u.hostname === 'example.org') return route.fulfill({ contentType:'text/html', body:'<p>External source</p>' })
    assert.equal(u.origin,base)
    return route.continue()
  })
  t.after(async () => {
    await browser.close()
    await instance.close()
    fs.rmSync(root,{recursive:true,force:true})
    assert.deepEqual(errors,[])
    assert.deepEqual(writes,[])
    assert.equal(popups.length, expectedPopups, 'Unexpected windows: '+popups.join(' '))
  })
  const button = name => page.getByRole('button',{name,exact:true})
  const open = hash => page.goto(base+'/'+(hash ? '#'+hash : ''),{waitUntil:'domcontentloaded'})
  const touch = label => button(label).tap()
  return {page,base,a,b,hidden,root,open,button,touch}
}

// Keep the recorder's stop callback asynchronous, as on a phone. No microphone,
// transcription service or agent is needed. The fixture blocks unhandled writes.
export async function mockRecorder(page) {
  await page.route('**/api/health',r => r.fulfill({ json:{capabilities:{transcription:true}} }))
  await page.addInitScript(() => {
    window.track = { active: false, stop() { this.active = false } }
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true, value: { getUserMedia: async () => {
        window.track.active = true
        return { getTracks: () => [window.track] }
      } },
    })
    window.MediaRecorder = class {
      constructor(stream) { this.stream = stream; this.mimeType = 'audio/webm' }
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        queueMicrotask(() => {
          this.ondataavailable({ data: new Blob([new Uint8Array(1600)]) })
          this.onstop()
        })
      }
    }
  })
}
