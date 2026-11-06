import type { IncomingMessage, ServerResponse } from 'node:http'
import type { HeadlessBrowser } from './browser-host.ts'

/** Multiplex browser activity and target pictures without consuming extra HTTP slots. */
export async function handleBrowserEvents(browser: Pick<HeadlessBrowser, 'subscribe' | 'subscribeAgent'>, ids: string[], req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  res.write(': browser events open\n\n')
  let closed = false
  let choked = false
  const frames = new Map<string, { kind: string; id: string; [key: string]: unknown }>()
  const unsubscribers: (() => void)[] = []
  const push = (event: { kind: string; [key: string]: unknown }): void => {
    if (!res.write(`event: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`)) choked = true
  }
  const send = (event: { kind: string; id: string; [key: string]: unknown }): void => {
    if (closed) return
    if (event.kind === 'frame' && choked) { frames.set(event.id, event); return }
    if (event.kind === 'gone') frames.delete(event.id)
    push(event)
  }
  const heartbeat = setInterval(() => { if (!closed) res.write(': hb\n\n') }, 20_000)
  const close = (): void => {
    if (closed) return
    closed = true
    clearInterval(heartbeat)
    frames.clear()
    for (const unsubscribe of unsubscribers) unsubscribe()
  }
  res.once('close', close)
  req.once('aborted', close)
  res.on('drain', () => {
    choked = false
    if (closed) return
    for (const [id, frame] of frames) {
      frames.delete(id)
      push(frame)
      if (choked) break
    }
  })
  unsubscribers.push(browser.subscribeAgent(event => {
    if (!closed) push({ kind: 'agent', ...event })
  }))
  for (const id of new Set(ids)) {
    if (closed) break
    try {
      const unsubscribe = await browser.subscribe(id, event => { send({ ...event, id }) })
      if (closed) unsubscribe()
      else unsubscribers.push(unsubscribe)
    } catch (error) {
      send({ kind: 'fail', id, error: error instanceof Error ? error.message : String(error) })
      send({ kind: 'gone', id })
    }
  }
}
