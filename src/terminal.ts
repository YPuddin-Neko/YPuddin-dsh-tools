/**
 * 文件工作台 · 终端 — a real interactive shell in the panel, without node-pty:
 * the host spawns the user's shell under the system python3's pty bridge,
 * which allocates a genuine pty (colors, raw mode, interactive programs) and —
 * unlike macOS `script(1)`, which dies with "tcgetattr: Operation not
 * supported on socket" on Node's socketpair stdio — tolerates a non-tty
 * parent. The initial size rides `stty cols/rows` before exec; later sizes
 * arrive live over the bridge's fd-3 control pipe (TIOCSWINSZ + SIGWINCH) —
 * zero native dependencies either way.
 *
 * Transport: PUT ops (`create` / `input` / `resize` / `rename` / `kill`) plus one
 * GET SSE stream per viewer carrying base64 chunks (terminal bytes are
 * binary-ish; SSE frames are text). A ring buffer replays the recent screen to
 * late/reconnecting viewers. Shells outlive their viewers: GET `?op=list`
 * enumerates the live ones (id / title / shell / session) so a reloaded page
 * re-attaches instead of orphaning them; GET `?op=shells` lists the host's
 * installed shells (`/etc/shells` ∩ executable, `$SHELL` first) so the tab strip
 * can offer a picker — `create` only accepts a shell from that list.
 * GET `?op=font` additionally serves the host's
 * installed Nerd Font (candidate list below) so remote browsers without one
 * render prompt glyphs (powerlevel10k etc.) instead of tofu. The route sits
 * behind the workbench toggle and the toolbox trust tiers, and every terminal
 * starts in the SESSION's workspace directory (resolved host-side from the
 * sessionId, same contract as every workbench op).
 *
 * macOS and Linux only (`script` syntax differs per platform; Windows has
 * neither) — the create op reports a readable error elsewhere.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/terminal
 */

import { execFile, spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
import { constants as fsConstants, existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { resolveSessionCwd } from './git.ts'
import { readBody, denied, respondJson, MAX_MANAGE_BODY_BYTES } from './manage-shared.ts'

/** Web route the terminal tab talks to. */
export const TERMINAL_ROUTE_PATH = '/ypuddin/terminal'

/** Concurrent terminals across all sessions (each is a live shell process). */
const MAX_TERMINALS = 6
/** Replay ring capacity per terminal (roughly a few screens of scrollback). */
const MAX_RING_BYTES = 256 * 1024
/** Largest single input write (a paste). */
const MAX_INPUT_BYTES = 16 * 1024
/** SSE heartbeat, keeps idle proxies from reaping the stream. */
const HEARTBEAT_MS = 15_000

/**
 * Fixed candidate paths of a host-installed Nerd Font, first match served by
 * GET `?op=font` (no browser input reaches the filesystem). MesloLGS NF is
 * powerlevel10k's recommended font, so a p10k host almost certainly has it.
 */
const FONT_CANDIDATES = (): string[] => [
  join(homedir(), 'Library', 'Fonts', 'MesloLGS NF Regular.ttf'),
  '/Library/Fonts/MesloLGS NF Regular.ttf',
  join(homedir(), '.local', 'share', 'fonts', 'MesloLGS NF Regular.ttf'),
  '/usr/local/share/fonts/MesloLGS NF Regular.ttf',
  '/usr/share/fonts/truetype/meslo/MesloLGS NF Regular.ttf',
]

// Read the default Terminal.app profile without launching Terminal or exporting its settings.
const MAC_TERMINAL_FONT = `
ObjC.import('AppKit')
function run() {
  const prefs = $.NSUserDefaults.standardUserDefaults.persistentDomainForName('com.apple.Terminal')
  const profile = prefs.objectForKey('Default Window Settings')
  if (!profile.js) return ''
  const data = prefs.objectForKey('Window Settings').objectForKey(profile).objectForKey('Font')
  if (!data.js) return ''
  const font = $.NSKeyedUnarchiver.unarchivedObjectOfClassFromDataError($.NSFont, data, null)
  return font.familyName.js || ''
}`

function terminalFontFamily(): Promise<string> {
  if (process.platform !== 'darwin') return Promise.resolve('')
  return new Promise(resolve => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_TERMINAL_FONT], { timeout: 2000 }, (error, stdout) => {
      if (error) console.warn('[ypuddin-dsh-tools] Cannot read Terminal.app font:', error.message)
      resolve(error ? '' : stdout.trim())
    })
  })
}

