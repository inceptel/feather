import { createContext, useContext, type Accessor } from 'solid-js'
import type { Effect } from './protocol'

export interface LiveDocument {
  row: string
  path: string
  title: string
  kind: 'html' | 'video'
  inProject: boolean
  follow: boolean
}
export type Layout = 'reply' | 'pinned' | 'large'
interface Thread {
  current: Accessor<LiveDocument | undefined>
  layout: Accessor<Layout>
  visible: Accessor<boolean>
  open: (doc: LiveDocument, automatic?: boolean) => void
  close: () => void
  pin: () => void
  expand: () => void
  connect: (share: (files: File[]) => void) => () => void
  share: (sessionId: string, files: File[]) => void
  react: (action: Effect) => void
  undo: () => void
}
export const LiveContext = createContext<Thread>()
export const useLiveThread = () => useContext(LiveContext)
