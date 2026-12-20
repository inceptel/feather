// Voice page client. Two engines, chosen by the server (api/config):
// - live: GPT-Live. The server makes the call (api/live). GPT-Live hands requests off; the page sends
//   each hand-off to api/delegate, where the brain runs the tools, and hands the answer back.
// - realtime: OpenAI Realtime with function tools (the fallback). Tool calls go to api/tool.
// Either way every spoken turn is saved on the server (api/memory), so a new call keeps context.
const PAGE_ID = Math.random().toString(36).slice(2, 10); // this page, so a call started elsewhere can end ours
const $ = id => document.getElementById(id);
const log = $('log'), talk = $('talk'), statusEl = $('status'), poolEl = $('pool'), hint = $('hint'), tasksEl = $('tasks');

let pc = null, dc = null, micStream = null, audioCtx = null, levelTimer = null, wakeLock = null;
let responding = false, muted = false, speakerOff = false;
let engine = null;                   // 'live' or 'realtime' for the call that is up
let cfg = { engine: 'live' };
const cfgReady = fetch('api/config').then(r => r.json()).then(c => { cfg = c; if (c.picked !== undefined) setPicked(c.picked, { tell: false, local: true }); }).catch(() => {});
// After a refresh, show the saved conversation so the page picks up where it left off.
fetch('api/history?n=40').then(r => r.json()).then(h => {
  if (!h.entries?.length || log.querySelector('.msg:not(#empty)')) return;
  $('empty')?.remove();
  const first = log.firstChild;
  for (const e of h.entries) {
    const pg = e.role === 'event' && e.text.match(/^Page shown: "([^"]*)" \[[^\]]*\]\(([^)]+)\)/);
    const el = pg ? addPage(pg[1], fileUrl(pg[2])) : e.role === 'user' ? addMsg('you', e.text) : e.role === 'assistant' ? addMsg('ai', e.text) : addMsg('fx', e.text.replace(/^Reply from the chat "[^"]*": /, ''), { who: (e.text.match(/^Reply from the chat "([^"]*)"/) || [])[1] || 'Feather' });
    el.classList.add('earlier');
    if (first) log.insertBefore(el, first);
  }
  const sep = addMsg('sys', 'earlier conversation above'); sep.classList.add('earlier');
  if (first) log.insertBefore(sep, first);
  scroll();
}).catch(() => {});
// ---------- voice choice ----------
// One menu; the choice is kept per engine in this browser. Changing it during a call reconnects
// at once with the new voice (the saved conversation carries over).
const voiceSel = $('voiceSel');
const voiceKey = eng => 'voice.' + eng;
function chosenVoice(eng) { try { return localStorage.getItem(voiceKey(eng)) || cfg.default_voice?.[eng]; } catch { return cfg.default_voice?.[eng]; } }
function fillVoices() {
  const eng = engine || cfg.engine || 'live', list = cfg.voices?.[eng] || [];
  voiceSel.replaceChildren(...list.map(([n, kind]) => { const o = document.createElement('option'); o.value = n; o.textContent = `${n[0].toUpperCase() + n.slice(1)} · ${kind}`; return o; }));
  voiceSel.value = chosenVoice(eng) || list[0]?.[0] || '';
  voiceSel.hidden = !list.length;
}
cfgReady.then(fillVoices);
voiceSel.onchange = () => {
  const eng = engine || cfg.engine || 'live';
  try { localStorage.setItem(voiceKey(eng), voiceSel.value); } catch {}
  if (pc) { addMsg('sys', 'switching voice to ' + voiceSel.value); userEnded = false; stop(); start(); }
  else prefetchKey();
};
const pendingReports = [];           // results waiting for the voice model to be free
const partial = { you: new Map(), ai: new Map() }; // item_id -> element
const tasks = new Map();             // id -> latest task view from the server

function setStatus(text, cls = '') { statusEl.textContent = text; statusEl.className = 'pill ' + cls; }
function scroll() { log.scrollTop = log.scrollHeight; }
let atEnd = true;                    // he is reading the newest message, not scrolled back
log.addEventListener('scroll', () => { atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40; });

