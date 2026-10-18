import type { Context } from '@deepseek-ai/cordis'
import { sessionEvents } from './workbench.ts'
import { toolResultOf } from './session-result.ts'
import { isShellJobId } from './job-identity.ts'

/** Read native jobs without consuming the model's output cursor. */
export async function readJobOutput(ctx: Context, sessionId: string, id: string, callId?: string): Promise<{ text: string; status: string; historical: boolean }> {
  if (!isShellJobId(id)) throw new Error('进程尚未取得后台任务编号')
  // Job numbers may be reused after a Host restart. Bind a row to its exact
  // tool invocation and only use the live registry when timestamps agree.
  const events = callId === undefined ? undefined : await sessionEvents(ctx, sessionId)
  const records = (events ?? []) as { type?: string; time?: number; data?: Record<string, unknown> }[]
  const registered = records.findIndex(e => e.type === 'job/registered' && e.data?.jobId === id && e.data.owner === sessionId
    && (e.data.toolCall as { callId?: unknown } | undefined)?.callId === callId)
  const toolStart = records.findIndex(e => e.type === 'tool/call' && e.data?.callId === callId && ['bash', 'pwsh'].includes(String(e.data?.name)))
  const start = toolStart >= 0 ? toolStart : registered
  const toolResult = records.findIndex(e => e.type === 'tool/result' && toolResultOf(e.data)?.callId === callId)
  const resultIndex = toolResult >= 0 ? toolResult : registered
  const matchesId = (data: unknown): boolean => {
    const result = toolResultOf(data)
    return result !== undefined && !result.isError && new RegExp(`\\b${id}\\b`).test(JSON.stringify(result.content))
  }
  if (callId !== undefined && (start < 0 || resultIndex < start || (registered < 0 && !matchesId(records[resultIndex]?.data)))) throw new Error('该任务调用不属于当前会话')
  const shellCalls = new Set(records.filter(e => e.type === 'tool/call' && ['bash', 'pwsh'].includes(String(e.data?.name))).map(e => e.data?.callId))
  const nextInstance = records.findIndex((e, i) => i > resultIndex && e.type === 'tool/result' && matchesId(e.data)
    && shellCalls.has(toolResultOf(e.data)?.callId))
  const history = callId === undefined ? undefined : records.slice(resultIndex, nextInstance < 0 ? undefined : nextInstance)
  const jobs = ctx.get('jobs') as {
    get(id: string, owner: string): { owner?: string; status: string; startedAt: number }
    readAt(id: string, from: number, owner: string): { chunks: { text: string }[]; lossy: boolean }
  } | undefined
  if (jobs !== undefined) {
    let job: ReturnType<NonNullable<typeof jobs>['get']> | undefined
    try { job = jobs.get(id, sessionId) } catch { /* cold or expired job: inspect only this session's durable records */ }
    const exactInstance = callId === undefined || (nextInstance < 0 && typeof job?.startedAt === 'number'
      && (registered >= 0 ? job.startedAt === records[registered]?.data?.startedAt
        : job.startedAt >= (records[start]?.time ?? Infinity) && job.startedAt <= (records[resultIndex]?.time ?? -Infinity)))
    if (job !== undefined && exactInstance) {
      if (job.owner !== sessionId) throw new Error('后台任务不属于当前会话')
      const output = jobs.readAt(id, 0, sessionId)
      return { text: (output.lossy ? '[早期输出已超出保留范围]\n' : '') + output.chunks.map(c => c.text).join('').slice(-200_000), status: job.status, historical: false }
    }
  }
  const pieces: string[] = []
  const calls = new Set<string>()
  const refers = (text: string): boolean => new RegExp(`\\b${id}\\b`).test(text)
  for (const raw of history ?? await sessionEvents(ctx, sessionId)) {
    const ev = raw as { type?: string; data?: Record<string, unknown> }
    const data = ev.data
    if (!data) continue
    if (ev.type === 'tool/call' && data.name === 'job_output' && typeof data.arguments === 'string') {
      try {
        const args = JSON.parse(data.arguments) as Record<string, unknown>
        if ((args.job_id ?? args.jobId) === id && typeof data.callId === 'string') calls.add(data.callId)
      } catch { /* invalid historical arguments */ }
    }
    if (ev.type === 'tool/result') {
      const result = toolResultOf(data)
      if (result === undefined) continue
      const text = (result.content as { type?: string; text?: string }[]).filter(c => c.type === 'text').map(c => c.text ?? '').join('\n')
      if (calls.has(result.callId) || refers(text)) pieces.push(text)
    }
    if (ev.type === 'user/message' && Array.isArray(data.content)) {
      for (const block of data.content as { type?: string; text?: string }[]) {
        if (block.type === 'text' && typeof block.text === 'string' && block.text.includes(`background job ${id} `)) pieces.push(block.text)
      }
    }
  }
  if (pieces.length === 0) throw new Error('该会话没有可读取的任务记录，运行时输出可能已过期')
  return { text: pieces.join('\n\n').slice(-200_000), status: '历史记录（非完整实时输出）', historical: true }
}
