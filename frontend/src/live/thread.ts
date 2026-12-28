import { createContext, useContext, type Accessor } from 'solid-js'

export interface LiveDocument {
  row: string
  path: string
  title: string
  kind: 'html' | 'video'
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
}
export const LiveContext = createContext<Thread>()
export const useLiveThread = () => useContext(LiveContext)