// Links in a reply open in a new tab: [label](target), web addresses, and file paths. A file opens
// through api/view (Markdown shown as a page, HTML live). An image (by file type, or ![alt](target))
// shows in the log; a tap opens it full size. If it does not load, the plain link stays.
const fileUrl = p => 'api/view?path=' + encodeURIComponent(p);
const LINK_RE = /(!?)\[([^\]\n]*)\]\(<?([^)\s>]+)>?\)|(https?:\/\/[^\s)<>\]]+)|((?:~|\/home)\/[^\s)<>\]`'"]+\.[A-Za-z0-9]{1,8})\b/g;
const IMAGE_RE = /\.(png|jpe?g|gif|webp|svg)([?#].*)?$/i;
function appendFormattedText(frag, text) {
  const MD_RE = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\*([^*\n]+)\*/g;
  let pos = 0, mm;
  while ((mm = MD_RE.exec(text))) {
    if (mm.index > pos) frag.append(text.slice(pos, mm.index));
    pos = mm.index + mm[0].length;
    if (mm[1] !== undefined) { const s = document.createElement('strong'); s.textContent = mm[1]; frag.append(s); }
    else if (mm[2] !== undefined) { const c = document.createElement('code'); c.textContent = mm[2]; frag.append(c); }
    else if (mm[3] !== undefined) { const e = document.createElement('em'); e.textContent = mm[3]; frag.append(e); }
  }
  if (pos < text.length) frag.append(text.slice(pos));
}

function linkified(text) {
  const frag = document.createDocumentFragment();
  let at = 0, m;
  LINK_RE.lastIndex = 0;
  while ((m = LINK_RE.exec(text))) {
    appendFormattedText(frag, text.slice(at, m.index)); at = m.index + m[0].length;
    const target = m[3] || m[4] || m[5];
    const label = m[2] || (m[4] && !IMAGE_RE.test(m[4]) ? m[4] : target.split(/[?#]/)[0].split('/').pop() || target);
    const a = document.createElement('a');
    a.target = '_blank'; a.rel = 'noopener';
    a.href = /^https?:/.test(target) ? target : fileUrl(target.replace(/^~/, cfg?.home || '/home/user'));
    if (m[1] || IMAGE_RE.test(target)) {
      const img = document.createElement('img');
      img.alt = label; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
      // Keep the newest message in view when the picture arrives and makes the log taller.
      img.onload = () => { if (atEnd) scroll(); };
      img.onerror = () => { a.classList.remove('img'); a.textContent = label; };
      img.src = a.href;
      a.className = 'img'; a.append(img);
    } else a.textContent = label;
    frag.append(a);
  }
  appendFormattedText(frag, text.slice(at));
  return frag;
}
function addPage(title, url) {
  const el = addMsg('page', '');
  const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener';
  a.textContent = '📄 ' + title; el.append(a);
  return el;
}

function addMsg(kind, text, opts = {}) {
  $('empty')?.remove();
  const el = document.createElement('div');
  el.className = 'msg ' + kind + (opts.partial ? ' partial' : '');
  if (kind === 'fx') {
    const who = document.createElement('div'); who.className = 'who'; who.textContent = opts.who || 'Feather';
    el.append(who, linkified(text));
  } else if (kind === 'ai' && !opts.partial) el.append(linkified(text));
  else el.textContent = text;
  log.append(el); scroll();
  return el;
}

// ---------- debug ----------
// Tool calls are always recorded; the Debug button shows them in the log. Each one is also
// appended to the server's toolcalls.jsonl so wrong calls can be reviewed later.

let lastHeard = '';                  // the user's latest words, to pair with the calls they caused
function dbg(title, data, bad = false) {
  const el = addMsg('dbg', '');
  if (bad) el.classList.add('bad');
  const b = document.createElement('b'); b.textContent = title; el.append(b);
  if (data !== undefined) { const pre = document.createElement('pre'); pre.textContent = typeof data === 'string' ? data : JSON.stringify(data, null, 1); el.append(pre); }
  return el;
}
function logCall(entry) { fetch('api/debug/log', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(entry) }).catch(() => {}); }

function setDebug(on) {
  document.body.classList.toggle('debug', on);
  $('debugBtn').classList.toggle('on', on);
  try { localStorage.setItem('voiceDebug', on ? '1' : ''); } catch {}
  if (on) scroll();
}
try { setDebug(!!localStorage.getItem('voiceDebug')); } catch {}
$('debugBtn').onclick = () => setDebug(!document.body.classList.contains('debug'));

$('toolsBtn').onclick = async () => {
  const body = $('toolsBody'); $('toolsDlg').showModal();
  try {
    const d = await (await fetch('api/debug')).json();
    body.replaceChildren();
    const add = (tag, text) => { const e = document.createElement(tag); e.textContent = text; body.append(e); return e; };
    add('p', `${d.model} · voice ${d.voice} · workers ${d.agent}`);
    for (const t of d.tools) {
      add('h3', t.name);
      add('p', t.description);
      const props = Object.entries(t.parameters?.properties || {});
      if (props.length) {
        const ul = add('ul', '');
        for (const [k, v] of props) {
          const li = document.createElement('li'); const c = document.createElement('code');
          c.textContent = k + (t.parameters.required?.includes(k) ? '' : '?'); li.append(c, ` (${v.type}) ${v.description || ''}`); ul.append(li);
        }
      }
    }
    add('h3', 'instructions');
    add('pre', d.instructions);
  } catch (e) { body.textContent = 'Could not load: ' + e.message; }
};
$('toolsClose').onclick = () => $('toolsDlg').close();

// ---------- server events (Feather tasks) ----------

function renderPool(p) {
  if (!p.ready) { poolEl.textContent = 'Feather starting'; poolEl.className = 'pill bad'; return; }
  const running = [...tasks.values()].filter(t => t.status === 'running').length;
  const queued = [...tasks.values()].filter(t => t.status === 'queued').length;
  if (running || queued) { poolEl.textContent = `Feather ${running} working${queued ? ` · ${queued} queued` : ''}`; poolEl.className = 'pill busy'; }
  else { poolEl.textContent = 'Feather ready'; poolEl.className = 'pill live'; }
}
let lastPool = { ready: 0 };

function card(t) {
  let el = $('task-' + t.id);
  if (!el) {
    el = document.createElement('div'); el.className = 'task'; el.id = 'task-' + t.id;
    el.innerHTML = '<div class="head"><span class="dot"></span><span class="num"></span><span class="req"></span><span class="secs"></span><button class="stop">Stop</button></div><div class="body"><div class="tools"></div><div class="text"></div></div>';
    el.querySelector('.head').onclick = e => { if (!e.target.classList.contains('stop')) el.classList.toggle('open'); };
    el.querySelector('.stop').onclick = () => post('api/stop', { task_id: t.id }).catch(err => addMsg('sys', err.message));
    tasksEl.append(el);
  }
  el.classList.toggle('queued', t.status === 'queued');
  el.querySelector('.num').textContent = '#' + t.id;
  el.querySelector('.req').textContent = t.request;
  if (t.chat && !el.querySelector('.open-chat')) {
    const a = document.createElement('a'); a.className = 'open-chat'; a.textContent = 'Open chat'; a.target = '_blank';
    a.href = '/#' + encodeURIComponent(t.chat); el.querySelector('.body').prepend(a);
  }
  return el;
}

function upsert(t) {
  tasks.set(t.id, { ...(tasks.get(t.id) || {}), ...t });
  const cur = tasks.get(t.id);
  if (cur.status === 'running' || cur.status === 'queued') {
    const el = card(cur);
    if (t.tools) el.querySelector('.tools').replaceChildren(...t.tools.map(x => { const d = document.createElement('div'); d.textContent = '› ' + x; return d; }));
    if (t.text != null) el.querySelector('.text').textContent = t.text;
    if (cur.status === 'running') cur.since = Date.now() - (cur.seconds || 0) * 1000;
  } else $('task-' + t.id)?.remove();
  renderPool(lastPool);
}

setInterval(() => {
  for (const t of tasks.values()) if (t.status === 'running' && t.since) {
    const el = $('task-' + t.id); if (el) el.querySelector('.secs').textContent = Math.round((Date.now() - t.since) / 1000) + 's';
  }
}, 1000);

function connectEvents() {
  const es = new EventSource('api/events');
  es.onmessage = e => {
    const ev = JSON.parse(e.data);
    switch (ev.type) {
      case 'hello':
        tasksEl.innerHTML = ''; tasks.clear();
        lastPool = ev; (ev.tasks || []).forEach(upsert); renderPool(ev);
        if (ev.picked !== undefined) setPicked(ev.picked, { tell: false, local: true });
        break;
      case 'picked': setPicked(ev.picked, { local: true }); break;
      // One call at a time: a call started on another page or device ends this one. It stays off
      // until he comes back to this page.
      case 'page': addPage(ev.title, ev.url); break;
      case 'call_started': if (ev.page !== PAGE_ID && pc) { addMsg('sys', 'call moved to another page'); userEnded = true; stop(); } break;
      case 'workers': lastPool = ev; renderPool(ev); break;
      case 'task_queued': case 'task_start': upsert(ev); break;
      case 'task_text_reset': { const el = $('task-' + ev.id); if (el) el.querySelector('.text').textContent = ''; break; }
      case 'task_delta': { const el = $('task-' + ev.id); if (el) el.querySelector('.text').textContent += ev.delta; break; }
      case 'task_tool': {
        const el = $('task-' + ev.id); if (!el) break;
        const d = document.createElement('div'); d.textContent = '› ' + ev.label; el.querySelector('.tools').append(d); break;
      }
      case 'task_note': addMsg('sys', `#${ev.id}: ${ev.text}`); break;
      case 'task_done':
        upsert(ev);
        addMsg('fx', ev.report || (ev.status === 'stopped' ? '(stopped)' : '(no reply)'), { who: `Feather #${ev.id} · ${ev.seconds}s${ev.tools?.length ? ` · ${ev.tools.length} tools` : ''}` });
        reportToVoice(ev);
        break;
    }
  };
  es.onerror = () => { poolEl.textContent = 'Feather …'; poolEl.className = 'pill'; };
}

