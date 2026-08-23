/**
 * The model-facing `memory` tool: gives the agent durable, cross-session
 * memory backed by the user's self-hosted mem0 server.
 *
 * Three actions, one contract — every call returns the relevant memory items
 * so the model immediately sees what is (now) remembered:
 *
 *   - `save`   — hand mem0 a fact worth keeping; its extraction LLM distills
 *                and stores the durable pieces (may return several, or none if
 *                nothing was deemed durable).
 *   - `search` — semantic recall over the user's memories (across every agent
 *                writing to the same user scope, which is the point).
 *   - `recent` — the stored memories as a plain list, for "what do you know
 *                about me" style review.
 *
 * The description teaches the model WHAT is worth saving — non-obvious,
 * durable, cross-session facts — because a memory store polluted with trivia
 * recalls trivia.
 *
 * Gated on `memoryEnabled && memoryToolEnabled` (「记忆」feature + its 工具
 * switch), re-registered live on settings changes like the browser tool.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/memory-tool
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { SettingsScope } from '@deepseek-ai/dsh-settings'
import { mem0Add, mem0Search, mem0List } from './memory.ts'
import type { MemoryItem, MemorySettingsSlice } from './memory.ts'

/** Structured outcome of one memory action (validated against the output schema). */
interface MemoryActionValue {
  action: string
  /** Facts stored by a save (as distilled by mem0's extraction). */
  saved: string[]
  /** Recalled/listed memories, best first. */
  memories: { text: string; score?: number }[]
  note: string
}

const MEMORY_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string', required: true },
    score: { type: 'number' },
  },
} as const

/** Project one action outcome into the model-facing text. */
function renderAction(value: MemoryActionValue): ContentBlock[] {
  const parts: string[] = []
  if (value.note.length > 0) parts.push(`注意: ${value.note}`)
  if (value.action === 'save') {
    parts.push(value.saved.length > 0
      ? `已存入长期记忆:\n${value.saved.map(fact => `- ${fact}`).join('\n')}`
      : '没有提炼出值得长期保存的内容(内容可能过于临时或宽泛)。')
  } else {
    parts.push(value.memories.length > 0
      ? `相关记忆(${String(value.memories.length)} 条):\n${value.memories.map(m => `- ${m.text}${m.score !== undefined ? `(相关度 ${m.score.toFixed(2)})` : ''}`).join('\n')}`
      : '没有找到相关记忆。')
  }
  return [{ type: 'text', text: parts.join('\n\n') }]
}

const DESCRIPTION = '跨会话的长期记忆(用户自托管)。当你了解到「以后每次对话都该记得」的信息时用 save 存入:'
  + '用户的偏好与习惯、重要决定与约定、项目的长期背景。当你需要回忆用户过往偏好、之前会话的进展或约定时用 search 语义检索;'
  + 'recent 列出已存的记忆清单。不要保存:本会话内显而易见的内容、临时性状态、大段原文(存结论,不存过程)。'
  + '救援指引:开始一项延续性任务前,先 search 一次相关主题,往往有上次留下的上下文。'

/**
 * Register the `memory` tool, gated live on the memory feature + tool switch.
 * @param ctx - plugin context (injects `tools`).
 * @param scope - toolbox settings scope (gate + mem0 connection source).
 * @returns disposer tearing down the injection and any live registration.
 */
export function installMemoryTool(
  ctx: Context,
  scope: SettingsScope<MemorySettingsSlice>,
): () => void {
  const definition = defineTool({
    name: 'memory',
    description: DESCRIPTION,
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['save', 'search', 'recent'],
        description: '要执行的动作。',
      },
      content: { type: 'string', description: 'action=save 时要记住的内容(写成独立可懂的陈述,含必要上下文)。' },
      query: { type: 'string', description: 'action=search 时的检索语句(用自然语言描述想回忆什么)。' },
      limit: { type: 'integer', description: 'action=search/recent 时最多返回几条(默认 search 6 / recent 20)。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true },
          saved: { type: 'array', required: true, items: { type: 'string' } },
          memories: { type: 'array', required: true, items: MEMORY_ITEM_SCHEMA },
          note: { type: 'string', required: true },
        },
      },
      render: (_args, value) => renderAction(value),
    },
    timeoutMs: 120_000,
    async execute(args, _exec) {
      const slice = scope.get()
      if (slice.memoryEnabled !== true || slice.memoryToolEnabled === false) {
        throw new Error('记忆功能未启用(在「记忆设置」开启后重试)。')
      }
      if (slice.mem0Url.length === 0) {
        throw new Error('记忆服务器未配置(在「记忆设置 → 服务器」填入 mem0 地址)。')
      }
      const value: MemoryActionValue = { action: String(args.action), saved: [], memories: [], note: '' }
      switch (args.action) {
        case 'save': {
          const content = (args.content ?? '').trim()
          if (content.length === 0) throw new Error('save 需要 content 参数')
          const added = await mem0Add(slice, content)
          value.saved = added.map(item => item.memory)
          break
        }
        case 'search': {
          const query = (args.query ?? '').trim()
          if (query.length === 0) throw new Error('search 需要 query 参数')
          const limit = typeof args.limit === 'number' && args.limit >= 1 && args.limit <= 20 ? Math.round(args.limit) : 6
          value.memories = (await mem0Search(slice, query, limit))
            .map(item => ({ text: item.memory, ...(item.score !== undefined ? { score: item.score } : {}) }))
          break
        }
        case 'recent': {
          const limit = typeof args.limit === 'number' && args.limit >= 1 && args.limit <= 50 ? Math.round(args.limit) : 20
          value.memories = (await mem0List(slice)).slice(0, limit).map(item => ({ text: item.memory }))
          break
        }
        default:
          throw new Error(`未知 action: ${String(args.action)}`)
      }
      return value
    },
    presentCall(args) {
      const detail = args.action === 'search' && typeof args.query === 'string' ? ` ${args.query.slice(0, 40)}` : ''
      return { card: 'generic', title: `记忆 ${String(args.action)}${detail}`, kind: 'read' }
    },
  })

  const fiber = ctx.inject(['tools'], (toolCtx) => {
    toolCtx.effect(() => {
      let off: (() => void) | undefined
      const sync = (): void => {
        const s = scope.get()
        const want = s.memoryEnabled === true && s.memoryToolEnabled !== false
        if (want && off === undefined) off = toolCtx.tools.register(definition)
        else if (!want && off !== undefined) { off(); off = undefined }
      }
      const unwatch = scope.watch(() => { sync() })
      sync()
      return () => { unwatch(); off?.() }
    }, 'ypuddin-dsh-tools: memory tool')
  })

  return () => { void (fiber as { dispose?: () => unknown }).dispose?.() }
}
