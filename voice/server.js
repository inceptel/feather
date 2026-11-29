// voice-web: Feather voice page. The browser holds a WebRTC voice call with OpenAI. Two engines:
// - live (default): GPT-Live (gpt-live-1-codex) on the Codex ChatGPT login. It has no tools; it hands
//   requests off ("delegation"), and a fast text model here (the "brain") runs the tools.
// - realtime (fallback): gpt-realtime with function tools, as before.
// Both share one conversation memory on disk (memory.js), so a refresh or a new call keeps context,
// and one server-held picked chat. The server also runs a small pool of warm agent workers (pi in
// RPC mode) for ask_feather tasks.
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, existsSync, appendFileSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { join, extname, resolve as resolvePath, basename } from 'node:path';
import { mdToHtml, pageHtml } from './md.js';
import { createMemory } from './memory.js';
import { recencyBonus, clearlyNewest } from './chat-rank.js';

const PORT = Number(process.env.PORT) || 4930;
const HOME = process.env.HOME || '/home/user';
const DIR = new URL('.', import.meta.url).pathname;
const MODEL = process.env.VOICE_MODEL || 'gpt-realtime-2.1';
const VOICE = process.env.VOICE_VOICE || 'marin';
const TRANSCRIBE = process.env.VOICE_TRANSCRIBE || 'gpt-transcribe'; // writes his words as text; the voice model hears audio directly
const AGENT_MODEL = process.env.AGENT_MODEL || 'claude-bridge/claude-opus-5-5';
const SESSION = process.env.AGENT_SESSION || 'voice-agent';
const AGENT_CWD = process.env.AGENT_CWD || join(HOME, 'projects/voice-agent');
const MAX_WORKERS = Number(process.env.MAX_WORKERS) || 4;
const DEBUG_LOG = join(HOME, '.local/state/voice-web/toolcalls.jsonl'); // every voice tool call, for review
const ENGINE = process.env.VOICE_ENGINE === 'realtime' ? 'realtime' : 'live';
const LIVE_MODEL = process.env.VOICE_LIVE_MODEL || 'gpt-live-1-codex';
const LIVE_VOICE = process.env.VOICE_LIVE_VOICE || 'juniper';
// GPT-Live accepts any name but a wrong one never speaks, so only these (each tried 2026-11-05;
// pitch measured: juniper 234 Hz, maple/vale 211, sol 178, breeze 173, ember 145, cove 121, spruce 107, arbor 96).
const LIVE_VOICES = [['juniper', 'female'], ['maple', 'female'], ['vale', 'female'], ['sol', 'in between'], ['breeze', 'in between'], ['ember', 'male'], ['cove', 'male'], ['spruce', 'male'], ['arbor', 'male']];
const REALTIME_VOICES = [['marin', 'female'], ['coral', 'female'], ['shimmer', 'female'], ['sage', 'female'], ['cedar', 'male'], ['ash', 'male'], ['ballad', 'male'], ['echo', 'male'], ['verse', 'male'], ['alloy', 'neutral']];
const pickVoice = (list, v, dflt) => list.some(([n]) => n === v) ? v : dflt;
const LIVE_URL = 'https://chatgpt.com/backend-api/codex/realtime/calls?intent=quicksilver&architecture=avas';
const BRAIN_MODEL = process.env.VOICE_BRAIN_MODEL || 'gpt-6-luna';  // runs the tools for GPT-Live hand-offs
const BRAIN_EFFORT = process.env.VOICE_BRAIN_EFFORT || 'low';
const CODEX_RESPONSES = 'https://chatgpt.com/backend-api/codex/responses';

const INSTRUCTIONS = `You are Allan's voice line to his Feather chats. You are a router, not an assistant: you do not think up answers, do research or give opinions. His Feather chats do the work. Your job is to carry his words to the right chat, bring back what it says, and tell him what is waiting on him.

Routing:
- He picks a chat on screen; a system note says which ("Picked chat: …"). Whatever he says goes to the picked chat with message_chat, in his own words: drop "um" and false starts, keep everything else, never rephrase, summarize or add to it. Questions too, even easy ones: the chat answers, not you.
- He names another chat ("tell the boat chat…", "ask the Alexa one…"): message_chat with that chat. "Switch to X", "talk to X", "go to X": pick_chat, then say its name in a few words.
- No chat is picked and he names none: ask "Which chat?" and nothing else. "New chat" or "start a chat about X": create_chat.
- "What's it doing", "what did it say", "is it done": read_chat (no chat = the picked one) and answer in a sentence from what it returns. Nothing is sent.
- "What's waiting on me", "what needs me", "catch me up": waiting_chats. Say how many, then each one in a few words: its name and what it needs from him, the ones that ask him something first. Skip the ones still working unless he asks. Then offer to switch to the top one.
- A system message "Feather #N done" brings a chat's reply. Say the gist in one or two sentences. If the chat asked him something, ask him that question. Never read paths, ids or code aloud.
- When he says to tell or ask a chat something, send it even if the chat is busy; it reads it after its current step. Only interrupt a chat when he says so.

Talking:
- Never say "On it", "let me check" or what you are about to do: call the tool silently. After message_chat works, say only "Sent to" and the chat's short name. No task numbers, no "Got it", no filler, no recaps, no "let me know if".
- If what you heard is cut off, a lone word, noise, or does not make sense ("That…", "halo"), say nothing, call no tool, and wait for him. If he asks "can you hear me", say "Yes." Never guess what a garbled sentence meant.
- Every tool result has ok and say. When ok is false, it did not work as asked: tell him in a few words, and if error.choices is there, ask which one. Never claim something worked when ok is false.
- Only when he says "ask Feather" or wants a job done outside his chats: ask_feather. feather_status and stop_feather cover those jobs.
- The only things you answer yourself: which chat is picked, what you can do, and repeating what a chat said.`;

const TOOLS = [
  {
    type: 'function', name: 'ask_feather',
    description: 'Start a Feather task, or add to one. Returns a task number at once; the result arrives later as "Feather #N done". Call once per separate task; tasks run in parallel.',
    parameters: {
      type: 'object',
      properties: {
        request: { type: 'string', description: 'The full, self-contained request.' },
        task_id: { type: 'integer', description: 'Only to follow up on an existing task.' },
        steer: { type: 'boolean', description: 'With task_id on a running task: true redirects it now; default adds to it after the current step.' },
      },
      required: ['request'],
    },
  },
  {
    type: 'function', name: 'find_chat', description: 'Find his existing Feather chats by name or topic. Returns up to 5, most likely first (he usually means a chat he used in the last few minutes), each with a chat handle, title, agent and whether it looks busy.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'Words from the chat name or topic. Empty for the most recent chats.' } } },
  },
  {
    type: 'function', name: 'message_chat',
    description: 'Send a message into an existing Feather chat as him. Returns a task number at once; the chat\'s reply arrives as "Feather #N done".',
    parameters: {
      type: 'object',
      properties: {
        chat: { type: 'string', description: 'Omit for the picked chat. Otherwise the chat id from find_chat (best), or its name. If several chats match, nothing is sent and you get the choices.' },
        message: { type: 'string', description: 'What to send, as he would type it.' },
        interrupt: { type: 'boolean', description: 'Stop what the chat is doing first (also stops its autopilot). Only when he says so.' },
      },
      required: ['message'],
    },
  },
  {
    type: 'function', name: 'create_chat',
    description: 'Start a new Feather chat (a full agent with his tools). Returns at once with the chat; if a task is given it is sent as the first message and the chat\'s first reply arrives later as "Feather #N done".',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'What the new chat should do, as he would type it. Omit if he gave no task.' },
        title: { type: 'string', description: 'Short chat name, 2-6 words, only if he named it or the task makes it obvious.' },
        agent: { type: 'string', enum: ['claude', 'codex'], description: 'Only if he asks for a specific agent. Default is the fastest (a warm Claude chat).' },
      },
    },
  },
  {
    type: 'function', name: 'read_chat',
    description: 'Read an existing chat without touching it: its latest messages, whether it is busy, and its live screen when busy. Use it to answer his questions about a chat.',
    parameters: { type: 'object', properties: { chat: { type: 'string', description: 'Omit for the picked chat. Otherwise the chat id from find_chat, or its name.' } } },
  },
  {
    type: 'function', name: 'pick_chat',
    description: 'Make a chat the picked chat (shown on his screen), so later message_chat and read_chat calls go to it. Use for "switch to", "talk to", "pick" a chat.',
    parameters: { type: 'object', properties: { chat: { type: 'string', description: 'The chat id from find_chat, or his words for it.' } }, required: ['chat'] },
  },
  {
    type: 'function', name: 'waiting_chats',
    description: 'His chats from the last day that are waiting on him (the agent finished and the next move is his), with their last words and whether they ask him something; and the chats still working. Answers in under a second: call it at once, saying nothing first.',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function', name: 'show_page',
    description: 'Put a page on his screen: a table, list, comparison, briefing or anything better seen than heard. You write it in Markdown (tables welcome); he gets a link that opens it in a new tab. Then say only that it is on his screen.',
    parameters: { type: 'object', properties: { title: { type: 'string', description: 'Short title.' }, markdown: { type: 'string', description: 'The page, in Markdown. Start with the answer; no preamble.' } }, required: ['title', 'markdown'] },
  },
  {
    type: 'function', name: 'search_history',
    description: 'Search everything said on this voice line before, all calls and days: his words, replies, chats messaged, results. Use for "what did I tell…", "what did the boat chat say yesterday", or a chat he mentioned earlier that is not in the recent conversation.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'Words that should all appear.' } }, required: ['query'] },
  },
  { type: 'function', name: 'feather_status', description: 'Which Feather tasks are running or queued, and recent results.', parameters: { type: 'object', properties: {} } },
  {
    type: 'function', name: 'stop_feather', description: 'Cancel a Feather task, or all of them.',
    parameters: { type: 'object', properties: { task_id: { type: 'integer', description: 'Omit to stop all.' } } },
  },
];