function reportToVoice(t) {
  if (!dc || dc.readyState !== 'open') return;
  if (engine === 'live') {
    const who = t.kind === 'chat' ? `Reply from the chat "${t.chatTitle || 'chat'}"` : `Result of the Feather job (${t.request.slice(0, 120)})`;
    const body = t.status === 'error' ? `It failed: ${(t.error?.message || t.report || '').slice(0, 300)}` : (t.report || (t.status === 'stopped' ? 'Stopped before finishing.' : 'Done, no text.'));
    return liveContext(`${who}: ${body.slice(0, 2500)}`, 'speakable');
  }
  const open = [...tasks.values()].filter(x => x.status === 'running' || x.status === 'queued').length;
  const what = t.kind === 'chat' ? `reply from his chat, after he sent ${t.request.slice(0, 200)}` : `task: ${t.request.slice(0, 200)}`;
  const which = open ? ` ${open} other task(s) still open, so say which one this is.` : ' Do not mention the task number.';
  if (t.status === 'error') {
    const why = t.error?.code === 'refused' ? 'The model refused it.' : `It failed (${t.error?.code || 'backend'}).`;
    pendingReports.push(`Feather #${t.id} FAILED (${what}). ${why} Detail: ${(t.error?.message || t.report || '').slice(0, 400)}\n\nTell him in one short sentence that it did not work. Do not present it as a result.${which}`);
  } else {
    const body = t.status === 'stopped' ? (t.report || 'Stopped before finishing.') : (t.report || 'Done, no text.');
    pendingReports.push(`Feather #${t.id} ${t.status === 'stopped' ? 'stopped' : 'done'} (${what}). Result:\n${body.slice(0, 4000)}\n\n${t.kind === 'chat' ? 'Say the gist in one or two sentences. If it asks him something, ask him that.' : 'Say the gist in one sentence.'}${which}`);
  }
  flushReports();
}

function flushReports() {
  if (responding || !pendingReports.length || !dc || dc.readyState !== 'open') return;
  const text = pendingReports.splice(0).join('\n\n---\n\n');
  rt({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text }] } });
  rt({ type: 'response.create' });
}

// ---------- picked chat ----------
// The chat the voice talks to. Picked by tap (or by voice via pick_chat); message_chat and read_chat
// use it when no chat is named. The last few picks stay as one-tap chips.

let picked = null, recentPicks = [];
try { picked = JSON.parse(localStorage.getItem('voicePicked') || 'null'); recentPicks = JSON.parse(localStorage.getItem('voicePicks') || '[]'); } catch {}
const pickedNote = () => picked ? `Picked chat: "${picked.title}" (chat ${picked.id.slice(0, 8)}). Message_chat and read_chat go there unless he names another chat.` : 'No chat is picked now. Ask which chat if he does not name one.';

