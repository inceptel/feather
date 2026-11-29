#!/usr/bin/env node
// A fake Feather API for voice tests: three chats; a message to a chat gets a canned reply after 1 s.
// Every send is logged to stdout as JSON, so a test can see what landed where.
import http from 'node:http';
import { randomUUID } from 'node:crypto';
const PORT = Number(process.env.PORT) || 3399;
const now = () => new Date().toISOString();
const chats = [
  { id: '11111111-1111-4111-8111-111111111111', title: 'Boat outboard watch', reply: 'The 2019 Yamaha outboard sold yesterday for $4,000.' },
  { id: '22222222-2222-4222-8222-222222222222', title: 'Alexa replacement', reply: 'I ordered the Echo Hub; it arrives Friday.' },
  { id: '33333333-3333-4333-8333-333333333333', title: 'HOA budget draft', reply: 'The draft budget is up 3 percent. Want me to send it to the board?' },
].map(c => ({ ...c, agent: 'claude', updatedAt: now(), messages: [
  { uuid: randomUUID(), role: 'user', timestamp: now(), content: [{ type: 'text', text: 'Earlier question' }] },
  { uuid: randomUUID(), role: 'assistant', timestamp: now(), content: [{ type: 'text', text: 'Earlier answer from ' + c.title }] }] }));
const view = c => ({ id: c.id, title: c.title, agent: c.agent, updatedAt: c.updatedAt, isActive: true });
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const body = req => new Promise(r => { let b = ''; req.on('data', d => b += d); req.on('end', () => r(b ? JSON.parse(b) : {})); });
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  let m;
  if (u.pathname === '/api/sessions') {
    const id = u.searchParams.get('id'), q = (u.searchParams.get('q') || '').toLowerCase();
    let list = chats.filter(c => !id || c.id === id);
    if (q) list = list.filter(c => q.split(/\s+/).every(w => (c.title + ' ' + c.reply).toLowerCase().includes(w)));
    return json(res, 200, { sessions: list.map(view) });
  }
  if ((m = u.pathname.match(/^\/api\/sessions\/([^/]+)\/(messages|send|interrupt|rename)$/))) {
    const c = chats.find(x => x.id === m[1]);
    if (!c) return json(res, 404, { error: 'no such chat' });
    if (m[2] === 'messages') return json(res, 200, { messages: c.messages.slice(-Number(u.searchParams.get('limit') || 12)) });
    const b = await body(req);
    if (m[2] === 'send') {
      console.log(JSON.stringify({ send: c.title, text: b.text }));
      c.messages.push({ uuid: randomUUID(), role: 'user', timestamp: now(), content: [{ type: 'text', text: b.text }] });
      setTimeout(() => { c.messages.push({ uuid: randomUUID(), role: 'assistant', timestamp: now(), content: [{ type: 'text', text: c.reply }], ...(process.env.FAKE_NO_TURN_END ? {} : { turnEnd: true }) }); c.updatedAt = now(); }, 1000);
    }
    return json(res, 200, {});
  }
  if (u.pathname === '/api/chats' && req.method === 'POST') return json(res, 200, { id: chats[0].id, status: 'ready' });
  json(res, 404, { error: 'not found' });
}).listen(PORT, '127.0.0.1');
