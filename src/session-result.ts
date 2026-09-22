/** Read tool results across v3 logs and v4's flattened ToolMessage shape. */
export interface ToolResultRecord {
  callId: string
  content: readonly unknown[]
  isError: boolean
}

export function toolResultOf(data: unknown): ToolResultRecord | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const message = (data as { message?: Record<string, unknown> }).message
  if (message === undefined || !Array.isArray(message.content)) return undefined
  const source = message.source as { callId?: unknown } | undefined
  const first = message.content[0] as { type?: unknown; toolCallId?: unknown; content?: unknown; isError?: unknown } | undefined
  const nested = first?.type === 'tool-result' ? first : undefined
  const id = source?.callId ?? message.toolCallId ?? nested?.toolCallId
  if (typeof id !== 'string') return undefined
  const content = nested === undefined ? message.content : nested.content
  if (!Array.isArray(content)) return undefined
  return { callId: id, content, isError: (nested?.isError ?? message.isError) === true }
}