// local: the change came from the server, so do not post it back.
function setPicked(c, { tell = true, local = false } = {}) {
  const same = picked?.id === c?.id;
  picked = c ? { id: c.id, title: c.title } : null;
  if (!same && !local) post('api/pick', picked || {}).catch(() => {});
  if (picked) recentPicks = [picked, ...recentPicks.filter(x => x.id !== picked.id)].slice(0, 4);
  try { localStorage.setItem('voicePicked', JSON.stringify(picked)); localStorage.setItem('voicePicks', JSON.stringify(recentPicks)); } catch {}
  renderPicked();
  if (!same && tell && dc?.readyState === 'open') {
    if (engine === 'live') liveContext(pickedNote(), 'commentary');
    else rt({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: pickedNote() }] } });
  }
  if (!same && c && dc?.readyState === 'open') addMsg('sys', 'talking to ' + picked.title);
}

function renderPicked() {
  const btn = $('pickBtn');
  btn.classList.toggle('none', !picked);
  btn.querySelector('.name').textContent = picked ? picked.title : 'no chat · tap to pick';
  $('unpick').hidden = !picked;
  $('recentPicks').replaceChildren(...recentPicks.filter(x => x.id !== picked?.id).slice(0, 3).map(x => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.textContent = x.title; b.title = 'Talk to ' + x.title;
    b.onclick = () => setPicked(x);
    return b;
  }));
}

const ago = m => m == null ? '' : m < 1 ? 'now' : m < 60 ? m + 'm' : m < 1440 ? Math.round(m / 60) + 'h' : Math.round(m / 1440) + 'd';
let chatSeq = 0;
async function loadChats(q) {
  const list = $('chatList'), seq = ++chatSeq;
  if (!list.children.length || q) list.replaceChildren(Object.assign(document.createElement('div'), { className: 'note', textContent: q ? 'Searching…' : 'Loading…' }));
  let chats;
  try { const r = await fetch('api/chats?q=' + encodeURIComponent(q)); chats = (await r.json()).chats; if (!r.ok || !chats) throw new Error(); }
  catch { if (seq === chatSeq) list.replaceChildren(Object.assign(document.createElement('div'), { className: 'note', textContent: 'Could not load chats.' })); return; }
  if (seq !== chatSeq) return; // a newer search won
  if (!chats.length) { list.replaceChildren(Object.assign(document.createElement('div'), { className: 'note', textContent: `No chat matches "${q}".` })); return; }
  list.replaceChildren(...chats.map(c => {
    const b = document.createElement('button'); b.type = 'button';
    b.className = 'row' + (c.live ? ' live' : '') + (c.id === picked?.id ? ' cur' : '');
    const dot = document.createElement('span'); dot.className = 'live-dot'; dot.title = 'open now';
    const t = document.createElement('span'); t.className = 't'; t.textContent = c.title;
    const a = document.createElement('span'); a.className = 'ago'; a.textContent = ago(c.minutes_since_activity);
    b.append(dot, t, a);
    b.onclick = () => { setPicked(c); $('chatDlg').close(); };
    return b;
  }));
}

let chatTimer = null;
$('pickBtn').onclick = () => { $('chatQ').value = ''; $('chatDlg').showModal(); loadChats(''); };
$('chatQ').oninput = () => { clearTimeout(chatTimer); chatTimer = setTimeout(() => loadChats($('chatQ').value.trim()), 250); };
$('chatClose').onclick = () => $('chatDlg').close();
$('chatDlg').onclick = e => { if (e.target === $('chatDlg')) $('chatDlg').close(); };
$('unpick').onclick = () => setPicked(null);
renderPicked();

// ---------- tools ----------

async function post(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof j.error === 'string' ? j.error : j.error?.message || j.say || r.statusText);
  return j;
}

// All tools run on the server (POST api/tool). The result is typed: { ok, say, ... } or { ok: false, say, error: { code, ... } }.
// The call id lets the server treat a retried call as the same operation.
async function runTool(name, args, callId) {
  try {
    const r = await post('api/tool', { name, args, call_id: callId, picked: picked?.id });
    if (name === 'pick_chat' && r.ok && r.picked) setPicked(r.picked, { tell: false });
    return r;
  }
  catch (e) { return { ok: false, say: 'The voice server did not answer.', error: { code: 'backend', message: e.message, retryable: true } }; }
}

async function handleFunctionCalls(output) {
  const calls = (output || []).filter(o => o.type === 'function_call');
  if (!calls.length) return false;
  // Parallel calls in one response all start at once.
  const results = await Promise.all(calls.map(async c => {
    let args = {};
    try { args = JSON.parse(c.arguments || '{}'); } catch {}
    const t0 = performance.now();
    const result = await runTool(c.name, args, c.call_id);
    const ms = Math.round(performance.now() - t0);
    dbg(`⚙ ${c.name} · ${ms} ms${calls.length > 1 ? ` · 1 of ${calls.length}` : ''}`, `args   ${JSON.stringify(args)}\nresult ${JSON.stringify(result).slice(0, 1500)}`, result?.ok === false);
    logCall({ heard: lastHeard, tool: c.name, args, result, ms, parallel: calls.length });
    return result;
  }));
  calls.forEach((c, i) => rt({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: c.call_id, output: JSON.stringify(results[i]) } }));
  // If it already said its "On it" while starting or stopping tasks, don't make it speak twice.
  const spoke = output.some(o => o.type === 'message' && o.content?.some(c => c.transcript || c.text));
  if (spoke && results.every(r => r?.ok !== false) && calls.every(c => !['feather_status', 'find_chat', 'read_chat', 'create_chat', 'waiting_chats'].includes(c.name))) return false;
  rt({ type: 'response.create' });
  return true;
}

// ---------- realtime ----------

function rt(ev) { if (dc?.readyState === 'open') dc.send(JSON.stringify(ev)); }

