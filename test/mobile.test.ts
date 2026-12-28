import test from 'node:test'
import assert from 'node:assert/strict'
import { bookmarkId } from '../server/harnesses/index.js'
import { mediaOutboxDatabaseName } from '../frontend/src/lib/mediaOutbox.ts'
import { agentName, filterText, genericTitle, localMatch, matchInChat, relevant, titleFor } from '../frontend/src/mobile/library.ts'
import { readRoute, routeHash } from '../frontend/src/mobile/routes.ts'
import {
  blankWorkspace, closeChild, compactWorkspace, destination, fileResource, openChild, parseWorkspace, persistable, tabTree, visit,
} from '../frontend/src/mobile/workspace.ts'

const id = '0b8434f6-fdb2-403a-9c63-c60bf172d25d'
const other = '9a1f737a-9434-457f-8fd3-100bed48535a'
const origin = 'https://feather.example'
const classify = (href: string) => destination(href,'','/home/jane/demo',origin)

test('Only unique aliases resolve and a canonical bookmark always wins', () => {
  const match = { agent: 'codex', externalId: other }
  assert.equal(bookmarkId(other, { [id]: match }), id)
  assert.equal(bookmarkId(other, { [id]: match, [other]: {} }), other)
  assert.equal(bookmarkId(other, { [id]: match, ambiguous: match }), other)
  assert.equal(bookmarkId(other, { [id]: { agent: 'codex', codexUuid: other } }), id)
  assert.equal(bookmarkId(other, { [id]: { agent: 'claude', externalId: other } }), other)
  assert.equal(bookmarkId(null, { [id]: match }), null)
})

test('Outbox namespaces IndexedDB per mount path without mixing installations', () => {
  assert.equal(mediaOutboxDatabaseName('/'), 'feather-media-outbox')
  assert.equal(mediaOutboxDatabaseName('/index.html'), 'feather-media-outbox')
  assert.equal(mediaOutboxDatabaseName('/v3/'), 'feather-media-outbox:%2Fv3')
  assert.equal(mediaOutboxDatabaseName('/separate/'), 'feather-media-outbox:%2Fseparate')
  assert.notEqual(mediaOutboxDatabaseName('/'), mediaOutboxDatabaseName('/v3/'))
})

test('A chat, a file in its own directory, and a web page remain distinct on either mount', () => {
  for (const prefix of ['', '/v3']) {
    assert.equal(classify(origin + prefix + '/#' + id)?.target, id)
    assert.equal(classify(prefix + '/#' + id)?.kind, 'chat')
    assert.equal(classify(prefix + '/api/file?path=%2Ftmp%2Fice%20cream.pdf&v=1')?.target, '/tmp/ice cream.pdf')
    assert.equal(classify(origin + prefix + '/api/page/home/jane/demo/index.html#test')?.fragment,'test')
  }
  for (const path of ['raw','html','media']) {
    assert.equal(classify('/api/files/' + path + '?path=%2Fvar%2Fproject.pdf')?.target,'/var/project.pdf')
  }
  assert.equal(classify('../draft/plan%201.md')?.target, '/home/jane/draft/plan 1.md')
  assert.equal(classify('file:///home/test/intro.py:32')?.line, 32)
  assert.equal(classify('https://elsewhere.example/api/file?path=%2Ftmp')?.kind,'web')
  assert.equal(classify('//example.org/a')?.target,'https://example.org/a')
  assert.equal(classify('/home/jane/demo/alpha.md#summary')?.fragment,'summary')
  for (const bad of ['mailto:test@example.org','javascript:alert(1)','javascript%3aalert(1)','/api/file?path=bad',
    '#summary','data:text/plain,foo','https://user:pass@example.com/','/api/file?path=//foo','blob:data','file://remote/test']) {
    assert.equal(classify(bad),null,bad)
  }
})

