/**
 * 官方轮次导航栏预览时间(host 半):serve each turn's start timestamp for one
 * session. The turn-outline projection DSH's own rail renders from carries no
 * times, but every `turn/start` event envelope does — one cold read via
 * `sessionQuery.readSession` covers loaded and unloaded turns alike. The
 * browser caches the map per session and prints a date line in the rail's
 * hover card.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/turn-times
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from '@deepseek-ai/dsh-settings'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { denied, respondJson } from './manage-shared.ts'

/** Web route the rail-time client half reads (`GET ?session=<id>`). */
export const TURN_TIMES_ROUTE_PATH = '/ypuddin/turn-times'

/** One turn's start moment as served to the browser. */
interface TurnTime {
  turn: number
  /** Epoch ms of the `turn/start` event; null when the stored event carried no time. */
  time: number | null
}

/** Scan a session's raw events for `turn/start` boundaries → their times. */
async function listTurnTimes(ctx: Context, sessionId: string): Promise<TurnTime[]> {
  const query = ctx.get('sessionQuery') as { readSession(id: string): Promise<{ events?: unknown }> } | undefined
  let events: unknown
  try {
    events = (await query?.readSession(sessionId))?.events
  } catch { /* purged/foreign session: no times */ }
  if (!Array.isArray(events)) return []
  const times: TurnTime[] = []
  for (const raw of events as { type?: unknown; time?: unknown; data?: unknown }[]) {
    if (raw === null || typeof raw !== 'object' || raw.type !== 'turn/start') continue
    const turn = (raw.data as { turn?: unknown } | null)?.turn
    if (typeof turn !== 'number') continue
    // Retries can re-log a boundary for the same turn — the FIRST one is when
    // the user actually asked, matching the message row's own timestamp.
    if (times.some(entry => entry.turn === turn)) continue
    times.push({ turn, time: typeof raw.time === 'number' ? raw.time : null })
  }
  return times
}

/** Handle one turn-times request: feature-gated, same trust fence as the other manage routes. */
async function handleTurnTimes(
  ctx: Context,
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<ToolsSettings>,
): Promise<void> {
  if (scope.get().uiOptimize !== true) { respondJson(res, 404, { error: 'uiOptimize disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET' })
    res.end()
    return
  }
  const sessionId = new URL(req.url ?? '', 'http://localhost').searchParams.get('session')
  if (sessionId === null || sessionId.length === 0) { respondJson(res, 400, { error: 'session 缺失' }); return }
  respondJson(res, 200, { turns: await listTurnTimes(ctx, sessionId) })
}

/**
 * Register the turn-times route.
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope (feature gate).
 * @returns the route registration disposer.
 */
export function installTurnTimes(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: TURN_TIMES_ROUTE_PATH,
    handler: (req, res) => { void handleTurnTimes(ctx, req, res, scope) },
  })
}