function onRealtime(ev) {
  switch (ev.type) {
    case 'session.created': setStatus('live', 'live'); break;
    case 'input_audio_buffer.speech_started': {
      // Hold the user's place now: the transcript comes later, often after the reply has started.
      setStatus('listening', 'live'); if (callStats) callStats.speech++;
      if (ev.item_id && !partial.you.has(ev.item_id)) {
        const el = addMsg('you', '…', { partial: true }); el.dataset.empty = '1';
        partial.you.set(ev.item_id, el);
      }
      break;
    }
    case 'input_audio_buffer.speech_stopped': setStatus('thinking', 'live'); if (early?.streaming) handOver(); break;
    case 'conversation.item.input_audio_transcription.delta': {
      let el = partial.you.get(ev.item_id);
      if (!el) { el = addMsg('you', '', { partial: true }); partial.you.set(ev.item_id, el); }
      if (el.dataset.empty) { el.textContent = ''; delete el.dataset.empty; }
      el.textContent += ev.delta; break;
    }
    case 'conversation.item.input_audio_transcription.completed': {
      let el = partial.you.get(ev.item_id);
      const t = (ev.transcript || '').trim();
      if (!el && t) el = addMsg('you', t);
      if (el) { if (t) el.textContent = t; else el.remove(); el.classList.remove('partial'); }
      if (t) { lastHeard = t; logCall({ heard: t }); remember('user', t, ev.item_id); if (callStats) callStats.heard++; }
      partial.you.delete(ev.item_id); break;
    }
    case 'conversation.item.input_audio_transcription.failed':
      partial.you.get(ev.item_id)?.remove(); partial.you.delete(ev.item_id); break;
    case 'response.created': responding = true; break;
    case 'response.output_audio_transcript.delta': case 'response.output_text.delta': {
      let el = partial.ai.get(ev.item_id);
      if (!el) { el = addMsg('ai', '', { partial: true }); partial.ai.set(ev.item_id, el); }
      el.textContent += ev.delta; scroll(); setStatus('speaking', 'live'); break;
    }
    case 'response.output_audio_transcript.done': case 'response.output_text.done': {
      const el = partial.ai.get(ev.item_id);
      if (el) { el.classList.remove('partial'); el.replaceChildren(linkified(ev.transcript || ev.text || el.textContent)); }
      remember('assistant', ev.transcript || ev.text || el?.textContent, ev.item_id);
      partial.ai.delete(ev.item_id); break;
    }
    case 'response.done': {
      responding = false;
      setStatus('live', 'live');
      const r = ev.response || {};
      if (r.status === 'failed') addMsg('sys', 'voice error: ' + JSON.stringify(r.status_details?.error || r.status_details));
      else if (r.status !== 'completed') dbg(`response ${r.status}`, r.status_details?.reason || r.status_details);
      if (!(r.output || []).some(o => o.type === 'function_call') && r.status === 'completed') dbg('no tool call');
      handleFunctionCalls(r.output).then(called => { if (!called) flushReports(); });
      break;
    }
    case 'error':
      addMsg('sys', 'voice error: ' + (ev.error?.message || JSON.stringify(ev.error)));
      break;
  }
}

function remember(role, text, key) {
  text = String(text || '').trim();
  if (text) post('api/memory', { role, text, key }).catch(() => {});
}

// ---------- GPT-Live ----------
// Events: turn.created / turn.delta / turn.done carry both sides' words (turn.role).
// delegation.created is a hand-off; the answer goes back as delegation.context.append.
// session.context.append adds context outside a hand-off (chat replies, picked-chat notes).
// Each append is at most 500 bytes, so long text is sent in pieces.

const turns = new Map();             // turn id -> { role, text, el }

function chunks(text, max = 480) {
  const out = []; let cur = '', n = 0;
  for (const ch of text) {
    const b = new TextEncoder().encode(ch).length;
    if (n + b > max) { out.push(cur); cur = ''; n = 0; }
    cur += ch; n += b;
  }
  if (cur) out.push(cur);
  return out;
}
function liveContext(text, channel = 'speakable') {
  for (const c of chunks(text)) rt({ type: 'session.context.append', channel, content: [{ type: 'input_text', text: c }] });
}
function liveAnswer(itemId, text, channel = 'speakable') {
  for (const c of chunks(text)) rt({ type: 'delegation.context.append', delegation_item_id: itemId, channel, content: [{ type: 'input_text', text: c }] });
}

function onTurn(turn, delta) {
  let t = turns.get(turn.id);
  if (!t) {
    t = { role: turn.role, text: '', el: addMsg(turn.role === 'user' ? 'you' : 'ai', '', { partial: true }) };
    turns.set(turn.id, t);
    if (turn.role === 'user') { setStatus('listening', 'live'); if (callStats) callStats.speech++; } else setStatus('speaking', 'live');
  }
  t.text = delta != null ? t.text + delta : (turn.transcript ?? t.text);
  t.el.textContent = t.text.trim(); scroll();
  return t;
}

function onLive(ev) {
  switch (ev.type) {
    case 'session.started': setStatus('live', 'live'); break;
    case 'turn.created': onTurn(ev.turn); break;
    case 'turn.delta': { const t = turns.get(ev.turn_id); if (t) onTurn({ id: ev.turn_id }, ev.delta); break; }
    case 'turn.done': {
      const t = onTurn(ev.turn);
      t.el.classList.remove('partial');
      const text = t.text.trim();
      if (!text) t.el.remove();
      else {
        if (ev.turn.role !== 'user') t.el.replaceChildren(linkified(text));
        remember(ev.turn.role === 'user' ? 'user' : 'assistant', text, ev.turn.id);
        if (ev.turn.role === 'user') { lastHeard = text; logCall({ heard: text }); if (callStats) callStats.heard++; }
      }
      setStatus('live', 'live');
      break;
    }
    case 'delegation.created': handOff(ev.item); break;
    case 'session.usage.updated':
      if (ev.usage_limit?.status) dbg('usage limit', ev.usage_limit, true);
      break;
    case 'error': addMsg('sys', 'voice error: ' + (ev.error?.message || JSON.stringify(ev.error || ev))); break;
  }
}