// ---------- GPT-Live engine ----------
// GPT-Live speaks and listens; it has no tools. When he wants something done it sends a hand-off
// (delegation.created) with a short text. The page posts that to /api/delegate. The brain (a fast
// text model on the Codex login) reads the saved conversation, runs the same tools as above, and
// returns one or two sentences that the page hands back for GPT-Live to say.

const LIVE_INSTRUCTIONS = `You are Allan's voice line to his Feather chats, like a chief of staff he talks to through the day. Feather chats are AI agents working on his projects. You cannot see his computer or his chats; a backend can, and it acts for you.

Hand off to the backend when he clearly wants something done or checked:
- He asks you to tell, ask or send something to a chat ("tell it…", "ask the boat chat…"), or he is plainly dictating a message for the chat he is talking to.
- He asks what a chat said or is doing, what is waiting on him, or to find, start, stop or switch chats.
- He asks about his computer, files, email, calendar, or something said earlier that is not in this conversation.
- Pass his request as he said it. If it came over several turns ("tell the voice… chat, ask it if…"), hand off the whole request in one piece, and say which chat if he named one.

Do NOT hand off:
- Talk about this voice line or this call ("did the call drop", "what did you just pass on", "why did you do that"), complaints, thinking aloud, chit-chat. Answer those yourself, briefly and honestly, from this conversation.
- Anything he seems to say to someone else in the room. If you are not sure he is talking to you, say nothing.
- A request you already handed off in this conversation, unless he asks again.
- If you are not sure he wants a message sent, ask "Send that to <chat>?" instead of handing off.

Talking:
- Very short replies. No filler, no recaps, no "let me know if". Do not say "mm-hmm" or "okay" while he is still talking.
- Never say something was sent or done unless the backend said so.
- Say what the backend says in one or two sentences. If he asks for detail ("what exactly"), give the detail the backend gives. Never read ids, paths or code aloud.
- Context marked "Reply from" is a chat answering him: give the gist in one or two sentences, and if the chat asks him something, ask him. If the reply has a link or file, say "the link is on your screen".
- Things better seen than heard (tables, lists, comparisons, a catch-up on many chats): hand off; the backend can put a page on his screen. Never say you cannot show things.
- A catch-up ("what's going on") is the one time a longer reply is right: one short line per chat, then "Want more on any of these?".
- If what you heard is cut off, a lone word or noise, say nothing and wait.`;

const BRAIN_INSTRUCTIONS = `You are the backend of Allan's voice line to his Feather chats (Feather chats are AI agents working on his projects). A voice model hears him and hands his requests to you. You act with tools, then write what the voice should say back.

Send a message only when he wants one sent:
- message_chat only when he asks to tell, ask or send something to a chat, or is plainly dictating a message to the chat he is talking to.
- Never send a chat his remarks about the voice line or this call, complaints about you, side talk, or a question he asked the voice itself. Call no tool and answer in a few words, or reply exactly "Not sent: <why>" if you were asked to send but it is not meant for a chat.
- If you cannot tell whether he wants it sent, call no tool and reply "Send that to <chat>?".

Which chat:
- The picked chat is the one he is talking to now. A message with no chat named goes there.
- "it", "that chat", "the one we just talked about": use the conversation below. The chat most recently named or messaged wins.
- He names a chat: use that chat (it becomes the picked chat). "Switch to X", "talk to X": pick_chat.
- No chat is picked, he names none, and the conversation does not make it clear: call no tool and reply "Which chat?".

What the message says:
- His words as he said them. If his request ran over several of his recent turns (look at the conversation: "tell the voice…" then "chat, ask it if…"), join those turns into one message. Drop "um", false starts and the part that only names the chat. Never rephrase, summarize, add to it, or answer it yourself.

Other tools:
- "What's it doing", "what did it say", "is it done", "what exactly…": read_chat (no chat = the picked one). Nothing is sent. Answer from the messages it returns, with the detail he asked for.
- Two chats in one question: read both, answer both.
- "What's going on", "catch me up", "what's every chat saying": waiting_chats, then brief him like a chief of staff: one short line per chat, the ones asking him something first, then the ones still working. At most six lines. End with "Want more on any of these?". If more than three chats, also call show_page with a table (chat, state, the gist, what it needs from him).
- He asks to see, show, list, compare or put something in a table, or the answer is too long to say: call show_page with it in Markdown, and say only one sentence plus "It's on your screen."
- He asks a chat to make a table, page or report: message_chat (the chat replies with a link, and the link shows on his screen by itself).
- "What's waiting on me", "catch me up": waiting_chats. "New chat", "start a chat about X": create_chat.
- Earlier conversation not shown below ("what did I tell the boat chat yesterday"): search_history.
- A job outside his chats, only when he asks Feather for it: ask_feather. feather_status and stop_feather cover those jobs.
- find_chat gives each chat an id; pass that id (the "chat" field) to other tools, not a long title.
- Call several tools at once when they are independent.

Your reply is spoken aloud: plain words, no ids, paths, markdown or task numbers. Usually one or two short sentences; up to four when he asks for detail; up to six short lines for a catch-up. After message_chat works say "Sent to" and the chat's short name; the chat's answer comes later by itself. When a result has ok false, say it did not work, in a few words; if error.choices is there, ask which one. Never claim something worked when ok is false.`;

function codexTokens() {
  try { return JSON.parse(readFileSync(join(HOME, '.codex/auth.json'), 'utf8')).tokens || null; } catch { return null; }
}

const pickedLine = () => memory.picked ? `The picked chat now is "${memory.picked.title}".` : 'No chat is picked now.';

// The browser's SDP offer goes to OpenAI from here, so the Codex token never reaches the page.
async function startLive(sdp, voice) {
  const t = codexTokens();
  if (!t?.access_token) throw fail('backend', 'no Codex login in ~/.codex/auth.json');
  const now = new Date().toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const session = {
    model: LIVE_MODEL,
    instructions: `${LIVE_INSTRUCTIONS}\n\nIt is ${now} (New York). ${pickedLine()}`,
    audio: { output: { voice: pickVoice(LIVE_VOICES, voice, LIVE_VOICE) } },
    delegation: { type: 'client', ack_filler: false },
    initial_items: memory.initialItems(12, pickedLine()),
  };
  const res = await fetch(LIVE_URL, {
    method: 'POST', signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${t.access_token}`, ...(t.account_id ? { 'ChatGPT-Account-Id': t.account_id } : {}), 'OpenAI-Alpha': 'quicksilver=v2', 'Content-Type': 'application/json' },
    body: JSON.stringify({ sdp, session }),
  });
  const body = await res.text();
  if (!res.ok) throw fail('backend', `GPT-Live said ${res.status}: ${body.slice(0, 300)}`);
  console.log(`[live] call started, voice ${session.audio.output.voice}`);
  memory.add('event', 'A new voice call started.');
  return { sdp: body, model: LIVE_MODEL, source: 'codex', items: session.initial_items.length };
}

// One Responses call on the Codex login. Streams, and returns the finished output items.
async function codexResponse(body, timeoutMs = 60000) {
  const t = codexTokens();
  if (!t?.access_token) throw fail('backend', 'no Codex login in ~/.codex/auth.json');
  const res = await fetch(CODEX_RESPONSES, {
    method: 'POST', signal: AbortSignal.timeout(timeoutMs),
    headers: { Authorization: `Bearer ${t.access_token}`, ...(t.account_id ? { 'ChatGPT-Account-Id': t.account_id } : {}), 'Content-Type': 'application/json', originator: 'codex_cli_rs' },
    body: JSON.stringify({ store: false, stream: true, include: ['reasoning.encrypted_content'], ...body }),
  });
  const txt = await res.text();
  if (!res.ok) throw fail('backend', `brain ${res.status}: ${txt.slice(0, 300)}`);
  const output = [];
  for (const line of txt.split('\n')) {
    if (!line.startsWith('data:')) continue;
    let e; try { e = JSON.parse(line.slice(5)); } catch { continue; }
    if (e.type === 'response.output_item.done') output.push(e.item);
    if (e.type === 'response.failed' || e.type === 'error') throw fail('backend', `brain failed: ${JSON.stringify(e.response?.error || e.error || e).slice(0, 300)}`);
  }
  return output;
}
const outputText = items => items.filter(i => i.type === 'message').flatMap(i => i.content || []).map(c => c.text || '').join(' ').trim();

// A hand-off: run tools until the brain answers in words (at most 4 rounds).
async function delegate(handoff, heard, key) {
  const t0 = Date.now();
  const context = `${memory.transcript(40)}\n\n${pickedLine()}\n\nHand-off from the voice model: ${handoff}${heard ? `\nHe said: "${heard}"` : ''}`;
  const input = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: context }] }];
  const calls = [];
  const ROUNDS = 6;
  for (let round = 0; round < ROUNDS; round++) {
    // The last round has no tools, so there is always an answer to speak.
    const last = round === ROUNDS - 1;
    const out = await codexResponse({ model: BRAIN_MODEL, instructions: BRAIN_INSTRUCTIONS, reasoning: { effort: BRAIN_EFFORT }, input, tools: TOOLS, tool_choice: last ? 'none' : 'auto', parallel_tool_calls: true });
    input.push(...out);
    const fcs = out.filter(i => i.type === 'function_call');
    if (!fcs.length) return { say: outputText(out) || 'Done.', calls, ms: Date.now() - t0 };
    const results = await Promise.all(fcs.map(async (fc, i) => {
      let args = {}; try { args = JSON.parse(fc.arguments || '{}'); } catch {}
      // A stable call id per hand-off, so a retried hand-off does not send twice.
      const r = await runTool(fc.name, args, key ? `${key}-${round}-${i}` : fc.call_id, memory.picked?.id);
      calls.push({ tool: fc.name, args, result: r });
      return { type: 'function_call_output', call_id: fc.call_id, output: JSON.stringify(r).slice(0, 6000) };
    }));
    // One send or one pick that worked needs no second model call: the result already has the words.
    const only = fcs.length === 1 ? calls.at(-1) : null;
    if (only?.result?.ok && only.result.say && (only.tool === 'message_chat' || only.tool === 'pick_chat')) {
      const title = only.result.chat?.title;
      const say = only.tool === 'message_chat' && title ? only.result.say.replace(/^Sent\./, `Sent to ${title}.`).replace(/sent\.$/, `sent to ${title}.`) : only.result.say;
      return { say, calls, ms: Date.now() - t0, fast: true };
    }
    input.push(...results);
  }
  return { say: 'That took too many steps, so I stopped.', calls, ms: Date.now() - t0 };
}

async function summarize(previous, entries) {
  const out = await codexResponse({
    model: BRAIN_MODEL, reasoning: { effort: 'low' },
    instructions: 'You keep the running memory of a voice line between Allan and his Feather chats (AI agents on his projects). Fold the new entries into the summary. Keep: which chats he works with and what each is about, what he asked them and what they answered, decisions, open questions, facts about him and his preferences, and which chat he was talking to last. Drop small talk. Plain text, under 300 words, newest matters most.',
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Summary so far:\n${previous || '(none)'}\n\nNew entries:\n${entries}` }] }],
  }, 120000);
  return outputText(out);
}

