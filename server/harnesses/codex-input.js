import { httpError } from '../config.js'
import { pause, tmuxCapture, tmuxPaneTarget, tmuxRun } from '../tmux.js'

function inPicker(screen) {
  // At narrow widths the same footer wraps onto three lines. A queued
  // question above the main input only shows "shift+← to answer".
  const footer = screen.trimEnd().split('\n').slice(-5).join(' ').replace(/\s+/g, ' ')
  return /shift\+→ main prompt/i.test(footer) && /enter submit|\^\] skip|next question/i.test(footer)
}

function mainPrompt(screen) {
  const bottom = (screen || '').trimEnd().split('\n').slice(-10)
  return bottom.some(line => /^\s*[›❯](?!\s*\d+[.)]\s)/.test(line)) &&
    !/enter to confirm|esc to cancel/i.test(bottom.slice(-3).join(' '))
}

// With the terminal's picker focused, Codex treats a paste as the answer
// to the highlighted item. Move to the ordinary prompt without submitting,
// skipping or interrupting anything. Never retry Enter on a question.
export async function prepareCodexMessage(id, text, messageId, {
  capture = tmuxCapture, run = tmuxRun, wait = pause,
} = {}) {
  const quick = messageId?.startsWith('quick-')
  if (!quick && !(messageId?.startsWith('question-') && text.startsWith('<send_user_message_question_reply>\n'))) return
  let screen = capture(id)
  // A resumed terminal can look stable while the agent is still loading.
  // Never send keys into a startup or approval screen from the shortcut.
  if (quick) {
    for (let n = 0; n < 30 && !mainPrompt(screen) && !inPicker(screen || ''); n++) {
      await wait(160)
      screen = capture(id)
    }
  }
  if (screen && inPicker(screen)) {
    run(['send-keys', '-t', tmuxPaneTarget(id), 'S-Right'])
    for (let n = 0; n < 15; n++) {
      await wait(80)
      screen = capture(id)
      if (screen && !inPicker(screen) && /[›❯]/.test(screen)) break
    }
    if (!screen || inPicker(screen) || !/[›❯]/.test(screen)) {
      throw httpError(503, 'Codex hasn’t returned to the main prompt yet. Try again.')
    }
  }
  if (!screen) throw httpError(503, 'Codex is still opening. Try again.')
  if (quick && !mainPrompt(screen)) {
    throw httpError(409, 'Check this chat’s terminal before retrying. Codex isn’t ready for a message.')
  }
  if (/tab to queue message/i.test(screen.trimEnd().split('\n').slice(quick ? -3 : -1).join(' '))) {
    throw httpError(409, 'Codex already has text in its main prompt. Your message is saved here.')
  }
  return { retryEnter: false }
}
