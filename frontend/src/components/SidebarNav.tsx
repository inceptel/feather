import { For } from 'solid-js'
import { Count, Icon, type IconName } from './Icon'
import type { RouteView } from './Sidebar'

const places: Array<{ kind: Exclude<RouteView['kind'], 'chat'>; label: string; icon: IconName }> = [
  { kind: 'inbox', label: 'Inbox', icon: 'inbox' },
  { kind: 'costs', label: 'Usage', icon: 'usage' },
  { kind: 'wiki', label: 'Wiki', icon: 'wiki' },
  { kind: 'files', label: 'Files', icon: 'folder' },
  { kind: 'scheduler', label: 'Jobs', icon: 'jobs' },
  { kind: 'shell', label: 'Terminal', icon: 'terminal' },
]

export function SidebarNav(props: { route: RouteView; unread: number; go: (view: RouteView) => void }) {
  return <nav class="nav-menu" aria-label="Feather">
    <For each={places}>{place =>
      <button type="button" class="nav-btn" aria-current={props.route.kind === place.kind ? 'page' : undefined}
        onClick={() => props.go({ kind: place.kind })}>
        <span class="nav-icon"><Icon name={place.icon} size={20}/>
          {place.kind === 'inbox' && props.unread > 0 ? <Count n={props.unread} class="count-hot nav-count"/> : null}
        </span>
        {place.label}
      </button>
    }</For>
  </nav>
}