async function handOff(item) {
  if (item?.target && item.target !== 'client') return;
  const text = (item.content || []).map(c => c.text || '').join(' ').trim();
  const heard = turns.get(item.user_bidi_turn_id)?.text.trim() || lastHeard;
  setStatus('working', 'live');
  const t0 = performance.now();
  let r;
  try { r = await post('api/delegate', { id: item.id, text, heard }); }
  catch (e) { r = { say: 'The voice server did not answer, so nothing was done.', error: e.message, calls: [] }; }
  const ms = Math.round(performance.now() - t0);
  for (const c of r.calls || []) {
    if (c.tool === 'pick_chat' && c.result?.ok && c.result.picked) setPicked(c.result.picked, { tell: false, local: true });
    logCall({ heard, handoff: text, tool: c.tool, args: c.args, result: c.result, ms });
  }
  dbg(`⇢ hand-off · ${ms} ms · ${(r.calls || []).map(c => c.tool).join(', ') || 'no tool'}`,
    `handoff ${text}\nheard   ${heard}\n${(r.calls || []).map(c => `${c.tool} ${JSON.stringify(c.args)}\n  → ${JSON.stringify(c.result).slice(0, 600)}`).join('\n')}\nsay     ${r.say}${r.error ? `\nerror   ${r.error}` : ''}`,
    !!r.error || (r.calls || []).some(c => c.result?.ok === false));
  if (!r.calls?.length && !r.error) logCall({ heard, handoff: text, say: r.say, ms });
  liveAnswer(item.id, r.say || 'Done.');
}

async function connectLive() {
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  const r = await post('api/live', { sdp: offer.sdp, voice: chosenVoice('live'), page: PAGE_ID });
  await pc.setRemoteDescription({ type: 'answer', sdp: r.sdp });
  return r;
}

let lastKey = null;
async function connectRealtime() {
  const key = lastKey = await getKey();
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  const r = await fetch('https://api.openai.com/v1/realtime/calls', {
    method: 'POST', body: offer.sdp, headers: { Authorization: `Bearer ${key.value}`, 'Content-Type': 'application/sdp' },
  });
  if (!r.ok) throw new Error('OpenAI said ' + r.status + ': ' + (await r.text()).slice(0, 200));
  await pc.setRemoteDescription({ type: 'answer', sdp: await r.text() });
  return key;
}

function makePeer(eng, audioEl) {
  engine = eng;
  pc = new RTCPeerConnection();
  pc.ontrack = e => { audioEl.srcObject = e.streams[0]; audioEl.muted = speakerOff; audioEl.play().catch(needTap); };
  // 'disconnected' is often a short network blip that heals by itself: wait it out before ending the call.
  const me = pc;
  let blip = null;
  pc.onconnectionstatechange = () => {
    if (pc !== me) return;
    const st = me.connectionState;
    if (st === 'connected') { clearTimeout(blip); blip = null; return; }
    if (st === 'disconnected' && !blip) blip = setTimeout(() => { if (pc === me && me.connectionState !== 'connected') endAndRetry('lost'); }, 8000);
    if (st === 'failed' || st === 'closed') endAndRetry(st);
  };
  function endAndRetry(why) { clearTimeout(blip); addMsg('sys', 'call dropped (' + why + '), reconnecting'); stop(); autoConnect(1500); }
  // The call's audio sender starts with no track; the mic goes on it after the early audio is sent,
  // so nothing is heard twice. (A cloned, disabled track stayed silent on iPhone.)
  sender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
  callStats = { speech: 0, heard: 0, engine: eng };
  dc = pc.createDataChannel('oai-events');
  dc.onmessage = e => (engine === 'live' ? onLive : onRealtime)(JSON.parse(e.data));
  dc.onopen = async () => {
    if (engine === 'live') return flushEarly(); // the server already gave GPT-Live the saved conversation
    // Realtime: give the new call the saved conversation and the picked chat.
    const key = lastKey;
    if (key?.context) rt({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: 'This call continues an earlier conversation on this voice line:\n' + key.context.slice(-12000) }] } });
    if (picked) rt({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: pickedNote() }] } });
    flushEarly();
  };
}
function closePeer() { try { dc?.close(); } catch {} try { pc?.close(); } catch {} pc = dc = sender = null; }

