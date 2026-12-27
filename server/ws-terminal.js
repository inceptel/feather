import { WebSocketServer } from 'ws'
import pty from 'node-pty'
import { tmuxIsActive, tmuxTarget } from './tmux.js'

export const SHELL_SESSION = 'fshell'

export function attachTerminalWebSocket(server, { config, originGuard }) {
  const wss = new WebSocketServer({ noServer: true })

  server.on('upgrade', (req, socket, head) => {
    if (config.readOnly || !originGuard.allowUpgrade(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
      socket.destroy()
      return
    }
    if (req.url?.startsWith('/api/terminal') || req.url?.startsWith('/api/shell')) {
      wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req))
    } else {
      socket.destroy()
    }
  })

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://localhost')
    const cleanEnv = { ...process.env, TERM: 'xterm-256color' }
    delete cleanEnv.TMUX
    delete cleanEnv.TMUX_PANE
    let term
    if (url.pathname === '/api/shell') {
      // One shared tmux session: the shell outlives a dropped connection and has windows ("tabs").
      // The name must not start with `feather-`, which marks chat sessions.
      term = pty.spawn('tmux', ['new-session', '-A', '-s', SHELL_SESSION, '-c', config.home], { name: 'xterm-256color', cols: 120, rows: 30, cwd: config.home, env: cleanEnv })
    } else {
      const sid = url.searchParams.get('session')
      if (!sid || !tmuxIsActive(sid)) { ws.close(1000, 'session not active'); return }
      term = pty.spawn('tmux', ['attach', '-t', tmuxTarget(sid)], { name: 'xterm-256color', cols: 120, rows: 30, env: cleanEnv })
    }
    term.onData(d => { try { ws.send(d) } catch {} })
    term.onExit(() => { try { ws.close() } catch {} })
    ws.on('message', msg => {
      const s = msg.toString()
      try { const p = JSON.parse(s); if (p.type === 'resize') { term.resize(p.cols, p.rows); return } } catch {}
      term.write(s)
    })
    ws.on('close', () => { try { term.kill() } catch {} })
  })

  return wss
}
