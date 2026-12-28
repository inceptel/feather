import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { setup } from './mobileFixture.mjs'

test('Desktop checks only the open workspace and fetches a patch only on demand',async t=>{
  const { root, page, a, open, button }=await setup(t,'chromium',true,'block')
  execFileSync('git',['init','-q',root])
  fs.writeFileSync(path.join(root,'.git/info/exclude'),'*\n!map.md\n')
  const target=path.join(root,'map.md')
  fs.writeFileSync(target,'# Map')
  execFileSync('git',['-C',root,'add','map.md'])
  fs.appendFileSync(target,'\nGull Cove\n')
  const requests=[]
  page.on('request',req=>{
    const url=new URL(req.url())
    if(url.pathname.endsWith('/diff')) requests.push(url.pathname+url.search)
  })
  const diff='/api/sessions/'+a.id+'/diff'
  await open(a.id)
  await button('Diff').waitFor()
  assert.deepEqual(requests,[diff+'?summary=1'])
  await button('Diff').click()
  await page.locator('.card').filter({hasText:'Changed files'}).getByText(/map\.md/).waitFor()
  await page.locator('.diff-add').filter({hasText:'+Gull Cove'}).waitFor()
  assert.deepEqual(requests,[diff+'?summary=1',diff])
  execFileSync('git',['-C',root,'rm','-qf','map.md'])
  await button('Chat').click()
  await button('Diff').waitFor({state:'detached'})
  assert.deepEqual(requests,[diff+'?summary=1',diff,diff+'?summary=1'])
})

for (const engine of ['webkit','chromium']) {
  test(engine+' · desktop keeps creation available when conditional tabs are absent',async t=>{
    const { page,a,b,open,button }=await setup(t,engine,true,'block')
    let links=[]
    await page.route('**/api/quick-links',route=>{
      if(route.request().method()==='POST') links=route.request().postDataJSON()
      return route.fulfill({ json:links })
    })
    await page.route(/\/api\/sessions\?/,async route=>{
      const response=await route.fetch()
      const json=await response.json()
      const row=json.sessions.find(s=>s.id===b.id)
      if(row) Object.assign(row,{hasLinks:true,sidecars:[{id:'room',peers:[{sessionId:a.id,role:'reviewer'}]}]})
      await route.fulfill({response,json})
    })
    await open(a.id)
    await page.locator('.composer-input:enabled').waitFor()
    const tabs=page.locator('.pill-tabs button')
    assert.deepEqual(await tabs.allTextContents(),['Chat','Terminal','Folder'])
    const proxy=page.getByRole('button',{name:/Proxy Links/})
    assert.equal(await proxy.count(),0)
    assert.equal(await page.locator('.topbar-actions > button, .topbar-actions .overflow-wrap > button').count(),2)
    assert.equal(await button('Keep working').count(),0)
    await button('Chat actions').click()
    await button('Keep working').waitFor()
    const backdrop=button('Close chat actions')
    assert.equal(await backdrop.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)')
    await button('Rename chat').waitFor()
    await button('Add link').click()
    await page.getByPlaceholder('Label (optional)').waitFor()
    await button('Chat').click()
    await button('Chat actions').click()
    await button('Start sidecar').click()
    await button('Spawn Sidecar').waitFor()
    await button('Chat').click()
    await button('Settings').click()
    await button('Add proxy or quick link').click()
    const modal=page.getByRole('dialog')
    await modal.getByRole('textbox').fill('Notebook')
    await modal.getByText('OK',{exact:true}).click()
    await modal.getByText('Link URL or proxy path').waitFor()
    await modal.getByRole('textbox').fill('/notes/')
    await modal.getByText('OK',{exact:true}).click()
    await proxy.click()
    assert.equal(await page.locator('.sidebar-links a').getAttribute('href'),'/notes/')
    await button('Remove Notebook').click()
    await modal.getByText('OK',{exact:true}).click()
    await proxy.waitFor({state:'detached'})
    await page.locator('.chat-row[href="#'+b.id+'"]').click()
    await button('Links').waitFor()
    await page.locator('.pill-tabs').getByText(/Sidecar/).waitFor()
    await button('Chat actions').click()
    assert.equal(await button('Add link').count(),0)
    assert.equal(await button('Start sidecar').count(),0)
  })
}