async function start() {
  talk.classList.add('connecting'); talk.textContent = '…'; setStatus('connecting');
  const audioEl = $('remote');
  audioEl.play().catch(() => {}); // unlock playback inside the tap (iOS)
  try { audioCtx = new AudioContext(); audioCtx.resume().catch(() => {}); } catch {} // made inside the tap so iOS lets it run
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    // iOS can suspend the context when the mic turns on; wake it again or nothing is recorded.
    if (audioCtx && audioCtx.state !== 'running') await Promise.race([audioCtx.resume().catch(() => {}), new Promise(r => setTimeout(r, 300))]);
    meter(); earlyRecord(); // you can talk from the tap: words said while connecting are sent once the call is up
    tapAt = performance.now();
    await cfgReady;
    let info;
    // GPT-Live first (unless the server says realtime); if it will not connect, fall back to Realtime.
    if (cfg.engine === 'live') {
      try { makePeer('live', audioEl); info = await connectLive(); }
      catch (e) { addMsg('sys', 'GPT-Live did not connect, using Realtime: ' + e.message); closePeer(); }
    }
    if (!info) { makePeer('realtime', audioEl); info = await connectRealtime(); }
    fillVoices(); failures = 0;
    talk.classList.remove('connecting'); talk.classList.add('on'); talk.textContent = 'Live'; talk.title = 'Call is live'; talk.setAttribute('aria-disabled', 'true');
    $('mute').disabled = false; $('speaker').disabled = false; $('endCall').hidden = false; applyMic();
    hint.textContent = `${info.model}${engine === 'live' ? ` · brain ${cfg.brain}` : ''} via ${info.source === 'codex' ? 'Codex login' : 'API key'} · speak any time, interrupt freely`;
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
  } catch (e) {
    addMsg('sys', 'could not start: ' + e.message);
    const micErr = /device|permission|notfound|notallowed|audio/i.test(String(e?.name || '') + ' ' + String(e?.message || ''));
    stop({ status: micErr ? 'mic unavailable' : 'start failed', statusCls: 'bad' });
    failures++;
    if (failures < 3 && !micErr) autoConnect(3000 * failures);
  }
}

function stop(opts = {}) {
  clearInterval(levelTimer); levelTimer = null;
  try { dc?.close(); } catch {} try { pc?.close(); } catch {}
  micStream?.getTracks().forEach(t => t.stop());
  try { audioCtx?.close(); } catch {}
  try { wakeLock?.release(); } catch {}
  if (callStats) logCall({ call_end: callStats }); callStats = null;
  early?.node.disconnect(); early = null;
  pc = dc = micStream = audioCtx = wakeLock = sender = null; engine = null; turns.clear();
  prefetchKey();
  responding = false; muted = false; speakerOff = false;
  talk.classList.remove('on', 'connecting'); talk.textContent = 'Talk'; talk.title = ''; talk.removeAttribute('aria-disabled'); talk.style.removeProperty('--lvl');
  renderMute(); renderSpeaker(); applySpeaker();
  $('mute').disabled = true; $('speaker').disabled = true; $('endCall').hidden = true;
  setStatus(opts.status || 'ready', opts.statusCls || ''); hint.textContent = '';
}

