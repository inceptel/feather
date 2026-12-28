import { WebSocketServer } from 'ws'
import pty from 'node-pty'
import { exitReason } from './process-retry.js'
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
    const shell = url.pathname === '/api/shell'
    const sid = url.searchParams.get('session')
    if (!shell && (!sid || !tmuxIsActive(sid))) { ws.close(1000, 'session not active'); return }
    // A shared shell outlives a dropped connection. Its name must not start
    // with the chat session prefix.
    const args = shell ? ['new-session', '-A', '-s', SHELL_SESSION, '-c', config.home] : ['attach', '-t', tmuxTarget(sid)]
    let term
    try {
      term = pty.spawn('tmux', args, {
        name: 'xterm-256color', cols: 120, rows: 30, cwd: shell ? config.home : undefined, env: cleanEnv,
      })
    } catch (error) {
      console.warn(`[terminal] tmux ${args[0]} failed: ${exitReason(error)}`)
      ws.close(1011, "Couldn't open the terminal. Try again.")
      return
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