/** Serve the host's Nerd Font file, or 404 when none of the candidates exist. */
async function serveFont(res: ServerResponse): Promise<void> {
  for (const path of FONT_CANDIDATES()) {
    let bytes: Buffer
    try {
      bytes = await readFile(path)
    } catch {
      continue
    }
    res.writeHead(200, {
      'content-type': 'font/ttf',
      'content-length': String(bytes.length),
      // The installed font file effectively never changes; let browsers keep it.
      'cache-control': 'public, max-age=604800',
    })
    res.end(bytes)
    return
  }
  respondJson(res, 404, { error: '宿主机未安装可直供的 Nerd Font' })
}

interface TerminalRecord {
  proc: ChildProcessWithoutNullStreams
  /** Session whose workspace the shell started in (list filter / display). */
  sessionId: string
  /** Tab title; user-renamable, kept host-side so a reload shows the same name. */
  title: string
  /** Absolute shell path the process runs. */
  shell: string
  createdAt: number
  ring: Buffer[]
  ringBytes: number
  viewers: Set<ServerResponse>
  alive: boolean
  /** exit code (or -1 on signal) once dead. */
  exitCode?: number
}

/** Longest accepted tab title (after trimming; control chars stripped). */
const MAX_TITLE_CHARS = 60

/**
 * Installed shells the picker may offer and `create` may run: `/etc/shells`
 * entries that exist and are executable, with the host's own `$SHELL` first.
 * Browser input never becomes a path on its own — it must match one of these.
 * Cached after the first read (the file changes about never).
 */