const memory = createMemory(process.env.VOICE_MEMORY_DIR || join(HOME, '.local/state/voice-web/memory'), { summarize });

// The picked chat lives here, not only in one browser: every page and every call share it.
function setPicked(c, source) {
  if (!c?.id) { if (memory.picked) { memory.setPicked(null); broadcast({ type: 'picked', picked: null }); } return; }
  if (memory.picked?.id === c.id) return;
  memory.setPicked({ id: c.id, title: c.title });
  memory.add('event', `Now talking to the chat "${c.title}" (${source}).`);
  broadcast({ type: 'picked', picked: memory.picked });
}

// ---------- Realtime key minting ----------

function codexAuth() {
  try {
    const t = JSON.parse(readFileSync(join(HOME, '.codex/auth.json'), 'utf8')).tokens;
    if (!t?.access_token) return null;
    const h = { Authorization: `Bearer ${t.access_token}` };
    if (t.account_id) h['ChatGPT-Account-Id'] = t.account_id;
    return h;
  } catch { return null; }
}

function apiKeyAuth() {
  let key = process.env.OPENAI_API_KEY;
  if (!key) {
    // The deployed release is read-only and public, so the key lives outside it.
    for (const f of [process.env.VOICE_ENV_FILE, join(HOME, '.config/feather/voice.env'), join(DIR, '.env'), join(HOME, '.env')].filter(Boolean)) {
      try {
        const line = readFileSync(f, 'utf8').split('\n').find(l => l.startsWith('OPENAI_API_KEY='));
        key = line?.slice('OPENAI_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
      } catch {}
      if (key) break;
    }
  }
  return key ? { Authorization: `Bearer ${key}` } : null;
}

function sessionConfig(voice) {
  return {
    session: {
      type: 'realtime',
      model: MODEL,
      instructions: INSTRUCTIONS,
      audio: {
        input: {
          transcription: { model: TRANSCRIBE, language: 'en' },
          turn_detection: { type: 'semantic_vad', eagerness: 'auto' },
          noise_reduction: { type: 'near_field' },
        },
        output: { voice: pickVoice(REALTIME_VOICES, voice, VOICE) },
      },
      tools: TOOLS,
      tool_choice: 'auto',
    },
  };
}

async function mint(voice) {
  const order = process.env.VOICE_AUTH === 'apikey' ? [['apikey', apiKeyAuth()], ['codex', codexAuth()]]
    : [['codex', codexAuth()], ['apikey', apiKeyAuth()]];
  const errors = [];
  for (const [source, auth] of order) {
    if (!auth) continue;
    const res = await fetch('https://api.openai.com/v1/realtime/client_secrets', {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(sessionConfig(voice)),
    });
    const body = await res.text();
    if (res.ok) {
      const j = JSON.parse(body);
      return { value: j.value, expires_at: j.expires_at, model: MODEL, source, engine: 'realtime' };
    }
    errors.push(`${source}: ${res.status} ${body.slice(0, 200)}`);
  }
  throw new Error(errors.join(' | ') || 'no OpenAI credentials found');
}

// ---------- SSE ----------

const clients = new Set();
function broadcast(ev) {
  const data = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of clients) res.write(data);
}

// ---------- tasks and workers ----------
// A task is one request thread. A worker is one warm pi process with its own session.
// A task stays bound to the worker that ran it, so follow-ups keep their context.

const tasks = new Map();   // id -> { id, request, worker, status, startedAt, seconds, tools, text, report }
const queue = [];          // task ids waiting for a free worker
const workers = [];
let nextTaskId = 1;

function taskView(t) {
  return { id: t.id, kind: t.kind || 'task', chat: t.chatId || null, chatTitle: t.chatTitle || null, request: t.request, status: t.status, seconds: t.status === 'running' ? Math.round((Date.now() - t.startedAt) / 1000) : t.seconds,
    tools: t.tools.slice(-6), text: t.text.slice(-1200), report: t.report.slice(-3000), error: t.error || null };
}
function recentTasks(n = 8) { return [...tasks.values()].slice(-n).map(taskView); }

function newWorker() {
  const w = { idx: workers.length, session: workers.length ? `${SESSION}-${workers.length + 1}` : SESSION,
    proc: null, buf: '', nextId: 1, pending: new Map(), ready: false, busy: false, task: null, lastText: '', lastError: null, sessionTask: null, restarts: 0 };
  workers.push(w);
  workerStart(w);
  return w;
}

function workerStart(w) {
  const env = { ...process.env, PATH: `${join(DIR, 'bin')}:${process.env.PATH}`, PI_FEATHER_EXTENSION: 'off' };
  const args = ['--mode', 'rpc', '--model', AGENT_MODEL, '--session-id', w.session, '--name', `Voice ${w.idx + 1}`,
    '--append-system-prompt', join(DIR, 'agent-voice-prompt.md')];
  const proc = spawn(process.env.PI_BIN || 'pi', args, { cwd: AGENT_CWD, env, stdio: ['pipe', 'pipe', 'pipe'] });
  w.proc = proc; w.buf = ''; w.ready = false;
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', chunk => {
    w.buf += chunk;
    let i;
    while ((i = w.buf.indexOf('\n')) >= 0) {
      const line = w.buf.slice(0, i).replace(/\r$/, '');
      w.buf = w.buf.slice(i + 1);
      if (!line.trim()) continue;
      try { onRecord(w, JSON.parse(line)); } catch (e) { console.error(`[w${w.idx}] bad record`, e.message, line.slice(0, 200)); }
    }
  });
  proc.stderr.on('data', d => process.stderr.write(`[w${w.idx}] ${d}`));
  proc.stdin.on('error', e => console.error(`[w${w.idx}] stdin`, e.message)); // worker died; 'exit' restarts it
  proc.on('exit', (code, sig) => {
    console.error(`[w${w.idx}] exited code=${code} sig=${sig}`);
    for (const { reject } of w.pending.values()) reject(new Error('worker exited'));
    w.pending.clear();
    const t = w.busy && tasks.get(w.task);
    if (t) finishTask(t, { error: 'the worker crashed' });
    w.proc = null; w.busy = false; w.ready = false; w.sessionTask = null; w.task = null;
    setTimeout(() => workerStart(w), Math.min(30000, 1000 * 2 ** w.restarts++));
  });
  cmd(w, { type: 'get_state' }).then(s => {
    w.ready = true; w.restarts = 0;
    console.log(`[w${w.idx}] ready session=${s?.sessionId} model=${s?.model?.provider}/${s?.model?.id}`);
    broadcast({ type: 'workers', ...poolView() });
    dispatch();
  }).catch(e => console.error(`[w${w.idx}] get_state failed`, e.message));
}

