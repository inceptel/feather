import {createServer} from 'node:http'
import {chmodSync,existsSync,lstatSync,unlinkSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {startFilter} from './codex.mjs'
import {validSample} from '../../frontend/src/writing/window.ts'
import {checkedEdits} from '../../frontend/src/writing/edits.ts'

// Behind the personal host's existing authentication, on a private socket.
// Do not persist, log, or include input in errors.
export function typingServer({origin,cwd,create=startFilter,clock=Date.now}) {
  const host=new URL(origin).host
  let bot,working=false,nextCheck=0,backoff=0
  function ready() {
    if (!bot || bot.closed()) bot=create({cwd,model:'gpt-6.2-sol'})
    return bot.ready
  }
  const server=createServer({requestTimeout:12000,headersTimeout:10000,maxHeaderSize:8192},async(req,res)=>{
    const send=(status,body={})=>{
      if(res.destroyed || res.writableEnded) return
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
      res.end(JSON.stringify(body))
    }
    const h=req.headers
    if(h.host!==host || (h.origin && h.origin!==origin) ||
       (h['sec-fetch-site'] && h['sec-fetch-site']!=='same-origin') || h['x-feather-typing']!=='1') return send(403)
    if(req.url==='/available' && req.method==='GET'){
      return send(200,{enabled:true})
    }
    if(req.url!=='/check' || req.method!=='POST') return send(404)
    if(h.origin!==origin || h['content-type']!=='application/json') return send(403)
    const length=Number(h['content-length'])
    if(!Number.isInteger(length) || length>4800 || length<=0 || h['transfer-encoding']) return send(413)
    if(working || clock()<nextCheck || clock()<backoff) return send(429)
    let sample
    try {
      const buf=[]
      for await(const part of req) buf.push(part)
      sample=JSON.parse(Buffer.concat(buf).toString())
    } catch {return send(400)}
    if(!validSample(sample)) return send(422)
    if(working || clock()<nextCheck || clock()<backoff) return send(429)
    working=true
    nextCheck=clock()+1050
    const ac=new AbortController()
    const leave=()=>{if(!res.writableEnded)ac.abort()}
    res.once('close',leave)
    try {
      if(!await ready()) throw new Error('Offline')
      if(res.destroyed || ac.signal.aborted) return
      const suggestions=await bot.correct(sample,ac.signal)
      const edits=checkedEdits(sample,suggestions).map(e=>[e.from,e.to])
      send(200,{edits})
    } catch(e) {
      if(!ac.signal.aborted) {
        const reserve=e.message==='Reserve'
        backoff=clock()+(reserve?300_000:15_000)
        send(reserve?429:503,{paused:true})
      }
    } finally {working=false;res.off('close',leave)}
  })
  server.on('close',()=>bot?.stop())
  return {server,ready,close(){bot?.stop();server.close()}}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {FEATHER_TYPING_SOCKET:socket,FEATHER_TYPING_ORIGIN:origin}=process.env
  if(!socket || !origin || new URL(origin).protocol!=='https:') throw new Error('Private socket and origin required')
  if(existsSync(socket)){
    const info=lstatSync(socket)
    if(!info.isSocket() || info.uid!==process.getuid()) throw new Error('Unexpected socket owner or type')
    unlinkSync(socket)
  }
  const service=typingServer({origin,cwd:process.cwd()})
  service.server.listen(socket,()=>{
    chmodSync(socket,0o660)
    void service.ready()
  })
  process.once('SIGTERM',()=>service.close())
  process.once('SIGINT',()=>service.close())
}