let shellsCache: Promise<string[]> | undefined
async function installedShells(): Promise<string[]> {
  shellsCache ??= (async () => {
    const own = process.env.SHELL !== undefined && process.env.SHELL.length > 0 ? process.env.SHELL : '/bin/zsh'
    let listed: string[] = []
    try {
      listed = (await readFile('/etc/shells', 'utf8')).split('\n').map(line => line.trim()).filter(line => line.startsWith('/'))
    } catch { /* no /etc/shells: only $SHELL */ }
    const candidates = [own, ...listed.filter(path => path !== own)]
    const usable: string[] = []
    for (const path of candidates) {
      // Paths ride inside a `sh -c` string below; refuse anything that would need quoting.
      if (/[\s'"\\$`]/.test(path)) continue
      try {
        await access(path, fsConstants.X_OK)
        usable.push(path)
      } catch { /* not installed */ }
    }
    return usable.length > 0 ? usable : [own]
  })()
  return shellsCache
}

/** Clamp one dimension to sane pty bounds. */
function dim(value: unknown, fallback: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback
  return Math.max(5, Math.min(max, n))
}

/**
 * The pty bridge run under the system python3: fork a real pty, exec
 * `sh -c <argv[1]>` inside it, and copy bytes between our pipes and the pty
 * master. Unlike `pty.spawn` it also reads a CONTROL pipe on fd 3 —
 * `R <cols> <rows>\n` lines apply TIOCSWINSZ to the master and deliver
 * SIGWINCH, which is what makes live resize work without node-pty.
 * (macOS `script(1)` cannot be used at all: it dies on Node's socketpair
 * stdio with "tcgetattr: Operation not supported on socket".)
 */
const PTY_BRIDGE = [
  'import os, pty, select, struct, fcntl, termios, signal, sys',
  'pid, fd = pty.fork()',
  'if pid == 0:',
  '    os.execvp("sh", ["sh", "-c", sys.argv[1]])',
  'buf = b""',
  'rs = [0, fd, 3]',
  'while True:',
  '    try:',
  '        r, _, _ = select.select(rs, [], [])',
  '    except OSError:',
  '        break',
  '    if 3 in r:',
  '        try:',
  '            d = os.read(3, 256)',
  '        except OSError:',
  '            d = b""',
  '        if not d:',
  '            rs = [x for x in rs if x != 3]',
  '        else:',
  '            buf += d',
  '            while b"\\n" in buf:',
  '                line, buf = buf.split(b"\\n", 1)',
  '                p = line.split()',
  '                if len(p) == 3 and p[0] == b"R":',
  '                    try:',
  '                        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", int(p[2]), int(p[1]), 0, 0))',
  '                        os.kill(pid, signal.SIGWINCH)',
  '                    except (OSError, ValueError):',
  '                        pass',
  '    if 0 in r:',
  '        try:',
  '            d = os.read(0, 65536)',
  '        except OSError:',
  '            d = b""',
  '        if not d:',
  '            rs = [x for x in rs if x != 0]',
  '        else:',
  '            os.write(fd, d)',
  '    if fd in r:',
  '        try:',
  '            d = os.read(fd, 65536)',
  '        except OSError:',
  '            break',
  '        if not d:',
  '            break',
  '        os.write(1, d)',
  'os.waitpid(pid, 0)',
].join('\n')

/**
 * Spawn the user's shell inside a fresh pty via the python bridge. The initial
 * size rides an inner `sh -c 'stty …; exec shell -il'` (applies to the pty
 * itself); later sizes arrive over the fd-3 control pipe. The inner command
 * travels as an argv element (never through a shell string).
 */
function spawnShell(cwd: string, cols: number, rows: number, shell: string): ChildProcessWithoutNullStreams {
  // cols/rows are clamped integers; the shell path was matched against
  // installedShells() (no quoting characters) — neither is free browser text.
  const inner = `stty cols ${String(cols)} rows ${String(rows)} 2>/dev/null; exec ${shell} -il`
  return spawn('python3', ['-c', PTY_BRIDGE, inner], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    env: { ...process.env, TERM: 'xterm-256color', LANG: process.env.LANG ?? 'en_US.UTF-8' },
  }) as ChildProcessWithoutNullStreams
}

/** Send one SSE frame. */
function sse(res: ServerResponse, event: string, data: string): void {
  res.write(`event: ${event}\ndata: ${data}\n\n`)
}

/**
 * Register the terminal route and its process manager. The disposer kills
 * every shell and closes every stream.
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope (workbenchEnabled gate — the
 * terminal is part of the workbench, not a separate feature).
 * @returns the route registration + manager disposer.
 */
export function installTerminal(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  const terminals = new Map<string, TerminalRecord>()
  let fontLookup: Promise<string> | undefined

  const push = (record: TerminalRecord, chunk: Buffer): void => {
    record.ring.push(chunk)
    record.ringBytes += chunk.length
    while (record.ringBytes > MAX_RING_BYTES && record.ring.length > 1) {
      const dropped = record.ring.shift() as Buffer
      record.ringBytes -= dropped.length
    }
    const b64 = chunk.toString('base64')
    for (const viewer of record.viewers) sse(viewer, 'data', b64)
  }

  const closeViewers = (record: TerminalRecord): void => {
    for (const viewer of record.viewers) {
      try {
        viewer.end()
      } catch { /* already gone */ }
    }
    record.viewers.clear()
  }

  const killOne = (id: string): void => {
    const record = terminals.get(id)
    if (record === undefined) return
    record.alive = false
    try {
      record.proc.kill('SIGHUP')
    } catch { /* already dead */ }
    setTimeout(() => {
      try {
        record.proc.kill('SIGKILL')
      } catch { /* already dead */ }
    }, 1500)
    closeViewers(record)
    terminals.delete(id)
  }

  /** Tab title from browser text: trimmed, control chars stripped, bounded; undefined when empty. */
  const cleanTitle = (value: unknown): string | undefined => {
    if (typeof value !== 'string') return undefined
    const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_TITLE_CHARS)
    return cleaned.length > 0 ? cleaned : undefined
  }

  const create = async (sessionId: string, cols: number, rows: number, shellWanted: string | undefined, titleWanted: unknown): Promise<{ id: string; title: string; shell: string }> => {
    if (process.platform === 'win32') throw new Error('终端功能不支持 Windows 宿主')
    if (terminals.size >= MAX_TERMINALS) throw new Error(`终端数已达上限(${String(MAX_TERMINALS)}),先关闭一些`)
    const cwd = await resolveSessionCwd(ctx, sessionId)
    if (cwd === undefined) throw new Error('会话没有工作区目录')
    const shells = await installedShells()
    const shell = shellWanted === undefined ? shells[0] ?? '/bin/zsh' : shells.find(path => path === shellWanted)
    if (shell === undefined) throw new Error('不在宿主已安装 shell 列表里')
    const id = randomUUID()
    const proc = spawnShell(cwd, cols, rows, shell)
    const title = cleanTitle(titleWanted) ?? `${basename(shell)} ${String([...terminals.values()].filter(t => t.shell === shell).length + 1)}`
    const record: TerminalRecord = { proc, sessionId, title, shell, createdAt: Date.now(), ring: [], ringBytes: 0, viewers: new Set(), alive: true }
    terminals.set(id, record)
    proc.stdout.on('data', (chunk: Buffer) => { push(record, chunk) })
    proc.stderr.on('data', (chunk: Buffer) => { push(record, chunk) })
    proc.on('error', (err) => {
      push(record, Buffer.from(`\r\n[终端启动失败] ${String(err)}\r\n`))
      record.alive = false
    })
    proc.on('close', (code) => {
      record.alive = false
      record.exitCode = code ?? -1
      for (const viewer of record.viewers) sse(viewer, 'exit', String(record.exitCode))
      closeViewers(record)
      terminals.delete(id)
    })
    return { id, title, shell }
  }


  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (scope.get().workbenchEnabled !== true) { respondJson(res, 404, { error: 'workbench disabled' }); return }
    if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }

    if (req.method === 'GET') {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.searchParams.get('op') === 'font-info') {
        res.setHeader('cache-control', 'private, no-store')
        fontLookup ??= terminalFontFamily().finally(() => { fontLookup = undefined })
        respondJson(res, 200, { family: await fontLookup, meslo: FONT_CANDIDATES().some(existsSync) })
        return
      }
      if (url.searchParams.get('op') === 'font') {
        await serveFont(res)
        return
      }
      if (url.searchParams.get('op') === 'shells') {
        const shells = await installedShells()
        respondJson(res, 200, { shells: shells.map((path, index) => ({ path, name: basename(path), default: index === 0 })) })
        return
      }
      if (url.searchParams.get('op') === 'list') {
        // Live shells survive page reloads; the client re-attaches by id instead of
        // orphaning them. Newest last so tabs come back in creation order.
        const rows = [...terminals.entries()]
          .filter(([, record]) => record.alive)
          .sort((a, b) => a[1].createdAt - b[1].createdAt)
          .map(([id, record]) => ({ id, title: record.title, shell: record.shell, sessionId: record.sessionId, createdAt: record.createdAt }))
        respondJson(res, 200, { terminals: rows })
        return
      }
      // SSE viewer: replay the ring, then live chunks + heartbeats.
      const id = url.searchParams.get('id') ?? ''
      const record = terminals.get(id)
      if (record === undefined) { respondJson(res, 404, { error: '终端不存在(可能已退出)' }); return }
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      if (record.ring.length > 0) sse(res, 'data', Buffer.concat(record.ring).toString('base64'))
      record.viewers.add(res)
      const beat = setInterval(() => { res.write(': hb\n\n') }, HEARTBEAT_MS)
      req.on('close', () => {
        clearInterval(beat)
        record.viewers.delete(res)
      })
      return
    }

    if (req.method !== 'PUT') {
      res.writeHead(405, { allow: 'GET, PUT' })
      res.end()
      return
    }
    try {
      const body = JSON.parse(await readBody(req, MAX_MANAGE_BODY_BYTES)) as {
        op?: unknown; sessionId?: unknown; id?: unknown; data?: unknown; cols?: unknown; rows?: unknown; shell?: unknown; title?: unknown
      }
      if (body.op === 'create') {
        if (typeof body.sessionId !== 'string' || body.sessionId.length === 0 || body.sessionId.length > 200) {
          respondJson(res, 400, { error: 'sessionId 缺失' })
          return
        }
        respondJson(res, 200, await create(body.sessionId, dim(body.cols, 100, 500), dim(body.rows, 30, 200), typeof body.shell === 'string' ? body.shell : undefined, body.title))
        return
      }
      const id = typeof body.id === 'string' ? body.id : ''
      const record = terminals.get(id)
      if (body.op === 'input') {
        if (record === undefined || !record.alive) { respondJson(res, 404, { error: '终端不存在或已退出' }); return }
        if (typeof body.data !== 'string' || Buffer.byteLength(body.data) > MAX_INPUT_BYTES) {
          respondJson(res, 400, { error: '输入为空或过大' })
          return
        }
        record.proc.stdin.write(body.data)
        respondJson(res, 200, { ok: true })
        return
      }
      if (body.op === 'resize') {
        if (record === undefined || !record.alive) { respondJson(res, 404, { error: '终端不存在或已退出' }); return }
        const cols = dim(body.cols, 100, 500)
        const rows = dim(body.rows, 30, 200)
        const control = record.proc.stdio[3] as NodeJS.WritableStream | undefined
        if (control === undefined) { respondJson(res, 400, { error: '该终端不支持改尺寸' }); return }
        control.write(`R ${String(cols)} ${String(rows)}\n`)
        respondJson(res, 200, { ok: true })
        return
      }
      if (body.op === 'rename') {
        if (record === undefined) { respondJson(res, 404, { error: '终端不存在或已退出' }); return }
        const title = cleanTitle(body.title)
        if (title === undefined) { respondJson(res, 400, { error: '名字不能为空' }); return }
        record.title = title
        respondJson(res, 200, { ok: true, title })
        return
      }
      if (body.op === 'kill') {
        killOne(id)
        respondJson(res, 200, { ok: true })
        return
      }
      respondJson(res, 400, { error: 'unknown op' })
    } catch (err) {
      respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
    }
  }

  const unregister = ctx.webServer.register({
    kind: 'exact',
    path: TERMINAL_ROUTE_PATH,
    handler: (req, res) => { void handler(req, res) },
  })
  return () => {
    unregister()
    for (const id of [...terminals.keys()]) killOne(id)
  }
}