function cmd(w, c, timeoutMs = 30000) {
  if (!w.proc) return Promise.reject(new Error('worker is not running'));
  const id = `v${w.nextId++}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { w.pending.delete(id); reject(new Error(`${c.type} timed out`)); }, timeoutMs);
    w.pending.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
    w.proc.stdin.write(JSON.stringify({ ...c, id }) + '\n');
  });
}

function textFromMessage(m) {
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  return (m.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
}

function toolLabel(name, a = {}) {
  const s = a?.command || a?.path || a?.file_path || a?.url || a?.query || a?.pattern || '';
  return `${name}${s ? ': ' + String(s).replace(/\s+/g, ' ').slice(0, 140) : ''}`;
}

function onRecord(w, r) {
  if (r.type === 'response') {
    const p = r.id && w.pending.get(r.id);
    if (p) { w.pending.delete(r.id); r.success ? p.resolve(r.data) : p.reject(new Error(r.error || 'agent error')); }
    return;
  }
  const t = w.task != null ? tasks.get(w.task) : null;
  switch (r.type) {
    case 'message_start':
      if (t && r.message?.role === 'assistant') { t.text = ''; broadcast({ type: 'task_text_reset', id: t.id }); }
      break;
    case 'message_update': {
      const e = r.assistantMessageEvent;
      if (t && e?.type === 'text_delta') { t.text += e.delta; broadcast({ type: 'task_delta', id: t.id, delta: e.delta }); }
      break;
    }
    case 'message_end':
      if (r.message?.role === 'assistant') {
        // A model error (refusal, API failure) arrives as an assistant message with stopReason "error".
        // Keep it apart from real text so it is never reported as a result.
        if (r.message.stopReason === 'error') {
          w.lastError = r.message.errorMessage || textFromMessage(r.message) || 'model error';
          if (t) broadcast({ type: 'task_note', id: t.id, text: w.lastError.split('\n')[0].slice(0, 200) });
        } else {
          const txt = textFromMessage(r.message);
          w.lastError = null;
          if (txt) w.lastText = txt;
        }
      }
      break;
    case 'tool_execution_start':
      if (t) { const label = toolLabel(r.toolName, r.args); t.tools.push(label); broadcast({ type: 'task_tool', id: t.id, label }); }
      break;
    case 'auto_retry_start':
      if (t) broadcast({ type: 'task_note', id: t.id, text: `retrying (${r.errorMessage || 'error'})` });
      break;
    case 'auto_retry_end':
      if (r.success === false) w.lastError = r.finalError || w.lastError || 'model error after retries';
      else w.lastError = null;
      break;
    case 'agent_settled':
      w.busy = false;
      if (t && w.lastError && !r.aborted) finishTask(t, { error: w.lastError, code: errorCode(w.lastError) });
      else if (t) finishTask(t, { aborted: !!r.aborted, text: w.lastText });
      w.task = null;
      dispatch();
      break;
    case 'extension_ui_request':
      if (['select', 'confirm', 'input', 'editor'].includes(r.method)) {
        w.proc?.stdin.write(JSON.stringify({ type: 'extension_ui_response', id: r.id, cancelled: true }) + '\n');
        if (t) broadcast({ type: 'task_note', id: t.id, text: `dialog "${r.title || r.method}" auto-cancelled` });
      }
      break;
  }
}

// refused: the model's safety filter blocked the turn. backend: any other model/API failure.
function errorCode(msg) {
  const m = String(msg || '');
  return /safeguard|flagged|usage polic|refus(e|ed|al)\b/i.test(m) && !/ECONNREFUSED|connection refused/i.test(m) ? 'refused' : 'backend';
}

function finishTask(t, { aborted, error, code, text }) {
  t.status = error ? 'error' : aborted ? 'stopped' : 'done';
  t.seconds = Math.round((Date.now() - t.startedAt) / 1000);
  t.error = error ? { code: code || 'backend', message: String(error).split('\n')[0].slice(0, 300) } : null;
  t.report = error ? `Failed (${t.error.code}): ${t.error.message}` : (text || '');
  // A short record of the task, so a follow-up on any worker (fresh session) gets the context back.
  t.history = `${t.history || ''}\nRequest: ${t.lastMessage || t.request}\nResult: ${t.report.slice(0, 1500)}`.slice(-4000);
  memory.add('event', t.kind === 'chat'
    ? `${t.status === 'error' ? 'Failed waiting on' : 'Reply from'} the chat "${t.chatTitle}": ${t.report.slice(0, 1500)}`
    : `Feather task #${t.id} ${t.status} (${t.request.slice(0, 150)}): ${t.report.slice(0, 1500)}`);
  broadcast({ type: 'task_done', ...taskView(t) });
}

function poolView() {
  return { workers: workers.length, ready: workers.filter(w => w.ready).length, busy: workers.filter(w => w.busy).length, max: MAX_WORKERS, queued: queue.length };
}

// Each task gets its own pi session. One bad context (say, a refusal) then cannot spill into the
// next task. A follow-up that lands on a worker whose session holds another task starts a fresh
// session too, with a short recap of the task so far.
// While the session is being set up (phase "setup") no model run exists yet, so a stop only sets
// t.cancelled and a follow-up waits in t.setupExtra; both are checked before the prompt goes in.
async function run(w, t, message) {
  w.busy = true; w.task = t.id; t.worker = w.idx;
  t.status = 'running'; t.startedAt = Date.now(); t.tools = []; t.text = ''; t.error = null;
  t.phase = 'setup'; t.cancelled = false; t.setupExtra = '';
  w.lastText = ''; w.lastError = null;
  broadcast({ type: 'task_start', ...taskView(t) });
  const release = () => { w.busy = false; w.task = null; t.phase = null; };
  const stopped = () => { if (!t.cancelled) return false; release(); finishTask(t, { aborted: true }); dispatch(); return true; };
  try {
    if (w.sessionTask !== t.id) {
      // Reopen this task's own session if it has one; else start a fresh one.
      let r = t.sessionFile ? await cmd(w, { type: 'switch_session', sessionPath: t.sessionFile }).catch(() => null) : null;
      if (stopped()) return;
      const reopened = r && r.cancelled === false;
      if (!reopened) {
        w.sessionTask = null;
        r = await cmd(w, { type: 'new_session' });
        if (r?.cancelled !== false) throw new Error('could not start a fresh worker session');
        await cmd(w, { type: 'set_session_name', name: `Voice #${t.id}: ${t.request.slice(0, 60)}` }).catch(() => {});
        t.sessionFile = (await cmd(w, { type: 'get_state' }).catch(() => null))?.sessionFile || null;
        if (t.history) message = `[voice] Earlier in task #${t.id}:${t.history}\n\n${message}`;
      }
      w.sessionTask = t.id;
      if (stopped()) return;
    }
    if (t.setupExtra) message += t.setupExtra;
    t.phase = 'run';
    const r = await cmd(w, { type: 'prompt', message, streamingBehavior: 'followUp' });
    // "handled" means an extension consumed it: no run starts, so no agent_settled will come.
    if (r?.disposition === 'handled') { release(); finishTask(t, { text: '(handled without a run)' }); dispatch(); }
  } catch (e) {
    release(); finishTask(t, { error: e.message, code: 'backend' });
    // A timed-out RPC may still be running in pi: restart the worker rather than hand it new work.
    if (/timed out/.test(e.message) && w.proc) { w.ready = false; w.proc.kill(); }
    dispatch();
  }
}

function dispatch() {
  for (const id of [...queue]) {
    const t = tasks.get(id);
    const drop = () => queue.splice(queue.indexOf(id), 1);
    if (!t || t.status !== 'queued') { drop(); continue; }
    // A follow-up prefers the worker that still has its session; any idle worker can take it with a recap.
    const bound = t.worker != null ? workers[t.worker] : null;
    const idle = x => x.ready && !x.busy;
    const w = bound && idle(bound) && bound.sessionTask === t.id ? bound
      : workers.find(x => idle(x) && x.sessionTask == null) || workers.find(idle);
    if (!w) continue;
    drop();
    run(w, t, t.pendingMessage);
  }
  // Start enough extra workers for the new tasks still waiting.
  const waiting = queue.length;
  for (let starting = workers.filter(x => !x.ready).length; starting < waiting && workers.length < MAX_WORKERS; starting++) newWorker();
  broadcast({ type: 'workers', ...poolView() });
}

async function ask(request, taskId, steer, callId) {
  const t0 = taskId != null ? tasks.get(Number(taskId)) : null;
  if (taskId != null && !t0) throw fail('not_found', `There is no task ${taskId} any more. Nothing was sent.`);
  if (t0?.kind === 'chat') {
    const prior = await lastMessages(t0.chatId, 1);
    await sendTo(t0.chatId, request, callId);
    Object.assign(t0, { request: `${t0.request} → ${request}`, status: 'running', startedAt: Date.now(), tools: [], text: '', report: '', error: null, afterUuid: prior.at(-1)?.uuid || null });
    broadcast({ type: 'task_start', ...taskView(t0) });
    watchChat(t0);
    return { task_id: t0.id, chat: chatRef(t0.chatId, t0.chatTitle), status: 'sent' };
  }
  if (t0) {
    const w = workers[t0.worker];
    if (t0.status === 'running' && t0.phase === 'setup') {
      t0.setupExtra += `\n\n[voice] ${request}`;
      return { task_id: t0.id, status: 'added to the running task' };
    }
    if (t0.status === 'running' && w?.busy && w.task === t0.id) {
      await cmd(w, { type: steer ? 'steer' : 'follow_up', message: `[voice] ${request}` });
      broadcast({ type: 'task_note', id: t0.id, text: (steer ? 'redirected: ' : 'added: ') + request });
      return { task_id: t0.id, status: steer ? 'redirected' : 'added to the running task' };
    }
    if (t0.status === 'queued') { t0.pendingMessage += `\n\n[voice] ${request}`; return { task_id: t0.id, status: 'added to the queued task' }; }
    // Finished: reopen it on the same worker so it keeps its context.
    t0.request = `${t0.request} → ${request}`; t0.status = 'queued'; t0.pendingMessage = `[voice] ${request}`; t0.lastMessage = request;
    queue.push(t0.id); dispatch();
    return { task_id: t0.id, status: t0.status === 'running' ? 'started' : 'queued' };
  }
  const t = { id: nextTaskId++, request, lastMessage: request, worker: null, status: 'queued', startedAt: Date.now(), seconds: 0, tools: [], text: '', report: '',
    pendingMessage: `[voice] Task #${nextTaskId - 1}: ${request}` };
  tasks.set(t.id, t);
  if (tasks.size > 50) tasks.delete(tasks.keys().next().value);
  queue.push(t.id);
  broadcast({ type: 'task_queued', ...taskView(t) });
  dispatch();
  return { task_id: t.id, status: t.status === 'running' ? 'started' : 'queued, starting shortly' };
}

async function stopTask(taskId) {
  const list = taskId != null ? [tasks.get(Number(taskId))].filter(Boolean) : [...tasks.values()];
  let n = 0, watchOnly = 0;
  for (const t of list) {
    // A chat task only stops our watching; the chat itself keeps working (interrupting it is message_chat's job).
    if (t.kind === 'chat' && t.status === 'running') { finishTask(t, { aborted: true, text: '(stopped watching; the chat keeps working)' }); n++; watchOnly++; continue; }
    if (t.status === 'queued') { t.status = 'stopped'; t.report = ''; broadcast({ type: 'task_done', ...taskView(t) }); n++; }
    else if (t.status === 'running') {
      const w = workers[t.worker];
      if (w?.task === t.id) {
        t.cancelled = true; n++; // run() checks this if the session is still being set up
        if (t.phase === 'run') { await cmd(w, { type: 'clear_queue' }).catch(() => {}); await cmd(w, { type: 'abort' }, 60000).catch(() => {}); }
      }
    }
  }
  if (!n) return errResult(fail(taskId != null ? 'not_found' : 'bad_args', taskId != null ? `No running task ${taskId}.` : 'Nothing is running.'));
  return okResult(watchOnly === n ? 'Stopped watching. The chat itself keeps working.' : 'Stopped.', { stopped: n, chat_watch_only: watchOnly, status: 'stopped' });
}