function meter() {
  try {
    audioCtx ||= new AudioContext();
    const an = audioCtx.createAnalyser(); an.fftSize = 512;
    audioCtx.createMediaStreamSource(micStream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    levelTimer = setInterval(() => {
      an.getByteTimeDomainData(buf);
      let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      talk.style.setProperty('--lvl', muted ? 0 : Math.min(1, peak / 50).toFixed(2));
    }, 60);
  } catch {}
}

// ---------- early audio ----------
// Connecting takes a second or two. The mic opens on the tap and records into memory. When the
// data channel opens, that audio goes to the model as input_audio_buffer.append (PCM16, 24 kHz),
// and new audio keeps going the same way while he is still talking. At the first pause the live
// WebRTC track takes over, so the switch never cuts a word.

let sender = null, early = null, tapAt = 0, callStats = null;
function earlyRecord() {
  if (!audioCtx) return;
  const src = audioCtx.createMediaStreamSource(micStream);
  const node = audioCtx.createScriptProcessor(1024, 1, 1);
  early = { node, chunks: [], rate: audioCtx.sampleRate, streaming: false, quiet: 0, sent: 0, ctx: audioCtx.state };
  node.onaudioprocess = e => {
    const e2 = early; if (e2?.node !== node) return;
    const x = new Float32Array(e.inputBuffer.getChannelData(0));
    if (!e2.streaming) return e2.chunks.push(x);
    if (!muted) { const pcm = to24k([x], e2.rate); e2.sent += pcm.length; rt({ type: 'input_audio_buffer.append', audio: b64(pcm) }); }
    let sum = 0; for (const v of x) sum += v * v;
    e2.quiet = Math.sqrt(sum / x.length) < 0.01 ? e2.quiet + x.length / e2.rate : 0;
    if (e2.quiet >= 0.35) handOver();
  };
  const sink = audioCtx.createGain(); sink.gain.value = 0; // the node must reach the output to run
  src.connect(node); node.connect(sink); sink.connect(audioCtx.destination);
}

// Data channel open: send what was said while connecting, then stream until a pause.
function flushEarly() {
  const e = early;
  if (!e) return applyMic();
  // GPT-Live takes audio over the WebRTC track only (input_audio.append is not tried yet): go live at once.
  if (engine === 'live') { early = null; e.node.disconnect(); return applyMic(); }
  const pcm = to24k(e.chunks, e.rate); e.chunks = [];
  let pk = 0, ss = 0; for (const v of pcm) { const a = Math.abs(v); if (a > pk) pk = a; ss += v * v; }
  const stats = { peak: +(pk / 32767).toFixed(3), rms: +(Math.sqrt(ss / (pcm.length || 1)) / 32767).toFixed(4), connect_ms: Math.round(performance.now() - tapAt), recorded_s: +(pcm.length / 24000).toFixed(2), rate: e.rate, ctx_at_start: e.ctx, ctx_now: audioCtx?.state, ua: navigator.userAgent.slice(0, 120) };
  logCall({ early: stats });
  // The recorder got nothing (the phone kept the audio context asleep): use the live mic at once.
  if (pcm.length < 2400 && stats.connect_ms > 400) { early = null; e.node.disconnect(); dbg('early audio · recorder got nothing, live mic now'); return applyMic(); }
  setTimeout(() => { if (early === e) handOver(); }, 15000); // never keep the live mic off for long
  if (!muted) for (let i = 0; i < pcm.length; i += 24000) rt({ type: 'input_audio_buffer.append', audio: b64(pcm.subarray(i, i + 24000)) });
  e.sent = pcm.length; e.streaming = true;
}

function handOver() {
  const e = early; early = null;
  if (!e) return;
  e.node.disconnect();
  dbg(`early audio · ${(e.sent / 24000).toFixed(1)} s sent before the live mic took over`);
  logCall({ early_handover: { sent_s: +(e.sent / 24000).toFixed(2), live_track: micStream?.getAudioTracks()[0]?.readyState } });
  applyMic();
}

function to24k(chunks, rate) {
  const n = chunks.reduce((a, c) => a + c.length, 0), all = new Float32Array(n);
  let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  const out = new Int16Array(Math.floor(n * 24000 / rate));
  for (let i = 0; i < out.length; i++) {
    const x = i * rate / 24000, j = Math.floor(x), f = x - j;
    const v = (all[j] || 0) * (1 - f) + (all[j + 1] ?? all[j] ?? 0) * f;
    out[i] = Math.max(-1, Math.min(1, v)) * 0x7fff;
  }
  return out;
}
function b64(int16) {
  const u8 = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

// A call key is made ahead of time, so the tap goes straight to connecting.
let keyAhead = null;
function prefetchKey() { keyAhead = cfgReady.then(() => cfg.engine === 'realtime' ? post('api/session', { voice: chosenVoice('realtime') }) : null).catch(() => null); }
async function getKey() {
  const k = await keyAhead; keyAhead = null;
  if (k?.value && (!k.expires_at || k.expires_at * 1000 > Date.now() + 20_000)) return k;
  return post('api/session', { voice: chosenVoice('realtime') });
}
prefetchKey();

// ---------- mic and speaker ----------
// Mute turns off only your mic. Speaker turns off only the assistant's voice. End call hangs up.

function applyMic() {
  micStream?.getAudioTracks().forEach(t => { t.enabled = !muted; });
  const t = micStream?.getAudioTracks()[0];
  if (sender && !early && t && sender.track !== t) sender.replaceTrack(t).catch(err => addMsg('sys', 'live mic failed: ' + err.message));
}
function applySpeaker() { $('remote').muted = speakerOff; }

function renderMute() {
  const b = $('mute');
  b.classList.toggle('active', muted); b.setAttribute('aria-pressed', muted);
  b.querySelector('.label').textContent = muted ? 'Muted' : 'Mute';
  b.title = muted ? 'Mic is off. Tap to unmute' : 'Mute your mic';
}

function renderSpeaker() {
  const b = $('speaker');
  b.classList.toggle('active', !speakerOff); b.setAttribute('aria-pressed', !speakerOff);
  b.querySelector('.label').textContent = speakerOff ? 'Speaker off' : 'Speaker on';
  b.title = speakerOff ? 'Assistant voice is off. Tap to turn it on' : "Turn the assistant's voice off";
}

function liveHint() {
  return [muted && 'mic muted', speakerOff && 'speaker off'].filter(Boolean).join(' · ');
}

// ---------- controls ----------

talk.onclick = () => {
  if (!pc && !talk.classList.contains('connecting')) { userEnded = false; failures = 0; return start(); }
  if (talk.classList.contains('connecting')) return stop(); // cancel a stuck connect
  // While live, this button only shows status and mic level; End call hangs up.
};
$('endCall').onclick = () => { userEnded = true; stop(); };

// ---------- connect on open ----------
// Opening the page, or coming back to it, connects at once. End call stops that while he stays on
// the page; leaving and coming back connects again. If the browser will not play sound before a tap, a note
// asks for one tap anywhere.
let userEnded = false, failures = 0, reconnectTimer = null;
function autoConnect(delay = 0) {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    if (pc || userEnded || document.hidden || talk.classList.contains('connecting')) return;
    start();
  }, delay);
}
function needTap() {
  $('tapNote').hidden = false;
  const go = () => { $('tapNote').hidden = true; $('remote').play().catch(() => {}); audioCtx?.resume().catch(() => {}); };
  document.addEventListener('pointerdown', go, { once: true, capture: true });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { userEnded = false; failures = 0; autoConnect(300); } });
window.addEventListener('pageshow', e => { if (e.persisted) autoConnect(300); });
cfgReady.then(() => autoConnect(0));
$('mute').onclick = () => {
  muted = !muted; applyMic(); renderMute();
  hint.textContent = liveHint();
};
$('speaker').onclick = () => {
  speakerOff = !speakerOff; applySpeaker(); renderSpeaker();
  hint.textContent = liveHint();
};
$('typeForm').onsubmit = async e => {
  e.preventDefault();
  const text = $('typeBox').value.trim(); if (!text) return;
  $('typeBox').value = '';
  addMsg('you', text); lastHeard = text; logCall({ heard: text, typed: true });
  if (dc?.readyState === 'connecting') await new Promise(r => dc.addEventListener('open', r, { once: true }));
  if (dc?.readyState === 'open' && engine === 'live') {
    // GPT-Live has no typed turn: run it as a hand-off and let the voice say the answer.
    remember('user', text);
    try { const r = await post('api/delegate', { text, heard: text }); addMsg('sys', r.say); liveContext(`He typed: "${text}". Done: ${r.say}`, 'speakable'); }
    catch (err) { addMsg('sys', err.message); }
  } else if (dc?.readyState === 'open') {
    remember('user', text);
    rt({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
    rt({ type: 'response.create' });
  } else {
    // No call running. Live engine: the brain handles it like a spoken hand-off. Realtime: a Feather task.
    remember('user', text);
    try {
      if (cfg.engine === 'live') { const r = await post('api/delegate', { text, heard: text }); addMsg('ai', r.say); remember('assistant', r.say); }
      else { const r = await post('api/ask', { request: text }); addMsg('sys', `#${r.task_id} ${r.status}`); }
    } catch (err) { addMsg('sys', err.message); }
  }
};

connectEvents();
