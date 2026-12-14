import { splitProps, type JSX } from 'solid-js'

type Props = Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'onClick'> & {
  chatId?: string | null
  suffix?: '/files' | '/sidecar' | ''
  open?: (id: string) => void
}

// Let the browser handle its own context menu, long presses and modified clicks.
// An ordinary click keeps Feather's selection, scroll and search behaviour.
export function ChatLink(props: Props) {
  const [link, rest] = splitProps(props, ['chatId', 'suffix', 'open'])
  return <a {...rest} href={link.chatId ? '#' + link.chatId + (link.suffix || '') : undefined}
    onClick={event => {
      if (!link.chatId || !link.open || event.defaultPrevented || event.button !== 0 ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      link.open(link.chatId)
    }} />
}