// ---------- existing Feather chats ----------
// The voice can message any Feather chat (any harness) and hear its reply. Feather has no
// harness-neutral "turn finished" event, so a reply counts as done when the chat's latest
// message is assistant text with no tool call and it carries turnEnd, or (no mark) nothing new
// arrives for CHAT_QUIET_MS.

const FEATHER = process.env.FEATHER_URL || 'http://127.0.0.1:3300';
const CHAT_QUIET_MS = Number(process.env.VOICE_CHAT_QUIET_MS) || 8000; // used only when the chat gives no end-of-turn mark
const CHAT_POLL_MS = Number(process.env.VOICE_CHAT_POLL_MS) || 1000;
const CHAT_MAX_MS = 20 * 60 * 1000;

// A tool failure with a code the voice model can act on.
function fail(code, message, extra = {}) { return Object.assign(new Error(message), { code, ...extra }); }

async function feather(pathname, body, { timeoutMs = 20000, messageId } = {}) {
  let res;
  try {
    res = await fetch(FEATHER + pathname, {
      signal: AbortSignal.timeout(timeoutMs),
      ...(body === undefined ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Feather-Message-ID': messageId || crypto.randomUUID() }, body: JSON.stringify(body),
      }),
    });
  } catch (e) {
    throw e.name === 'TimeoutError' ? fail('timeout', `Feather did not answer in ${timeoutMs / 1000} s`) : fail('backend', `Feather is not reachable: ${e.message}`);
  }
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 200);
    try { msg = JSON.parse(text).error || msg; } catch {}
    throw fail(res.status === 409 && /starting/i.test(msg) ? 'starting' : res.status === 404 ? 'not_found' : 'backend', `Feather ${res.status}: ${msg}`);
  }
  return text ? JSON.parse(text) : {};
}

function blocks(m) { return typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content || []); }
function msgText(m) { return blocks(m).filter(b => b.type === 'text').map(b => b.text).join('\n').trim(); }
function isToolResult(m) { const b = blocks(m); return m.role === 'user' && b.length > 0 && b.every(x => x.type === 'tool_result'); }

async function lastMessages(id, n = 12) {
  return (await feather(`/api/sessions/${id}/messages?limit=${n}`)).messages || [];
}

// Busy: the chat's last turn has not ended (a user message or a tool call is the latest).
function looksBusy(msgs, updatedAt) {
  const last = msgs.filter(m => m.role === 'user' || m.role === 'assistant').at(-1);
  if (!last || Date.now() - Date.parse(updatedAt || last.timestamp || 0) > 30 * 60 * 1000) return false;
  return last.role === 'user' || blocks(last).some(b => b.type === 'tool_use');
}

// Chats a person would pick: not the voice workers' own transcripts, not sidecar helpers.
function pickable(s) {
  return !s.chatStandby && !/^\[voice\]/.test(s.title || '') && !/(^|-)voice-agent$/.test(s.projectId || '')
    && !/^(You are a Feather \*\*sidecar|\[feather-sidecar )/.test(s.title || '');
}
const untitled = s => !s.title || s.title === s.id.slice(0, 8);
const STOP = new Set('a an and are about any chat chats feather find for from in is it me my of on one or our search that the this to was we were what where which with you your'.split(' '));
const sessions = async (limit, q) => ((await feather(`/api/sessions?limit=${limit}${q ? `&q=${encodeURIComponent(q)}` : ''}`)).sessions || []).filter(pickable);

const queryWords = q => [...new Set(String(q).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 1 && !STOP.has(w)))];
// A word starts somewhere in the title ("boat" hits "#boat" and "boats", not "sailboat").
const titleHas = (title, w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'iu').test(title || '');

// Feather's search needs every word to match somewhere in a chat. Spoken queries rarely do
// ("disaster kit Amazon" for a chat about emergency supplies), so when the whole query finds
// little, each word is also searched on its own. Chats are ranked by words in the title first
// (a long chat that mentions everything should not beat the chat named for it), then by how
// many words hit the content, plus a bonus for recent use (see chat-rank.js): he means the
// chat from 5 minutes ago far more often than the one from 5 days ago.
async function searchChats(query = '', limit = 20) {
  const q = String(query).trim();
  if (!q) return (await sessions(limit + 15)).filter(s => !untitled(s)).slice(0, limit);
  if (/^[0-9a-f]{8}(-[0-9a-f-]*)?$/i.test(q)) return (await sessions(400)).filter(s => s.id.startsWith(q.toLowerCase())).slice(0, limit);
  const words = queryWords(q);
  if (!words.length) return (await sessions(limit + 15)).filter(s => !untitled(s)).slice(0, limit);
  const score = new Map(), seen = new Map();
  const hit = (s, n) => { score.set(s.id, (score.get(s.id) || 0) + n); if (!seen.has(s.id)) seen.set(s.id, s); };
  (await sessions(limit + 10, words.join(' '))).forEach(s => hit(s, words.length));
  if (seen.size < 3 && words.length > 1) {
    const per = await Promise.all(words.map(w => sessions(15, w).catch(() => [])));
    per.forEach(list => list.forEach(s => hit(s, 1)));
  }
  const at = s => Date.parse(s.updatedAt || 0) || 0;
  const phrase = words.join(' '), now = Date.now();
  for (const s of seen.values()) {
    const t = (s.title || '').toLowerCase();
    hit(s, words.filter(w => titleHas(t, w)).length * 10 + (words.length > 1 && t.includes(phrase) ? 10 : 0) + recencyBonus(s.updatedAt, now));
  }
  return [...seen.values()].sort((a, b) => score.get(b.id) - score.get(a.id) || at(b) - at(a)).slice(0, limit);
}

// The picker's list: cheap, no per-chat transcript reads.
function chatRow(s) {
  return { id: s.id, chat: s.id.slice(0, 8), title: untitled(s) ? '(untitled)' : s.title, agent: s.agent, live: !!s.isActive,
    minutes_since_activity: s.updatedAt ? Math.round((Date.now() - Date.parse(s.updatedAt)) / 60000) : null };
}

async function findChats(query = '') {
  const list = await searchChats(query, 5);
  return Promise.all(list.map(async s => {
    let busy = false;
    try { busy = looksBusy(await lastMessages(s.id, 4), s.updatedAt); } catch {}
    return { chat: s.id.slice(0, 8), id: s.id, title: s.title || '(untitled)', agent: s.agent, busy, updatedAt: s.updatedAt,
      minutes_since_activity: s.updatedAt ? Math.round((Date.now() - Date.parse(s.updatedAt)) / 60000) : null };
  }));
}

