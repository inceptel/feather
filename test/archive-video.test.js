import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { serveArchivedVideo } from '../server/core/archive-video.js'

test('archived videos use one fetch, preserve ranges and do not accept unrelated paths', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'video-'))
  t.after(() => rm(home, {recursive:true,force:true}))
  await mkdir(path.join(home,'projects'))
  const video = path.join(home,'projects','old cut.mp4')
  const cached = path.join(home,'cached.mp4')
  await writeFile(cached,'0123456789')
  await writeFile(video+'.cold.txt','fixture')
  let calls = 0
  let release
  const ready = new Promise(resolve => { release = resolve })
  const app = express()
  let requests = 0
  app.get('/', (req,res) => {
    if (++requests === 2) release()
    return serveArchivedVideo(req,res,req.query.path,{home}, async () => {
      calls++
      await ready
      return cached
    })
  })
  const server = app.listen(0,'127.0.0.1')
  t.after(() => server.close())
  await once(server,'listening')
  const get = (p,headers={}) => fetch('http://127.0.0.1:'+server.address().port+'/?download=1&path='+encodeURIComponent(p),{headers})
  const [a,b] = await Promise.all([get(video,{Range:'bytes=2-5'}),get(video)])
  assert.equal(a.status,206)
  assert.equal(await a.text(),'2345')
  assert.match(a.headers.get('content-disposition'),/old cut.mp4/)
  assert.equal(await b.text(),'0123456789')
  for (const p of [cached,video+'.cold.txt',video+'missing.mp4']) assert.equal((await get(p)).status,404)
  assert.equal(calls,1)
})
