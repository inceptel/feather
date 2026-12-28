import { Show, createSignal, onCleanup } from 'solid-js'
import {
  KEYBOARD_BUMP_STEP_PX,
  MAX_KEYBOARD_BUMP_PX,
  MIN_KEYBOARD_BUMP_PX,
  formatBumpLines,
  keyboardBumpController,
} from '../lib/keyboardBump'
import { Icon } from './Icon'

export function KeyboardBumpControl() {
  const controller = keyboardBumpController
  if (!controller) return null
  const [snap, setSnap] = createSignal(controller.getSnapshot())
  const [expanded, setExpanded] = createSignal(false)
  const unsub = controller.subscribe(setSnap)
  onCleanup(unsub)

  const handleHeaderClick = () => {
    if (!snap().enabled) {
      controller.setEnabled(true)
      setExpanded(true)
      return
    }
    setExpanded(v => !v)
  }

  return (
    <div class="kb-bump" data-testid="keyboard-bump-control">
      <button
        type="button"
        class={`menu-line kb-bump-toggle ${snap().enabled ? 'kb-bump-on' : ''}`}
        aria-expanded={snap().enabled && expanded()}
        data-testid="keyboard-bump-toggle"
        onClick={handleHeaderClick}
      >
        <Icon name="keyboard" size={17}/>
        <span class="kb-bump-label">Bump keyboard</span>
        <small class="kb-bump-state">
          {snap().enabled ? <>+{snap().effectivePx}px<Icon name={expanded() ? 'minus' : 'chevron-down'} size={14}/></> : 'Off'}
        </small>
      </button>

      <Show when={snap().enabled && expanded()}>
        <div class="kb-bump-adjust">
          <button
            type="button"
            class="icon-btn kb-bump-step"
            aria-label="Decrease keyboard bump"
            title={`-${KEYBOARD_BUMP_STEP_PX}px`}
            onClick={() => controller.step(-KEYBOARD_BUMP_STEP_PX)}
          >
            <Icon name="minus" size={18}/>
          </button>
          <input
            type="range"
            class="kb-bump-slider"
            min={MIN_KEYBOARD_BUMP_PX}
            max={MAX_KEYBOARD_BUMP_PX}
            step={4}
            value={snap().effectivePx}
            aria-label="Keyboard bump height in pixels"
            data-testid="keyboard-bump-slider"
            onInput={e => controller.setPx(Number(e.currentTarget.value))}
          />
          <button
            type="button"
            class="icon-btn kb-bump-step"
            aria-label="Increase keyboard bump"
            title={`+${KEYBOARD_BUMP_STEP_PX}px`}
            disabled={snap().effectivePx >= MAX_KEYBOARD_BUMP_PX}
            onClick={() => controller.step(KEYBOARD_BUMP_STEP_PX)}
          >
            <Icon name="plus" size={18}/>
          </button>
        </div>
        <div class="kb-bump-meta">
          <span>{formatBumpLines(snap().effectivePx)} · this device</span>
          <button
            type="button"
            class="btn btn-ghost kb-bump-off"
            onClick={() => { controller.setEnabled(false); setExpanded(false) }}
          >
            Turn off
          </button>
        </div>
      </Show>
    </div>
  )
}
