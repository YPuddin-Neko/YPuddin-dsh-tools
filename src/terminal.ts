/**
 * 文件工作台 · 终端 — a real interactive shell in the panel, without node-pty:
 * the host spawns the user's shell under the system python3's `pty.spawn`,
 * which allocates a genuine pty (colors, raw mode, interactive programs) and —
 * unlike macOS `script(1)`, which dies with "tcgetattr: Operation not
 * supported on socket" on Node's socketpair stdio — tolerates a non-tty
 * parent. The pty size is set once at spawn (`stty cols/rows` before exec);
 * there is no resize channel, so a differently sized panel needs a new
 * terminal — the documented trade-off of shipping zero native dependencies.
 *
 * Transport: PUT ops (`create` / `input` / `kill`) plus one GET SSE stream per
 * viewer carrying base64 chunks (terminal bytes are binary-ish; SSE frames are
 * text). A ring buffer replays the recent screen to late/reconnecting viewers.
 * The route sits behind the workbench toggle and the toolbox trust tiers, and
 * every terminal starts in the SESSION's workspace directory (resolved
 * host-side from the sessionId, same contract as every workbench op).
 *
 * macOS and Linux only (`script` syntax differs per platform; Windows has
 * neither) — the create op reports a readable error elsewhere.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/terminal
 */

import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from '@deepseek-ai/dsh-settings'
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

interface TerminalRecord {
  proc: ChildProcessWithoutNullStreams
  ring: Buffer[]
  ringBytes: number
  viewers: Set<ServerResponse>
  alive: boolean
  /** exit code (or -1 on signal) once dead. */
  exitCode?: number
}

/** Clamp one dimension to sane pty bounds. */
function dim(value: unknown, fallback: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback
  return Math.max(5, Math.min(max, n))
}

/**
 * Spawn the user's shell inside a fresh pty via `python3 -c pty.spawn`.
 * The size rides an inner `sh -c 'stty …; exec shell -il'` so it applies to
 * the pty itself, not just the environment; the inner command travels as an
 * argv element (never through a shell string).
 */
function spawnShell(cwd: string, cols: number, rows: number): ChildProcessWithoutNullStreams {
  const shell = process.env.SHELL !== undefined && process.env.SHELL.length > 0 ? process.env.SHELL : '/bin/zsh'
  // cols/rows are clamped integers; the shell path comes from the host's own
  // environment — neither is browser-controlled text.
  const inner = `stty cols ${String(cols)} rows ${String(rows)} 2>/dev/null; exec ${shell} -il`
  return spawn('python3', ['-c', 'import pty, sys\npty.spawn(["sh", "-c", sys.argv[1]])', inner], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, TERM: 'xterm-256color', LANG: process.env.LANG ?? 'en_US.UTF-8' },
  })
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

  const create = async (sessionId: string, cols: number, rows: number): Promise<{ id: string }> => {
    if (process.platform === 'win32') throw new Error('终端功能不支持 Windows 宿主')
    if (terminals.size >= MAX_TERMINALS) throw new Error(`终端数已达上限(${String(MAX_TERMINALS)}),先关闭一些`)
    const cwd = await resolveSessionCwd(ctx, sessionId)
    if (cwd === undefined) throw new Error('会话没有工作区目录')
    const id = randomUUID()
    const proc = spawnShell(cwd, cols, rows)
    const record: TerminalRecord = { proc, ring: [], ringBytes: 0, viewers: new Set(), alive: true }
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
    return { id }
  }

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (scope.get().workbenchEnabled !== true) { respondJson(res, 404, { error: 'workbench disabled' }); return }
    if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }

    if (req.method === 'GET') {
      // SSE viewer: replay the ring, then live chunks + heartbeats.
      const url = new URL(req.url ?? '/', 'http://localhost')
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
        op?: unknown; sessionId?: unknown; id?: unknown; data?: unknown; cols?: unknown; rows?: unknown
      }
      if (body.op === 'create') {
        if (typeof body.sessionId !== 'string' || body.sessionId.length === 0 || body.sessionId.length > 200) {
          respondJson(res, 400, { error: 'sessionId 缺失' })
          return
        }
        respondJson(res, 200, await create(body.sessionId, dim(body.cols, 100, 500), dim(body.rows, 30, 200)))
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