test('Reopening deduplicates per chat and closing a parent reparents descendants', () => {
  const start = visit(blankWorkspace(),id,12)
  const a = fileResource('/tmp/report.html')
  const b = fileResource('/tmp/notes.md')
  const c = fileResource('/tmp/plan.pdf')
  const one = openChild(start.groups[0], a, 'tab-first')
  const two = openChild(one.group, b, 'tab-second', one.tab.id)
  const three = openChild(two.group, c, 'tab-third', two.tab.id)
  const repeat = openChild(three.group, a, 'tab-never', three.tab.id)
  assert.equal(repeat.tab.id,one.tab.id)
  assert.deepEqual(repeat.group.tabs.map(t=>t.id),[two.tab.id,three.tab.id,one.tab.id])
  assert.equal(repeat.tab.parent,undefined)
  assert.deepEqual(tabTree(repeat.group.tabs).map(t => t.level),[0,1,2])
  const next = closeChild(three.group,two.tab.id)
  assert.deepEqual(tabTree(next.tabs).map(t => [t.level,t.tab.title]),[[0,'report.html'],[1,'plan.pdf']])
  const different = openChild(visit(start,other,13).groups[0],a,'tab-other')
  assert.notEqual(different.tab.id,one.tab.id)
  assert.equal(tabTree([{...one.tab,parent:'tab-second'},two.tab]).length,2)
})

test('Refresh restores the tree and keeps signed links out of persistent storage', () => {
  const start = visit(blankWorkspace(),id,1)
  const link = classify('https://example.org/report?X-Amz-Signature=private')!
  assert.equal(persistable(link),false)
  const first = openChild(start.groups[0],link,'temporary-tab')
  const child = openChild(first.group,fileResource('/demo/page.pdf'),'child-tab',first.tab.id)
  let ws = { ...start, groups:[child.group] }
  for (let i=0;i<60;i++) ws = visit(ws, 'session-'+i, i+2)
  assert.equal(ws.groups.length,13)
  assert.equal(ws.recent.length,40)
  const json = JSON.stringify(compactWorkspace(ws))
  assert.ok(!json.includes('private'))
  const saved = parseWorkspace(json)
  const tab = saved.groups.find(g => g.id === id)!.tabs[0]
  assert.equal(tab.title,'page.pdf')
  assert.equal(tab.parent,undefined)
  assert.deepEqual(parseWorkspace('{"groups":[{"id":"invalid","tabs":[]}]}'),blankWorkspace())
  assert.equal(parseWorkspace(JSON.stringify({ groups: [{id,tabs:[{...tab,kind:'web',target:'javascript:abc'}]}] })).groups[0].tabs.length,0)
})

test('A route only discloses opaque IDs and the chat hash works on both layouts', () => {
  for (const hash of ['#chats','#inbox','#more','#usage','#'+id,'#'+id+'/read/'+other,'#'+id+'/terminal','#'+id+'/files']) {
    assert.equal(routeHash(readRoute(hash)),hash)
  }
  assert.equal(readRoute('#tabs').home,'chats')
  assert.deepEqual(readRoute('#'+id+'/tabs'),{sid:id,page:'chat'})
  assert.equal(readRoute('#bad/../../files').home,'chats')
  assert.equal(readRoute('#'+id+'/read/invalid').page,'chat')
})

test('The project list can suppress setup titles without hiding exact search, pins or live sessions', () => {
  const s = { id, title:'# AGENTS.md instructions', agent:'codex', cwd:'/tmp/études', hasTmux:false,
    hasFrontPage:false, isActive:false, updatedAt:'', autopilot:null }
  assert.equal(genericTitle(s.title),true)
  assert.equal(relevant(s),false)
  assert.equal(relevant({ ...s, hasTmux:true }),true)
  assert.equal(titleFor(s),'études · '+id.slice(0,8))
  assert.equal(agentName(s.agent),'Codex')
  assert.equal(filterText('ÉTUDES · one'),'etudes one')
  assert.ok(localMatch(s,['etudes','plan'],['First plan.pdf']))
  assert.ok(!localMatch(s,['etudes','more'],['First plan.pdf']))
  assert.deepEqual(matchInChat([{uuid:id,role:'assistant',content:[{type:'tool_result',content:'secret'}]}],'secret'),[])
})
