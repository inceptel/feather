import { For, Show, createEffect, createMemo, createSignal } from 'solid-js'
import { Check, ChevronDown, MessageCircleQuestion } from 'lucide-solid'
import type { CodexQuestion } from '../lib/chatTimeline'
import { readDraft, writeDraft, clearSentDraft } from '../lib/drafts'
import { answerText, composeReply, questionId, restoreAnswers,
  type Answer, type AnswerSender, type QuestionState } from '../lib/questionReplies'
import '../styles/questions.css'

export function QuestionCard(props: {
  sessionId: string
  callId: string
  questions: CodexQuestion[]
  states: QuestionState[]
  send?: AnswerSender
}) {
  const { sessionId, callId, questions } = props
  const anchor = questionId(callId)
  const draftKey = sessionId + '.' + anchor
  const initial = readDraft(draftKey)
  const [answers, setAnswers] = createSignal(restoreAnswers(questions, initial))
  const [expanded, setExpanded] = createSignal(!!initial)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const [saved, setSaved] = createSignal(true)
  const available = (i: number) => props.states[i] === 'open' || props.states[i] === 'earlier'
  const remaining = createMemo(() => questions.map((_, i) => i).filter(available))
  const count = createMemo(() => remaining().filter(i => answerText(answers()[i])).length)
  const sent = () => props.states.length > 0 && props.states.every(s => s === 'sent' || s === 'answered')
  const confirmed = () => props.states.length > 0 && props.states.every(s => s === 'answered')
  const editable = () => !!props.send && !sent() && (props.states.includes('open') || expanded())
  const multiple = questions.length > 1

  createEffect(() => {
    if (confirmed()) clearSentDraft(draftKey, JSON.stringify(answers()))
  })

  function edit(i: number, patch: Partial<Answer>) {
    if (!editable() || !available(i) || busy()) return
    const next = answers().map((a, n) => n === i ? { ...a, ...patch } : a)
    setAnswers(next)
    setExpanded(true)
    setError('')
    setSaved(writeDraft(draftKey, next.some(a => a.choice || a.text) ? JSON.stringify(next) : ''))
  }

  async function submit() {
    const send = props.send
    if (!send || !editable() || busy() || props.sessionId !== sessionId) return
    const text = composeReply(callId, questions, answers(), remaining())
    if (!text) return
    setBusy(true)
    setExpanded(true)
    setError('')
    try {
      // The server scopes receipts by chat. Retrying, even on another device,
      // can only submit this request once while its receipt is retained.
      await send(sessionId, text, anchor)
    } catch (e) {
      const why = e instanceof Error ? e.message : ''
      setError(why.includes('message id already used')
        ? 'Another answer was already sent. Refresh this chat to check it.'
        : 'Couldn’t confirm delivery. Your answer is still here.' + (why ? ' ' + why : ''))
    } finally { setBusy(false) }
  }

  return <section class="codex-questions" id={anchor} aria-label="Questions from Codex" tabIndex={-1}>
    <div class="question-header">
      <MessageCircleQuestion size={17} aria-hidden="true"/>
      <strong>{multiple ? questions.length + ' questions' : 'Question'} from Codex</strong>
    </div>
    <Show when={editable() || (busy() && !confirmed())} fallback={<>
      <For each={questions}>{q => <div class="question-summary">
        <div>{q.title}</div>
        <Show when={q.options?.length}><ul><For each={q.options}>{o => <li>{o}</li>}</For></ul></Show>
      </div>}</For>
      <Show when={sent()} fallback={
        <Show when={props.send}>
          <button type="button" class="btn question-reply" onClick={() => setExpanded(true)}>
            Reply here <ChevronDown size={16} aria-hidden="true"/>
          </button>
        </Show>
      }>
        <span class="question-status" role="status"><Check size={16} aria-hidden="true"/>
          {confirmed() ? 'Answered in chat' : 'Sent · waiting for confirmation'}
        </span>
      </Show>
    </>}>
      <For each={questions}>{(q, i) => {
        const answer = () => answers()[i()]
        return <Show when={available(i()) || (busy() && props.states[i()] === 'sent')} fallback={
          <div class="question-summary">
            <div>{q.title}</div>
            <span class="question-status"><Check size={16} aria-hidden="true"/>Answered in chat</span>
          </div>
        }><fieldset disabled={busy()}>
          <legend>{multiple ? (i() + 1) + '. ' : ''}{q.title}</legend>
          <For each={q.options}>{option => {
            const selected = () => answer().choice === option
            return <button type="button" class="question-choice" aria-pressed={selected()}
              onClick={() => edit(i(), { choice: selected() ? '' : option })}>
              <span class="choice-mark" aria-hidden="true"><Show when={selected()}><Check size={14}/></Show></span>
              <span>{option}</span>
            </button>
          }}</For>
          <textarea rows={2} aria-label={multiple ? 'Answer ' + (i() + 1) : 'Your answer'}
            placeholder={answer().choice ? 'Add a note (optional)' : q.options?.length ? 'Or write your own answer' : 'Write your answer'}
            value={answer().text} onInput={e => edit(i(), { text: e.currentTarget.value })}/>
        </fieldset></Show>
      }}</For>
      <Show when={!saved()}><span role="alert">This draft is only available until you leave the chat.</span></Show>
      <Show when={error()}><span role="alert">{error()}</span></Show>
      <div class="question-actions">
        <span>{remaining().length > 1 ? count() + ' of ' + remaining().length + ' ready' : ''}</span>
        <button type="button" class="btn btn-primary" disabled={busy() || !remaining().length || count() !== remaining().length}
          onClick={() => void submit()}>
          {busy() ? 'Sending…' : error() ? 'Retry' : remaining().length > 1 ? 'Send answers' : 'Send answer'}
        </button>
      </div>
    </Show>
  </section>
}

export function QuestionJump(props: { states: Map<string, QuestionState[]>; enabled: boolean }) {
  const pending = createMemo(() => [...props.states].filter(([, states]) => states.includes('open')).map(([id]) => id))
  const total = createMemo(() => [...props.states.values()].reduce((n, states) =>
    n + states.filter(s => s === 'open').length, 0))
  let last = ''
  function jump() {
    const ids = pending()
    last = ids[(ids.indexOf(last) + 1) % ids.length]
    const target = document.querySelector<HTMLElement>('.codex-questions[id="' + CSS.escape(questionId(last)) + '"]')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'start' })
  }
  return <Show when={props.enabled && pending().length}>
    <button class="question-jump" type="button" onClick={jump} aria-live="polite">
      <MessageCircleQuestion size={16} aria-hidden="true"/>
      {pending().length > 1 ? total() + ' questions · Go to next' : total() > 1 ? 'Go to questions' : 'Go to question'}
    </button>
  </Show>
}
