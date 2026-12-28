import { isId } from './workspace.ts'

export type Home = 'chats' | 'tabs' | 'inbox' | 'today' | 'more' | 'usage'
export type ChatPage = 'chat' | 'files' | 'terminal' | 'tabs' | 'read'
export type Route = { home: Home; sid?: undefined; page?: undefined; child?: undefined } |
  { home?: undefined; sid: string; page: ChatPage; child?: string }

export function readRoute(hash: string): Route {
  const [id, view, child] = hash.replace(/^#/, '').split('/')
  if (id === 'inbox' || id === 'today' || id === 'tabs' || id === 'more' || id === 'usage') return { home: id }
  if (!isId(id)) return { home: 'chats' }
  if (view === 'read' && isId(child)) return { sid: id, page: 'read', child }
  return { sid: id, page: view === 'terminal' || view === 'files' || view === 'tabs' ? view : 'chat' }
}

export function routeHash(route: Route) {
  if (!route.sid) return '#' + route.home
  if (route.page === 'chat') return '#' + route.sid
  return '#' + route.sid + '/' + route.page + (route.child ? '/' + route.child : '')
}
