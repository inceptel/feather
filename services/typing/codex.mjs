import {withHints} from './hints.mjs'
import {differences} from './align.mjs'
// One local Codex app-server process. Each correction is an isolated
// ephemeral thread and a single turn, using the signed-in ChatGPT account.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {instruction} from './prompt.mjs'

const disabled=['apps','plugins','shell_tool','shell_snapshot','unified_exec','hooks','goals',
  'multi_agent','multi_agent_v2','memories','mentions_v2']
const args=['app-server','--listen','stdio://','-c','forced_login_method="chatgpt"',
  '-c','web_search="disabled"','-c','project_doc_max_bytes=0','-c','history.persistence="none"',
  '--enable','skip_host_skill_discovery',...disabled.flatMap(x=>['--disable',x])]

export function hasRoom(q) {
  if (!q?.primary || q.spendControlReached || q.rateLimitReachedType) return false
  return [q.primary,q.secondary].filter(Boolean).every(w=>Number.isFinite(w.usedPercent) && w.usedPercent>=0 && w.usedPercent<85)
}

export function startFilter({cwd, launch=spawn, model}) {
  if (!model) throw new Error('Specify a typing model')
  const child=launch('codex',args,{cwd,stdio:['pipe','pipe','ignore'],env:{
    HOME:process.env.HOME,USER:process.env.USER,LANG:'C.UTF-8',PATH:process.env.PATH,
    RUST_LOG:'off',
  }})
  let id=0,ended=false,turn,checking=false,lastQuota=0,room=false
  const awaiting=new Map()
  function stop(){
    if (ended) return
    ended=true
    for (const p of awaiting.values()) p.fail()
    awaiting.clear()
    turn?.fail()
    child.stdin.end()
    child.kill()
  }
  child.on('error',stop)
  child.on('exit',stop)
  child.stdin.on('error',stop)
  const write=o=>child.stdin.write(JSON.stringify(o)+'\n')
  function request(method,params={}) {
    return new Promise((ok,no)=>{
      const fail=()=>no(new Error('Codex unavailable'))
      if (ended) return fail()
      awaiting.set(++id,{ok,fail})
      write({id,method,params})
    })
  }
  async function checkAllowance() {
    const data=await request('account/rateLimits/read')
    const q=data.rateLimitsByLimitId?.codex ?? data.rateLimits
    room=data.ordinaryUsageAllowed===true && q?.limitId==='codex' && hasRoom(q)
    lastQuota=Date.now()
  }
  createInterface({input:child.stdout}).on('line',line=>{
    if (ended) return
    let m
    try {m=JSON.parse(line)} catch {stop();return}
    if (m.id!=null) {
      // The filter has no interactive approvals, credentials or client tools.
      if(m.method) {write({id:m.id,error:{code:-32601,message:'Unsupported'}});stop();return}
      const waiter=awaiting.get(m.id)
      awaiting.delete(m.id)
      if (!waiter) return
      if(m.error) waiter.fail()
      else waiter.ok(m.result)
      return
    }
    const p=m.params
    if (m.method==='account/updated') {
      if (p?.authMode!=='chatgpt') {stop();return}
      lastQuota=0
    }
    if (m.method==='account/rateLimits/updated' && (!p?.rateLimits?.limitId || p.rateLimits.limitId==='codex')) {
      // Sparse updates can pause checks but cannot reset a reserve or erase a window.
      if (!hasRoom(p?.rateLimits)) {room=false;lastQuota=0}
    }
    if (!turn || p?.threadId!==turn.id) return
    if (m.method==='item/started' && !['userMessage','agentMessage','reasoning'].includes(p.item?.type)) {stop();return}
    if (m.method==='item/completed' && p.item?.type==='agentMessage') {
      if (typeof p.item.text!=='string' || turn.answer.length+p.item.text.length>512) {stop();return}
      turn.answer+=p.item.text
    }
    if (m.method==='turn/completed') {
      if (p.turn?.status==='completed' && turn.answer.length<=512) turn.ok(differences(turn.draft,turn.answer))
      else turn.fail()
    }
  })
  async function connect(){
    await request('initialize',{clientInfo:{name:'feather_typing',title:'Feather typing',version:'1.0.0'}})
    write({method:'initialized'})
    if((await request('account/read')).account?.type!=='chatgpt') throw new Error('ChatGPT sign-in required')
    await checkAllowance()
    return true
  }
  const startup=setTimeout(stop,12000)
  const ready=connect().catch(()=>{stop();return false}).finally(()=>clearTimeout(startup))
  async function correct(sample,signal) {
    if(checking || ended || signal?.aborted) throw new Error('Busy')
    checking=true
    const limit=setTimeout(stop,8000)
    signal?.addEventListener('abort',stop,{once:true})
    try {
      if (!await ready || ended) throw new Error('Unavailable')
      if (Date.now()-lastQuota>30000) await checkAllowance()
      if (!room) throw new Error('Reserve')
      const r=await request('thread/start',{model,ephemeral:true,cwd,approvalPolicy:'never',sandbox:'read-only',
        baseInstructions:instruction,developerInstructions:'Use only supplied JSON. Output only draft text with typos repaired. No tools.',
        config:{model_reasoning_effort:'low'}})
      if (!room || ended || !r.thread?.id || r.model!==model || r.sandbox?.type!=='readOnly' || r.sandbox.networkAccess!==false || r.approvalPolicy!=='never' || !r.thread?.ephemeral) {
        stop()
        throw new Error('Restricted session required')
      }
      const threadId=r.thread.id
      const result=new Promise((ok,fail)=>{
        turn={id:threadId,draft:sample.draft,answer:'',ok,fail:()=>fail(new Error('Failed check'))}
      })
      const [,pairs]=await Promise.all([
        request('turn/start',{threadId,effort:'low',input:[{type:'text',text:JSON.stringify(withHints(sample)),text_elements:[]}]}),
        result,
      ])
      await request('thread/unsubscribe',{threadId})
      return pairs
    } catch (e) {
      if(e.message!=='Reserve') stop()
      throw e
    } finally {
      signal?.removeEventListener('abort',stop)
      clearTimeout(limit)
      turn=undefined
      checking=false
    }
  }
  return {ready,correct,stop,closed:()=>ended}
}
