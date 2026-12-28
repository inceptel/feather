import { isId } from './workspace.ts'

export type Home = 'chats' | 'inbox' | 'more' | 'usage'
export type ChatPage = 'chat' | 'files' | 'terminal' | 'read'
export type Route = { home: Home; sid?: undefined; page?: undefined; child?: undefined } |
  { home?: undefined; sid: string; page: ChatPage; child?: string }

export function readRoute(hash: string): Route {
  const [id, view, child] = hash.replace(/^#/, '').split('/')
  if (id === 'inbox' || id === 'more' || id === 'usage') return { home: id }
  if (!isId(id)) return { home: 'chats' }
  if (view === 'read' && isId(child)) return { sid: id, page: 'read', child }
  return { sid: id, page: view === 'terminal' || view === 'files' ? view : 'chat' }
}

export function routeHash(route: Route) {
  if (!route.sid) return '#' + route.home
  if (route.page === 'chat') return '#' + route.sid
  return '#' + route.sid + '/' + route.page + (route.child ? '/' + route.child : '')
}
