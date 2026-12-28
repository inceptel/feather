import { For, createSignal } from 'solid-js'
import { NAV_EXPANDED_KEY, readBoolPref, writeBoolPref } from '../lib/sidebarPrefs'
import { Fold } from './Fold'
import { Count, Icon, type IconName } from './Icon'
import type { RouteView } from './Sidebar'

type Place = { kind: Exclude<RouteView['kind'], 'chat'>; label: string; icon: IconName }
const MAIN: Place[] = [{ kind: 'inbox', label: 'Inbox', icon: 'inbox' }, { kind: 'brief', label: 'Brief', icon: 'brief' }, { kind: 'costs', label: 'Usage', icon: 'usage' }, { kind: 'wiki', label: 'Wiki', icon: 'wiki' }]
const MORE: Place[] = [{ kind: 'files', label: 'Files', icon: 'folder' }, { kind: 'scheduler', label: 'Jobs', icon: 'jobs' }, { kind: 'shell', label: 'Terminal', icon: 'terminal' }]

export function SidebarNav(props: { route: RouteView; unread: number; go: (view: RouteView) => void }) {
  const [expanded, setExpanded] = createSignal(readBoolPref(NAV_EXPANDED_KEY, false))
  const toggle = () => { const next = !expanded(); setExpanded(next); writeBoolPref(NAV_EXPANDED_KEY, next) }
  const hiddenActive = () => !expanded() && MORE.some(p => p.kind === props.route.kind)
  const tile = (p: Place) => <button type="button" class="nav-btn" aria-current={props.route.kind === p.kind ? 'page' : undefined}
    onClick={() => props.go({ kind: p.kind } as RouteView)}>
    <span class="nav-icon"><Icon name={p.icon} size={20}/>
      {p.kind === 'inbox' && props.unread > 0 ? <Count n={props.unread} class="count-hot nav-count"/> : null}
    </span>
    {p.label}
  </button>

  return <nav class="nav-menu" aria-label="Feather">
    <div class="nav-row">
      <For each={MAIN}>{tile}</For>
      <button type="button" class="nav-btn" classList={{ 'has-active': hiddenActive() }} aria-expanded={expanded()} data-testid="nav-more-toggle" onClick={toggle}>
        <span class="nav-icon"><Icon name="chevron-down" size={20} class="turn"/></span>
        {expanded() ? 'Less' : 'More'}
      </button>
    </div>
    <Fold open={expanded()}>
      <div class="nav-row nav-row-more">
        <For each={MORE}>{tile}</For>
        <a class="nav-btn" href="/voice/" target="_blank" rel="noopener"><span class="nav-icon"><Icon name="mic" size={20}/></span>Voice</a>
      </div>
    </Fold>
  </nav>
}
