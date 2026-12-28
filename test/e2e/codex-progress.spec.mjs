import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {createRequire} from 'node:module'
import os from 'node:os'
import path from 'node:path'
import {createFeatherServer} from '../../server/index.js'

const require=createRequire(import.meta.url)
function playwright() {
  try {return require('playwright')}
  catch (e) {
    if (e.code!=='MODULE_NOT_FOUND') throw e
    return require(path.join(os.homedir(),'.local/share/feather/current/node_modules/playwright'))
  }
}

for (const [engine,layout,width] of [['chromium','desktop',1200],['webkit','mobile',390]]) {
  test(engine+' · progress keeps the working indicator until completion or interruption',async()=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'progress-check-'))
    const id=randomUUID()
    const file=path.join(root,'.codex','sessions','rollout-fixture-'+id+'.jsonl')
    fs.mkdirSync(path.dirname(file),{recursive:true})
    const write=(type,payload)=>fs.appendFileSync(file,JSON.stringify({type,timestamp:new Date().toISOString(),payload})+'\n')
    const update=text=>write('response_item',{type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text}]})
    write('response_item',{type:'message',role:'user',content:[{type:'input_text',text:'Prepare a draft'}]})
    update('First progress report')
    const instance=createFeatherServer({HOME:root,FEATHER_READ_ONLY:'1',FEATHER_LLM_GATEWAYS:'[]'})
    await new Promise(resolve=>instance.server.listen(0,'127.0.0.1',resolve))
    let browser
    try {
      browser=await playwright()[engine].launch()
      const page=await browser.newPage({viewport:{width,height:844},isMobile:layout==='mobile',hasTouch:layout==='mobile'})
      page.setDefaultTimeout(7500)
      await page.goto('http://127.0.0.1:'+instance.server.address().port+'/?layout='+layout+'#'+id,{waitUntil:'domcontentloaded'})
      const badge=page.locator('.working-pill')
      await page.getByText('First progress report',{exact:true}).first().waitFor()
      await badge.waitFor()
      write('event_msg',{type:'task_complete',turn_id:'t1',last_agent_message:'Done'})
      await badge.waitFor({state:'hidden'})
      update('Another progress report')
      await page.getByText('Another progress report',{exact:true}).first().waitFor()
      await badge.waitFor()
      await page.reload({waitUntil:'domcontentloaded'})
      await badge.waitFor()
      write('event_msg',{type:'turn_aborted',turn_id:'t2'})
      await badge.waitFor({state:'hidden'})
      await page.reload({waitUntil:'domcontentloaded'})
      await page.getByText('Another progress report',{exact:true}).first().waitFor()
      assert.equal(await badge.count(),0)
    } finally {
      await browser?.close()
      instance.close()
      fs.rmSync(root,{recursive:true,force:true})
    }
  })
}
