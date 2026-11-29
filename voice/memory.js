// The voice line's memory. One running conversation, kept on disk, so a page refresh or a new
// call picks up where the last one left off: what he said, what was said back, which chat he was
// talking to, what tools did. Old entries are folded into a short summary; nothing is thrown away
// (the archive file keeps every entry for search_history).
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const KEEP = 60;        // entries kept word for word after a compaction
const COMPACT_AT = 160; // compact when the live log grows past this

export function createMemory(dir, { summarize } = {}) {
  mkdirSync(dir, { recursive: true });
  const LOG = join(dir, 'conversation.jsonl');      // live entries since the last compaction
  const ARCHIVE = join(dir, 'conversation-archive.jsonl'); // every entry ever, for search
  const STATE = join(dir, 'state.json');            // { summary, picked }
  let entries = [];
  try { entries = readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch {}
  let state = { summary: '', picked: null };
  try { state = { ...state, ...JSON.parse(readFileSync(STATE, 'utf8')) }; } catch {}
  let compacting = false;

  const saveState = () => { writeFileSync(STATE + '.tmp', JSON.stringify(state, null, 1)); renameSync(STATE + '.tmp', STATE); };

  // role: user | assistant | tool | event.  key: dedupe id (a turn id), so a resent turn is kept once.
  function add(role, text, extra = {}) {
    text = String(text || '').trim();
    if (!text) return null;
    if (extra.key && entries.some(e => e.key === extra.key)) return null;
    const e = { at: new Date().toISOString(), role, text: text.slice(0, 4000), ...extra };
    entries.push(e);
    const line = JSON.stringify(e) + '\n';
    appendFileSync(LOG, line); appendFileSync(ARCHIVE, line);
    if (entries.length > COMPACT_AT) compact();
    return e;
  }

  // Fold the oldest entries into the summary. If the summarizer fails, keep the entries.
  async function compact() {
    if (compacting || !summarize) return;
    compacting = true;
    try {
      const old = entries.slice(0, entries.length - KEEP);
      const summary = await summarize(state.summary, old.map(line).join('\n'));
      if (!summary) return;
      entries = entries.slice(old.length);
      writeFileSync(LOG + '.tmp', entries.map(e => JSON.stringify(e) + '\n').join(''));
      renameSync(LOG + '.tmp', LOG);
      state.summary = summary.slice(0, 6000); saveState();
    } catch (e) { console.error('[memory] compaction failed:', e.message); }
    finally { compacting = false; }
  }

  const WHO = { user: 'Allan', assistant: 'Voice', tool: 'Tool', event: 'Note' };
  function line(e) {
    const when = new Date(e.at).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    return `[${when}] ${WHO[e.role] || e.role}: ${e.text}`;
  }

  // Plain text for the brain: summary, then the last n entries.
  function transcript(n = 40) {
    const parts = [];
    if (state.summary) parts.push(`Summary of earlier conversation:\n${state.summary}`);
    const recent = entries.slice(-n);
    if (recent.length) parts.push(`Recent conversation (oldest first):\n${recent.map(line).join('\n')}`);
    return parts.join('\n\n') || '(no conversation yet)';
  }

  // Items for a new GPT-Live call: one developer note, then the last spoken turns as messages.
  function initialItems(n = 12, note = '') {
    const items = [];
    const recent = entries.slice(-80);
    const lastTalk = recent.filter(e => e.role === 'user' || e.role === 'assistant').slice(-n);
    const firstTalkAt = lastTalk[0]?.at;
    // Tool results and notes since the first of those turns, so it knows what was done.
    const done = recent.filter(e => (e.role === 'tool' || e.role === 'event') && (!firstTalkAt || e.at >= firstTalkAt)).slice(-8);
    const dev = [
      note,
      state.summary && `Earlier conversation, summarized:\n${state.summary}`,
      done.length && `What happened recently:\n${done.map(line).join('\n')}`,
      lastTalk.length && `This call continues the conversation below. Last turn was ${ago(lastTalk.at(-1).at)}. Everything below is already handled: do not answer it, act on it or hand it off again. Wait for him to speak.`,
    ].filter(Boolean).join('\n\n');
    if (dev) items.push({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: dev.slice(0, 8000) }] });
    for (const e of lastTalk) {
      items.push(e.role === 'user'
        ? { type: 'message', role: 'user', content: [{ type: 'input_text', text: e.text }] }
        : { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: e.text }] });
    }
    return items;
  }

  // Search every entry ever kept (newest first). Words must all appear.
  function search(query, limit = 12) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(w => w.length > 1);
    if (!words.length) return [];
    let all = [];
    try { all = readFileSync(ARCHIVE, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch {}
    return all.filter(e => { const t = e.text.toLowerCase(); return words.every(w => t.includes(w)); }).slice(-limit).reverse().map(line);
  }

  return {
    add, transcript, initialItems, search, compact,
    get picked() { return state.picked; },
    setPicked(p) { state.picked = p ? { id: p.id, title: p.title } : null; saveState(); },
    get size() { return entries.length; },
    _entries: () => entries,
  };
}

function ago(iso) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} minutes ago` : m < 1440 ? `${Math.round(m / 60)} hours ago` : `${Math.round(m / 1440)} days ago`;
}
