/**
 * 记忆自动化 — the half that makes stored memories actually behave like memory:
 * the model no longer has to remember to call the `memory` tool.
 *
 *  - **Recall (`agent/pre-step`)**: on the first model call of every user turn,
 *    the turn's own text becomes a mem0 query and the hits are folded in as one
 *    durable `recall`-form context message. Same hook and shape DSH's own
 *    workspace-instructions loader uses, so the entry renders and persists like
 *    the built-in context rows.
 *  - **Capture (`session/event` → `turn/end`)**: the turn's user text is handed
 *    to mem0 afterwards, off the request path, so extraction latency never
 *    delays a reply.
 *
 * Both halves fail silently: a memory server that is down, slow, or
 * misconfigured must never break a conversation. Both are individually
 * switchable, and both stay off while the memory feature itself is off.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/memory-auto
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { mem0Add, mem0Search } from './memory.ts'
import type { MemorySettingsSlice } from './memory.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'ypuddin-memory': { kind: 'ypuddin-memory'; form: 'recall' }
  }
}

/** The auto-memory slice of the toolbox settings. */
export interface MemoryAutoSettings extends MemorySettingsSlice {
  memoryAutoRecall: boolean
  memoryAutoCapture: boolean
  memoryRecallLimit: number
}

/** Longest query text handed to mem0 (a whole pasted file is not a query). */
const MAX_QUERY_CHARS = 600
/** Longest text handed to extraction per turn. */
const MAX_CAPTURE_CHARS = 4000

/** Minimal structural face of the messages this module reads. */
interface TextMessage {
  readonly content: readonly { type: string; text?: string }[]
  readonly source?: { kind?: string }
}

/**
 * What the person actually typed, and nothing else.
 *
 * Everything the harness folds into a turn — workspace instructions, the
 * runtime-context snapshot, other plugins' contexts — is also user-role text,
 * and it dwarfs the real prompt. Selecting on `source.kind === 'user'` keeps
 * the query (and the stored memory) to the human's own words; the
 * `<system-reminder>` strip is a second fence for reminders inlined into that
 * same message.
 */
function textOf(messages: readonly TextMessage[]): string {
  const parts: string[] = []
  for (const message of messages) {
    if (message.source?.kind !== 'user') continue
    for (const block of message.content) {
      if (block.type !== 'text' || typeof block.text !== 'string') continue
      const own = block.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
      if (own.length > 0) parts.push(own)
    }
  }
  return parts.join('\n').trim()
}

/** The model-facing recall block. */
function renderRecall(facts: readonly string[]): string {
  return [
    '以下是关于该用户的长期记忆(来自过往会话,可能与当前话题相关):',
    ...facts.map(fact => `- ${fact}`),
    '若与用户当前所说冲突,以当前对话为准。',
  ].join('\n')
}

/**
 * Install both automation halves. Mounted via `ctx.inject(['agent'])` so a
 * composition without the agent runtime simply never runs them.
 * @param ctx - the plugin context.
 * @param scope - toolbox settings scope (gates + mem0 connection).
 * @returns disposer tearing both halves down.
 */
export function installMemoryAuto(ctx: Context, scope: SettingsScope<MemoryAutoSettings>): () => void {
  let disposed = false
  /** Turn keys already captured, so a re-fired turn/end cannot double-store. */
  const capturedTurns = new Set<string>()
  /** Latest user text per session, filled at pre-step, consumed at turn/end. */
  const turnText = new Map<string, string>()

  const ready = (): MemoryAutoSettings | undefined => {
    const value = scope.get()
    if (value.memoryEnabled !== true || value.mem0Url.length === 0) return undefined
    return value
  }

  // The agent events are plain cordis events, not a service — the upstream
  // workspace-instructions loader registers them the same way, with no inject.
  const disposers: (() => void)[] = []
  {
    const autoCtx = ctx
    // ---- recall ----
    disposers.push(autoCtx.effect(() => autoCtx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      const settings = ready()
      if (disposed || settings === undefined) return decision
      // Only the first model call of a user turn: later steps are tool
      // continuations whose context already carries whatever was recalled.
      if (payload.step !== 1 || decision.kind !== 'enter' || decision.messages.length === 0) return decision
      const ownText = textOf(decision.messages as unknown as TextMessage[])
      const query = ownText.slice(0, MAX_QUERY_CHARS)
      if (query.length === 0) return decision
      // Remember the turn's text for the capture half (same text, one read).
      const sessionId = String(payload.agent.session.id)
      if (settings.memoryAutoCapture === true) turnText.set(sessionId, ownText.slice(0, MAX_CAPTURE_CHARS))
      if (settings.memoryAutoRecall !== true) return decision
      let facts: string[] = []
      try {
        const limit = Number.isInteger(settings.memoryRecallLimit) && settings.memoryRecallLimit > 0
          ? Math.min(20, settings.memoryRecallLimit)
          : 6
        facts = (await mem0Search(settings, query, limit)).map(item => item.memory)
      } catch (error) {
        // A memory backend that is down must not break the conversation.
        autoCtx.logger.warn(`ypuddin-dsh-tools memory recall failed: ${String(error)}`)
        return decision
      }
      if (disposed || facts.length === 0 || payload.signal.aborted) return decision
      const recalled = createUserMessage({
        content: [{ type: 'text', text: renderRecall(facts) }],
        source: { kind: 'ypuddin-memory', form: 'recall' },
      })
      // Fold it in right after the claimed batch: the user's own prompt leads,
      // the recalled context follows it.
      const lastClaimed = decision.messages.findLastIndex(message => payload.messages.includes(message))
      return { kind: 'enter', messages: decision.messages.toSpliced(lastClaimed + 1, 0, recalled) }
    }), 'ypuddin-dsh-tools: memory recall'))

    // ---- capture ----
    disposers.push(autoCtx.effect(() => autoCtx.on('session/event', (session: { id: unknown }, event: { type: string; seq?: number }) => {
      if (event.type !== 'turn/end') return
      const settings = ready()
      if (disposed || settings === undefined || settings.memoryAutoCapture !== true) return
      const sessionId = String(session.id)
      const text = turnText.get(sessionId)
      turnText.delete(sessionId)
      if (text === undefined || text.length === 0) return
      // One capture per (session, text): a re-fired turn/end must not re-store.
      const key = `${sessionId}:${event.seq ?? text}`
      if (capturedTurns.has(key)) return
      capturedTurns.add(key)
      if (capturedTurns.size > 500) capturedTurns.delete(capturedTurns.values().next().value as string)
      // Off the request path: extraction is a slow LLM call, and nothing in the
      // conversation waits on its outcome.
      void mem0Add(settings, text, { runId: sessionId }).catch((error: unknown) => {
        autoCtx.logger.warn(`ypuddin-dsh-tools memory capture failed: ${String(error)}`)
      })
    }), 'ypuddin-dsh-tools: memory capture'))
  }

  return () => { disposed = true; turnText.clear(); capturedTurns.clear(); for (const dispose of disposers.reverse()) dispose() }
}