// Pick one chat, or refuse: a message must never land in the wrong chat.
// Accepts a full id, a unique id prefix (8+ hex), or a title: an exact match, or the only chat whose title contains the words.
async function resolveChat(chat) {
  const q = String(chat || '').trim();
  const norm = x => String(x || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q)) {
    const d = await feather(`/api/sessions?id=${q.toLowerCase()}`);
    const s = (d.sessions || []).find(x => x.id === q.toLowerCase());
    if (!s) throw fail('not_found', `No Feather chat has the id ${q}. Nothing was done.`);
    let busy = false;
    try { busy = looksBusy(await lastMessages(s.id, 4), s.updatedAt); } catch {}
    return { chat: s.id.slice(0, 8), id: s.id, title: s.title || '(untitled)', agent: s.agent, busy, updatedAt: s.updatedAt,
      minutes_since_activity: s.updatedAt ? Math.round((Date.now() - Date.parse(s.updatedAt)) / 60000) : null };
  }
  // An id prefix (what find_chat hands out): match on the id, not on text that mentions it.
  if (/^[0-9a-f]{8,}$/i.test(q)) {
    const byId = (await searchChats(q, 50)).filter(c => c.id.startsWith(q.toLowerCase()));
    if (byId.length === 1) return resolveChat(byId[0].id);
  }
  const found = await findChats(q);
  if (/^[0-9a-f]{8}(-[0-9a-f-]*)?$/i.test(q) && found.length === 1) return found[0];
  const exact = found.filter(c => norm(c.title) === norm(q));
  if (exact.length === 1) return exact[0];
  const named = found.filter(c => norm(c.title).includes(norm(q).replace(/^#/, '')));
  if (named.length === 1 && !/^[0-9a-f]{8,}$/i.test(q)) return named[0];
  if (named.length > 1 && !/^[0-9a-f]{8,}$/i.test(q) && clearlyNewest(named)) return clearlyNewest(named);
  // "the Alexa chat": the one chat whose title has every word he said.
  const words = queryWords(q);
  const titled = found.filter(c => words.length && words.every(w => titleHas(c.title, w)));
  if (titled.length === 1) return titled[0];
  if (titled.length > 1 && clearlyNewest(titled)) return clearlyNewest(titled);
  if (!found.length) throw fail('not_found', `No Feather chat matches "${q}". Nothing was sent.`);
  throw fail('ambiguous_chat', `"${q}" matches more than one chat, so nothing was done. Ask him which one, then pass its chat id.`,
    { choices: found.map(c => ({ chat: c.chat, title: c.title, busy: c.busy, minutes_since_activity: c.minutes_since_activity })) });
}

// Send as Allan. The message id comes from the voice call id, so a retried call is delivered once.
// On failure, say what did happen: an interrupt may have gone through, a timed-out send may still arrive.
async function sendTo(id, text, callId, interrupted) {
  try {
    await feather(`/api/sessions/${id}/send`, { text }, { timeoutMs: 30_000, messageId: callId ? opId(callId, 'send') : undefined });
  } catch (e) {
    const what = e.code === 'timeout' ? 'the send timed out, so it may still arrive. Check with read_chat before sending again.' : `the send failed (${e.message}).`;
    throw fail(e.code || 'backend', interrupted ? `I interrupted the chat, but ${what}` : what[0].toUpperCase() + what.slice(1));
  }
}

async function messageChat(chat, message, interrupt, callId) {
  const c = await resolveChat(chat);
  const ref = chatRef(c.id, c.title);
  if (interrupt) await feather(`/api/sessions/${c.id}/interrupt`, {});
  // A chat that is still replying to an earlier message keeps one task; the new message joins it.
  const open = [...tasks.values()].find(x => x.kind === 'chat' && x.chatId === c.id && x.status === 'running');
  if (open) {
    await sendTo(c.id, message, callId, interrupt);
    open.request += ` → ${message}`;
    broadcast({ type: 'task_start', ...taskView(open) });
    return okResult(interrupt ? 'Interrupted it and sent.' : 'Sent.', { task_id: open.id, chat: ref, status: 'sent' });
  }
  const prior = await lastMessages(c.id, 1);
  const sentAt = Date.now();
  await sendTo(c.id, message, callId, interrupt);
  const t = newChatTask(c.id, c.title, `→ ${c.title}: ${message}`, { startedAt: sentAt, afterUuid: prior.at(-1)?.uuid || null });
  watchChat(t);
  return okResult(c.busy && !interrupt ? 'Sent. It is busy, so it will read it after its current step.' : 'Sent.', { task_id: t.id, chat: ref, status: 'sent' });
}

function newChatTask(chatId, chatTitle, request, extra = {}) {
  const t = { id: nextTaskId++, kind: 'chat', chatId, chatTitle, request, worker: null, status: 'running', startedAt: Date.now(),
    seconds: 0, tools: [], text: '', report: '', error: null, afterUuid: null, ...extra };
  tasks.set(t.id, t);
  if (tasks.size > 50) tasks.delete(tasks.keys().next().value);
  broadcast({ type: 'task_start', ...taskView(t) });
  return t;
}

// Poll the chat until its reply settles, streaming its tool calls and text to the task card.
async function watchChat(t) {
  const run = t.run = (t.run || 0) + 1;
  const began = Date.now();
  let seen = new Set(), lastChange = Date.now();
  while (t.status === 'running' && t.run === run) {
    await new Promise(r => setTimeout(r, CHAT_POLL_MS));
    if (t.status !== 'running' || t.run !== run) return;
    let msgs;
    try { msgs = await lastMessages(t.chatId, 30); } catch {
      if (Date.now() - t.startedAt > CHAT_MAX_MS) return finishTask(t, { error: 'Feather stopped answering while I waited for the reply', code: 'timeout' });
      continue;
    }
    // A new chat: count only what comes after our first message, never its setup text.
    if (t.matchText) {
      const mine = msgs.find(m => m.role === 'user' && msgText(m).includes(t.matchText));
      if (mine) { t.afterUuid = mine.uuid; t.matchText = null; }
      else if (Date.now() - began < 60_000) continue;
      else t.matchText = null; // not found (another message shape): fall back to timestamps
    }
    const start = msgs.findIndex(m => m.uuid === t.afterUuid);
    const fresh = (start >= 0 ? msgs.slice(start + 1) : msgs.filter(m => Date.parse(m.timestamp) >= t.startedAt - 2000))
      .filter(m => m.role === 'assistant' || m.role === 'user');
    for (const m of fresh) {
      if (seen.has(m.uuid)) continue;
      seen.add(m.uuid); lastChange = Date.now();
      for (const b of blocks(m)) {
        if (b.type === 'tool_use') { const label = toolLabel(b.name, b.input); t.tools.push(label); broadcast({ type: 'task_tool', id: t.id, label }); }
      }
      const txt = m.role === 'assistant' ? msgText(m) : '';
      if (txt) { t.text = txt; broadcast({ type: 'task_text_reset', id: t.id }); broadcast({ type: 'task_delta', id: t.id, delta: txt.slice(-1200) }); }
    }
    const last = fresh.filter(m => !isToolResult(m)).at(-1);
    const settled = last?.role === 'assistant' && msgText(last) && !blocks(last).some(b => b.type === 'tool_use');
    // Feather marks the message that ends a turn (Claude, OMP, pi). Trust it once the chat has read
    // our message; without the mark (Codex), wait for quiet as before.
    const mine = fresh.findIndex(m => m.role === 'user' && !isToolResult(m));
    const ended = settled && last.turnEnd && mine >= 0 && fresh.indexOf(last) > mine;
    if (settled && (ended || Date.now() - lastChange >= CHAT_QUIET_MS)) {
      const replies = fresh.filter(m => m.role === 'assistant').map(msgText).filter(Boolean);
      return finishTask(t, { text: replies.slice(-2).join('\n\n') });
    }
    if (Date.now() - t.startedAt > CHAT_MAX_MS) return finishTask(t, { text: `(${t.chatTitle} is still working after 20 minutes; its latest words: ${t.text.slice(-400) || 'none'})` });
  }
}

// ---------- new chats ----------
// create_chat calls Feather directly: no LLM in the path. With no options, POST /api/chats hands
// out a warm standby chat at once; asking for another agent means a cold start (about 10-60 s).
// The task goes in as a normal first message, the same as Allan typing it: the chat does not start
// ongoing work on its own. The voice call id keys the whole operation, so a retried call never
// makes a second chat or sends the task twice.

const createOps = new Map();   // call id -> { fp, at, promise, unknown?, task?, resend? }
const opId = (key, suffix) => `voice-${String(key).replace(/[^a-zA-Z0-9_-]/g, '').slice(-80)}-${suffix}`;

function createChat(args, callId) {
  const task = String(args.task || '').trim().slice(0, 20000);
  const title = String(args.title || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  const agent = args.agent === 'codex' ? 'codex' : null;
  const fp = JSON.stringify([task, title, agent]);
  for (const o of createOps.values()) if (Date.now() - o.at > 3600_000) createOps.delete(o.key);
  const op = callId && createOps.get(callId);
  if (op) {
    if (op.fp !== fp) return errResult(fail('bad_args', 'That call id was already used for a different new chat.'));
    // The first message failed to send: send it again, with the same message id, so it lands once.
    if (op.task?.sendFailed) return op.resend();
    return op.promise;
  }
  // Without a call id to go by, the same task twice within 15 s is the voice model repeating itself.
  // So is any repeat of a create whose outcome is unknown (it timed out; the chat may exist).
  for (const o of createOps.values())
    if (o.fp === fp && (o.unknown ? Date.now() - o.at < 60_000 : task && Date.now() - o.at < 15_000)) return o.promise;
  const key = callId || crypto.randomUUID().replace(/-/g, '');
  const n = { key, fp, at: Date.now() };
  n.promise = doCreateChat({ task, title, agent }, key, n).then(r => {
    if (!r.ok && !r.chat) {
      if (r.error.code === 'timeout') n.unknown = true; // a retry with the same call id reuses the same Feather requestId
      else createOps.delete(key);
    }
    return r;
  });
  createOps.set(key, n);
  return n.promise;
}

async function doCreateChat({ task, title, agent }, key, op) {
  let c;
  try {
    c = await feather('/api/chats', { requestId: opId(key, 'create'), ...(agent ? { agent } : {}) }, { timeoutMs: 30_000 });
  } catch (e) {
    if (e.code === 'timeout') e.message = 'Feather did not answer in time, so the chat may or may not exist. Check with find_chat before trying again.';
    return errResult(e);
  }
  if (c.status === 'failed') return errResult(fail('backend', `Feather could not start the chat: ${c.error || 'startup failed'}`));
  const starting = c.status === 'starting';
  let renamed = !title || starting;
  if (title && !starting) renamed = await feather(`/api/sessions/${c.id}/rename`, { title }).then(() => true, () => false);
  const chat = chatRef(c.id, title && renamed ? title : 'New chat');
  const note = renamed ? '' : ` I could not name it "${title}".`;
  if (!task) {
    if (!starting) return okResult(`Started ${title && renamed ? title : 'a new chat'}.${note} What should it work on?`, { chat, status: 'ready' });
    // A cold start: track it as a task, so he hears when it is ready, or that it failed.
    const t = newChatTask(c.id, chat.title, `new chat${title ? ` "${title}"` : ''}: starting`);
    finishStartup(t, c.id, title);
    return okResult('Starting a new chat; I will tell you when it is ready.', { chat, task_id: t.id, status: 'starting' });
  }
  const t = newChatTask(c.id, chat.title, `new chat${title ? ` "${title}"` : ''}: ${task}`, { matchText: task.split('\n')[0].slice(0, 50) });
  op.task = t;
  op.resend = () => {
    Object.assign(t, { sendFailed: false, status: 'running', error: null, report: '', startedAt: Date.now() });
    broadcast({ type: 'task_start', ...taskView(t) });
    sendFirstMessage(t, c.id, task, title, key);
    return okResult('Sending it the task again.', { chat, task_id: t.id, status: 'sending' });
  };
  sendFirstMessage(t, c.id, task, title, key);
  return okResult(`Started ${title && renamed ? title : 'a new chat'}; sending it the task.${note}`, { chat, task_id: t.id, status: 'sending' });
}

// The first message runs in the background: Feather's /send waits (up to 180 s) for a cold chat to finish starting.
// A failure ends the task with an error; the same create_chat call id then retries the send.
async function sendFirstMessage(t, id, task, title, key) {
  const text = title ? `${task}\n\n(Allan named this chat "${title}". Keep that title.)` : task;
  try {
    await feather(`/api/sessions/${id}/send`, { text }, { timeoutMs: 200_000, messageId: opId(key, 'send') });
  } catch (e) {
    t.sendFailed = true;
    return finishTask(t, { error: `${e.code === 'timeout' ? 'The task send timed out and may still arrive' : `The task did not send: ${e.message}`}. The chat exists (${id.slice(0, 8)}).`, code: e.code || 'backend' });
  }
  if (title) await feather(`/api/sessions/${id}/rename`, { title }).catch(() => {});
  watchChat(t);
}

async function finishStartup(t, id, title) {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline && t.status === 'running') {
    await new Promise(r => setTimeout(r, 2000));
    let s;
    try { s = await feather(`/api/chats/${id}/status`); } catch (e) {
      if (e.code === 'not_found') return finishTask(t, { error: 'The new chat is gone; it was deleted while starting.', code: 'not_found' });
      continue;
    }
    if (s.status === 'failed') return finishTask(t, { error: `The new chat failed to start: ${s.error || 'startup failed'}`, code: 'backend' });
    if (s.status === 'ready') {
      const named = !title || await feather(`/api/sessions/${id}/rename`, { title }).then(() => true, () => false);
      return finishTask(t, { text: `${title || 'The new chat'} is ready.${named ? '' : ` I could not name it "${title}".`}` });
    }
  }
  if (t.status === 'running') finishTask(t, { error: 'The new chat did not finish starting in 3 minutes.', code: 'timeout' });
}

// ---------- reading a chat ----------

function tmuxScreen(id, lines = 25) {
  try {
    return execFileSync('tmux', ['capture-pane', '-p', '-J', '-t', `feather-${id.slice(0, 8)}`, '-S', `-${lines}`], { encoding: 'utf8', timeout: 3000 })
      .replace(/\n{3,}/g, '\n\n').trim().slice(-1500);
  } catch { return null; }
}

// "What's waiting on me": chats from the last day whose turn has ended with the agent's words,
// so the next move is his. Feather keeps no read marks, so a chat he already read still counts
// until he answers it. Chats still working are listed apart.
async function waitingChats(hours = 24) {
  const since = Date.now() - hours * 3600_000;
  const recent = (await sessions(40)).filter(s => !untitled(s) && s.title !== 'New chat' && Date.parse(s.updatedAt || 0) > since).slice(0, 20);
  const rows = await Promise.all(recent.map(async s => {
    const msgs = await lastMessages(s.id, 6).catch(() => []);
    const minutes = Math.round((Date.now() - Date.parse(s.updatedAt)) / 60000);
    const wf = s.workflow?.summary ? { phase: s.workflow.phase, summary: s.workflow.summary, next: s.workflow.next } : null;
    if (looksBusy(msgs, s.updatedAt)) return { kind: 'working', chat: s.id.slice(0, 8), title: s.title, minutes_since_activity: minutes, ...(wf ? { workflow: wf } : {}) };
    const last = msgs.filter(m => (m.role === 'user' || m.role === 'assistant') && !isToolResult(m)).at(-1);
    if (last?.role !== 'assistant') return null;
    const text = msgText(last);
    if (!text) return null;
    const tail = text.slice(-400);
    return { kind: 'waiting', chat: s.id.slice(0, 8), title: s.title, minutes_since_activity: minutes,
      asks_him: /\?\s*$/.test(text) || s.workflow?.phase === 'blocked', last_words: tail.length < text.length ? '…' + tail : tail, ...(wf ? { workflow: wf } : {}) };
  }));
  const waiting = rows.filter(r => r?.kind === 'waiting').slice(0, 8), working = rows.filter(r => r?.kind === 'working');
  const say = waiting.length ? `${waiting.length} chat${waiting.length > 1 ? 's' : ''} waiting on him${working.length ? `, ${working.length} still working` : ''}.`
    : working.length ? `Nothing waiting on him; ${working.length} still working.` : 'Nothing waiting on him.';
  return okResult(say, { waiting: waiting.map(({ kind, ...r }) => r), working: working.map(({ kind, ...r }) => r) });
}

// Pages he asked to see. Saved as Markdown files, shown through api/view, kept for later.
const PAGES = process.env.VOICE_PAGES_DIR || join(HOME, '.local/state/voice-web/pages');
// The voice page lives at …/voice/; a file link opens through its api/view.
const viewUrl = p => `api/view?path=${encodeURIComponent(p)}`;

function showPage(title, markdown) {
  mkdirSync(PAGES, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'page';
  const file = join(PAGES, `${stamp}-${slug}.md`);
  writeFileSync(file, `# ${title}\n\n${markdown.replace(/^#\s+.*\n+/, '')}\n`);
  const url = viewUrl(file);
  memory.add('event', `Page shown: "${title}" [${title}](${file})`);
  broadcast({ type: 'page', title, url, path: file });
  return okResult('It is on his screen.', { title, url });
}

// Files a page may open: anything in his home folder, like Feather's own file viewer.
function viewable(raw) {
  const p = resolvePath(String(raw || ''));
  if (!p.startsWith(HOME + '/') || p.includes('\0')) return null;
  try { return statSync(p).isFile() ? p : null; } catch { return null; }
}

function viewFile(res, raw) {
  const p = viewable(raw);
  if (!p) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found'); }
  const ext = extname(p).toLowerCase();
  if (['.md', '.markdown', '.txt'].includes(ext)) {
    const text = readFileSync(p, 'utf8');
    const md = ext === '.txt' ? '```\n' + text + '\n```' : text;
    const title = (text.match(/^#\s+(.+)$/m) || [])[1] || basename(p);
    const link = u => u.startsWith('/') ? `view?path=${encodeURIComponent(u)}` : /^(https?:|mailto:|#)/i.test(u) ? u : `view?path=${encodeURIComponent(resolvePath(p, '..', u))}`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src * data:" });
    return res.end(pageHtml(title, mdToHtml(md, { link })));
  }
  // HTML and everything else: Feather's live file route, so scripts and relative assets work.
  res.writeHead(302, { Location: '/api/page' + p.split('/').map(encodeURIComponent).join('/') });
  res.end();
}

async function readChat(chat) {
  const c = await resolveChat(chat);
  const msgs = await lastMessages(c.id, 16);
  const said = msgs.filter(m => (m.role === 'user' || m.role === 'assistant') && !isToolResult(m))
    .map(m => { const t = msgText(m); return t ? `${m.role === 'user' ? 'Allan' : 'Chat'}: ${t.slice(0, 700)}` : null; })
    .filter(Boolean).slice(-6).join('\n\n').slice(-3500);
  // A chat deep in a long run may have only tool steps in its latest messages: say what it is doing.
  const lastTool = msgs.flatMap(m => m.role === 'assistant' ? blocks(m).filter(b => b.type === 'tool_use') : []).at(-1);
  const doing = lastTool ? `${lastTool.name}: ${String(lastTool.input?.i || lastTool.input?.description || lastTool.input?.command || JSON.stringify(lastTool.input || {})).slice(0, 300)}` : null;
  // Chats on ongoing work report their own state (objective, phase, summary, next). It is the best short answer.
  let workflow = null;
  try {
    const wf = (await feather(`/api/sessions?id=${c.id}`)).sessions?.find(x => x.id === c.id)?.workflow;
    if (wf?.objective || wf?.summary) workflow = { phase: wf.phase, objective: wf.objective, summary: wf.summary, next: wf.next, updated: wf.updatedAt };
  } catch {}
  const gist = workflow?.summary ? ` ${workflow.summary}` : '';
  return okResult(`${c.title} is ${c.busy ? 'busy' : 'idle'}${workflow?.phase ? `, phase ${workflow.phase}` : ''}.${gist}`, {
    chat: chatRef(c.id, c.title), busy: c.busy, minutes_since_activity: c.minutes_since_activity,
    messages: said || (doing ? '(no words in its latest messages; it is running tools)' : '(no messages yet)'),
    ...(doing ? { latest_step: doing } : {}), ...(workflow ? { workflow } : {}),
    ...(c.busy ? { screen: tmuxScreen(c.id) } : {}),
  });
}

// ---------- tool router ----------
// Every voice tool returns { ok: true, say, ...data } or { ok: false, say, error: { code, message, retryable, choices? }, chat? }.
// Codes: bad_args, not_found, ambiguous_chat, starting, timeout, refused, backend.

const RETRYABLE = new Set(['timeout', 'starting', 'backend']);
function okResult(say, data = {}) { return { ok: true, say, ...data }; }
function errResult(e) {
  const code = e.code || 'backend';
  return { ok: false, say: e.message, error: { code, message: e.message, retryable: RETRYABLE.has(code), ...(e.choices ? { choices: e.choices } : {}) },
    ...(e.chat ? { chat: e.chat } : {}) };
}
function chatRef(id, title) { return { id, title: title || '(untitled)', url: `/#${id}` }; }
function need(args, ...keys) {
  for (const k of keys) if (typeof args[k] !== 'string' || !args[k].trim()) throw fail('bad_args', `${k} is required`);
}

function statusView() {
  return recentTasks().map(t => ({ id: t.id, kind: t.kind, request: t.request.slice(0, 200), status: t.status, seconds: t.seconds,
    ...(t.status === 'running' ? { recent_tools: t.tools, partial: t.text.slice(-400) } : { result: t.report.slice(-600) }),
    ...(t.error ? { error: t.error } : {}) }));
}

const HANDLERS = {
  async ask_feather(a, callId) {
    need(a, 'request');
    const r = await ask(a.request.slice(0, 20000), a.task_id, !!a.steer, callId);
    return okResult('On it.', r);
  },
  create_chat: (a, callId) => createChat(a, callId),
  async message_chat(a, callId, picked) { need(a, 'message'); return messageChat(chatArg(a, picked), a.message.slice(0, 20000), !!a.interrupt, callId); },
  async read_chat(a, callId, picked) { return readChat(chatArg(a, picked)); },
  async waiting_chats() { return waitingChats(); },
  async show_page(a) { need(a, 'title'); need(a, 'markdown'); return showPage(String(a.title).slice(0, 120), String(a.markdown).slice(0, 200_000)); },
  async pick_chat(a) {
    need(a, 'chat');
    const c = await resolveChat(a.chat);
    return okResult(`Picked ${c.title}.`, { picked: { id: c.id, title: c.title }, busy: c.busy });
  },
  async find_chat(a) {
    const chats = await findChats(a.query || '');
    return okResult(chats.length ? `${chats.length} chat${chats.length > 1 ? 's' : ''} found.` : 'No chats match.',
      { chats: chats.map(c => ({ ...c, url: `/#${c.id}` })) });
  },
  async feather_status() {
    const list = statusView();
    const running = list.filter(t => t.status === 'running' || t.status === 'queued').length;
    return okResult(running ? `${running} task${running > 1 ? 's' : ''} running.` : 'Nothing running.', { tasks: list });
  },
  async stop_feather(a) { return stopTask(a.task_id); },
  async search_history(a) {
    need(a, 'query');
    const hits = memory.search(a.query);
    return okResult(hits.length ? `${hits.length} match${hits.length > 1 ? 'es' : ''}, newest first.` : 'Nothing matches.', { matches: hits });
  },
};

// A retried call id gets the first success back instead of acting twice. A failure is not kept:
// the retry runs again, and its sends reuse the same message id, so Feather delivers them once.
const callMemo = new Map();   // "tool:call id" -> { at, promise }
const MEMO_TOOLS = new Set(['ask_feather', 'message_chat']);

// No chat named: the one he picked on the page.
function chatArg(a, picked) {
  const c = typeof a.chat === 'string' ? a.chat.trim() : '';
  if (c && !/^(it|this|that|the chat|this chat|that chat|picked|current|the picked chat)$/i.test(c)) return c;
  if (picked) return picked;
  throw fail('bad_args', 'No chat is picked and none was named. Ask him which chat.');
}

async function runTool(name, args, callId, picked) {
  const h = HANDLERS[name];
  if (!h) return errResult(fail('bad_args', `unknown tool ${name}`));
  const memoKey = callId && MEMO_TOOLS.has(name) ? `${name}:${callId}` : null;
  if (memoKey && callMemo.has(memoKey)) return callMemo.get(memoKey).promise;
  const a = args && typeof args === 'object' ? args : {};
  const promise = (async () => {
    let r;
    try { r = await h(a, callId, picked || memory.picked?.id || null); }
    catch (e) { r = errResult(e); }
    // The chat he just used becomes the picked chat: "we just established it" must hold.
    const c = r.ok && (r.picked || (['message_chat', 'read_chat', 'create_chat'].includes(name) && r.chat));
    if (c) setPicked(c, name);
    if (!['feather_status', 'search_history'].includes(name))
      memory.add('tool', `${name}(${JSON.stringify(a).slice(0, 300)}) → ${r.ok ? '' : 'FAILED: '}${r.say}${r.chat?.title ? ` [${r.chat.title}]` : ''}`);
    return r;
  })();
  if (memoKey) {
    callMemo.set(memoKey, { at: Date.now(), promise });
    for (const [k, m] of callMemo) if (Date.now() - m.at > 3600_000) callMemo.delete(k);
    promise.then(r => { if (!r.ok) callMemo.delete(memoKey); });
  }
  return promise;
}

// ---------- HTTP ----------

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > 100_000) req.destroy(); });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname.replace(/^\/voice(?=\/|$)/, '') || '/';
  try {
    if (req.method === 'POST') {
      // Only same-site pages may POST (the Authelia cookie would otherwise ride along).
      const site = req.headers['sec-fetch-site'];
      if (site && site !== 'same-origin' && site !== 'none') return send(res, 403, { error: 'cross-site request' });
    }
    if (path === '/api/config' && req.method === 'GET') return send(res, 200, { engine: ENGINE, live_model: LIVE_MODEL, realtime_model: MODEL, brain: BRAIN_MODEL, picked: memory.picked,
      voices: { live: LIVE_VOICES, realtime: REALTIME_VOICES }, default_voice: { live: LIVE_VOICE, realtime: VOICE } });
    if (path === '/api/session' && req.method === 'POST') return send(res, 200, { ...(await mint((await readBody(req).catch(() => ({}))).voice)), context: memory.transcript(30), picked: memory.picked });
    if (path === '/api/live' && req.method === 'POST') {
      const { sdp, voice, page } = await readBody(req);
      if (typeof sdp !== 'string' || !sdp.includes('m=audio')) return send(res, 400, { error: 'sdp offer required' });
      try { const r = await startLive(sdp, voice); broadcast({ type: 'call_started', page: typeof page === 'string' ? page.slice(0, 20) : null }); return send(res, 200, r); } catch (e) { return send(res, 502, { error: e.message }); }
    }
    if (path === '/api/delegate' && req.method === 'POST') {
      const { text, heard, id } = await readBody(req);
      if (typeof text !== 'string' || !text.trim()) return send(res, 400, { error: 'text required' });
      try { return send(res, 200, await delegate(text.slice(0, 4000), typeof heard === 'string' ? heard.slice(0, 4000) : '', typeof id === 'string' ? id.slice(0, 80) : null)); }
      catch (e) { return send(res, 200, { say: 'The backend did not answer, so nothing was done.', error: e.message, calls: [] }); }
    }
    if (path === '/api/memory' && req.method === 'POST') {
      const { role, text, key } = await readBody(req);
      if (!['user', 'assistant'].includes(role)) return send(res, 400, { error: 'role must be user or assistant' });
      memory.add(role, String(text || '').slice(0, 4000), typeof key === 'string' ? { key: key.slice(0, 120) } : {});
      return send(res, 200, { ok: true });
    }
    if (path === '/api/pick' && req.method === 'POST') {
      const { id, title } = await readBody(req);
      setPicked(typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? { id: id.toLowerCase(), title: String(title || '(untitled)').slice(0, 120) } : null, 'picked on screen');
      return send(res, 200, { ok: true, picked: memory.picked });
    }
    if (path === '/api/view' && req.method === 'GET') return viewFile(res, url.searchParams.get('path'));
    if (path === '/api/history' && req.method === 'GET') {
      const n = Math.min(Number(url.searchParams.get('n')) || 40, 200);
      // What the page shows after a refresh: spoken turns and chat replies, oldest first.
      const shown = memory._entries().filter(e => e.role === 'user' || e.role === 'assistant' || (e.role === 'event' && /^(Reply from|Feather task|Page shown)/.test(e.text)));
      return send(res, 200, { transcript: memory.transcript(n), picked: memory.picked, entries: shown.slice(-n).map(e => ({ at: e.at, role: e.role, text: e.text })) });
    }
    if (path === '/api/ask' && req.method === 'POST') {
      const { request, task_id, steer } = await readBody(req);
      if (!request || typeof request !== 'string') return send(res, 400, { error: 'request required' });
      return send(res, 200, await ask(request.slice(0, 20000), task_id, !!steer));
    }
    if (path === '/api/tool' && req.method === 'POST') {
      const { name, args, call_id, picked } = await readBody(req);
      const pid = typeof picked === 'string' && /^[0-9a-f-]{36}$/i.test(picked) ? picked.toLowerCase() : null;
      return send(res, 200, await runTool(String(name || ''), args, typeof call_id === 'string' ? call_id : null, pid));
    }
    if (path === '/api/chats' && req.method === 'GET') {
      const q = (url.searchParams.get('q') || '').slice(0, 200);
      try {
        return send(res, 200, { chats: (await searchChats(q, 25)).map(chatRow) });
      } catch (e) { return send(res, 502, { error: e.message }); }
    }
    if (path === '/api/stop' && req.method === 'POST') {
      const { task_id } = await readBody(req);
      return send(res, 200, await stopTask(task_id));
    }
    if (path === '/api/tasks' && req.method === 'GET') return send(res, 200, { ...poolView(), tasks: recentTasks() });
    if (path === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`data: ${JSON.stringify({ type: 'hello', ...poolView(), tasks: recentTasks(), picked: memory.picked })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    if (path === '/api/debug' && req.method === 'GET') return send(res, 200, ENGINE === 'live'
      ? { model: `${LIVE_MODEL} + brain ${BRAIN_MODEL}`, voice: LIVE_VOICE, agent: AGENT_MODEL, instructions: `${LIVE_INSTRUCTIONS}\n\n--- brain ---\n\n${BRAIN_INSTRUCTIONS}`, tools: TOOLS }
      : { model: MODEL, voice: VOICE, agent: AGENT_MODEL, instructions: INSTRUCTIONS, tools: TOOLS });
    if (path === '/api/debug/log' && req.method === 'POST') {
      const entry = await readBody(req);
      mkdirSync(join(HOME, '.local/state/voice-web'), { recursive: true });
      appendFileSync(DEBUG_LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }).slice(0, 20000) + '\n');
      return send(res, 200, { ok: true });
    }
    if (path === '/healthz') return send(res, 200, { ok: true, ...poolView() });
    if (req.method === 'GET') {
      const file = path === '/' ? '/index.html' : path;
      const full = join(DIR, 'public', file);
      if (!full.startsWith(join(DIR, 'public')) || !existsSync(full)) return send(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': TYPES[extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      return res.end(readFileSync(full));
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error('[http]', path, e.message);
    send(res, 500, { error: e.message });
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`voice-web on 127.0.0.1:${PORT}, engine ${ENGINE} (${ENGINE === 'live' ? `${LIVE_MODEL}, brain ${BRAIN_MODEL}` : MODEL}), agent ${AGENT_MODEL}, up to ${MAX_WORKERS} workers`));
newWorker(); // one worker stays warm; more start when tasks overlap
