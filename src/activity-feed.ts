/**
 * 活动快报(`/ypuddin/activity`)— 工作台角钮左边那个活动面板的宿主数据口:一个
 * 会话此刻"正在发生什么"的四切面,全部从会话日志推导(冷/热会话一致,重放即得):
 *   - 「智能体」:子代理 spawn 工具调用 + "started subagent <id>" 结果 + 后续
 *     "Background subagent <id> finished/failed" 通知消息 → 运行中/完成/失败;
 *   - 「进程」:bash run_in_background 调用 + 结果里的 jobId + "background job
 *     <id> finished [status: …]" 通知 → 同上;
 *   - 「产物」:复用工作台的日志重放推导(和对话区每轮「产物」脚注同一套词汇);
 *   - 「来源」:日志里 read/grep/glob 系列工具调用的文件参数(agent 读过/搜过的)。
 * 不走 jobs 注册表:continuable 模式的子代理(当前默认)根本不在册,而日志对
 * 一次性与 continuable、实时与历史一视同仁。
 * 轮询友好:响应带 maxSeq(最长的已处理日志序),客户端不变就不重渲。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/activity-feed
 */

import { toolResultOf } from './session-result.ts'
import { isShellJobId, SHELL_JOB_ID_SOURCE } from './job-identity.ts'
import { isAbsolute, resolve } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import { resolveSessionCwd } from './git.ts'
import { listDeliverables, sessionEvents, workspaceRelativeFile } from './workbench.ts'
import { denied, respondJson } from './manage-shared.ts'
import type { ToolsSettings } from './settings.ts'

/** 路由路径;回路级鉴权与 workbench 路由一致(仅本机/经插件代理)。 */
export const ACTIVITY_ROUTE_PATH = '/ypuddin/activity'

/** 「来源」一行:agent 碰过的一个文件。 */
interface SourceItem {
  path: string
  /** 工作区内相对路径;区外为 null。 */
  rel: string | null
  count: number
  lastSeq: number
  lastTime: number | null
}

/** 智能体/进程一行的公共形状(面板的 JobRow)。 */
interface ActivityRow {
  id: string
  callId?: string
  /** Tool-result timestamp bounding the creation of this exact job instance. */
  jobResultAt?: number
  label: string
  status: string
  detail: string | null
  startedAt: number
  finishedAt: number | null
}

/** 读类工具的集合:`tool/call` 的 name 落在里面就抽它的文件参数当「来源」。 */
const READ_TOOLS = new Set(['read', 'grep', 'glob', 'read_image'])
/** 子代理委派工具(standard 的 subagent、轻量预设的 subagent_spawn、fork 变体)。 */
const SUBAGENT_TOOLS = new Set(['subagent', 'subagent_spawn', 'subagent_fork'])

interface LogEvent { type?: unknown; seq?: unknown; time?: unknown; data?: unknown }

/** 取事件 data 里工具调用/结果的公共字段。 */
function callFields(ev: LogEvent): { callId: string; name: string; args: Record<string, unknown> } | undefined {
  const data = ev.data as { callId?: unknown; name?: unknown; arguments?: unknown } | undefined
  if (data === undefined || typeof data.callId !== 'string' || typeof data.name !== 'string' || typeof data.arguments !== 'string') return undefined
  try {
    return { callId: data.callId, name: data.name, args: JSON.parse(data.arguments) as Record<string, unknown> }
  } catch { return undefined }
}

/** Normalize v3/v4 result messages before extracting notices and status. */
function resultText(ev: LogEvent): { callId: string; text: string; isError: boolean } | undefined {
  const result = toolResultOf(ev.data)
  if (result === undefined) return undefined
  const texts = (result.content as { type?: unknown; text?: unknown }[])
    .filter(block => block?.type === 'text').map(block => String(block.text))
  return { callId: result.callId, text: texts.join('\n'), isError: result.isError }
}

/** 用户消息里的文本块(子代理/后台任务的完成通知都是 user 消息)。 */
function messageTexts(ev: LogEvent): string[] {
  const data = ev.data as { content?: unknown } | undefined
  if (!Array.isArray(data?.content)) return []
  return (data.content as { type?: unknown; text?: unknown }[]).filter(b => b?.type === 'text').map(b => String(b.text))
}

/** 一趟扫完:来源 + 智能体 + 进程 + maxSeq。 */
export function extractActivity(events: readonly unknown[], root: string | undefined, sessionId?: string, originalRoot = root): {
  sources: SourceItem[]
  agents: ActivityRow[]
  processes: ActivityRow[]
  maxSeq: number
} {
  const sourcesByPath = new Map<string, { count: number; lastSeq: number; lastTime: number | null }>()
  const agentByCall = new Map<string, ActivityRow>()
  const agentByChild = new Map<string, ActivityRow>()
  const procByCall = new Map<string, ActivityRow>()
  const procByJob = new Map<string, ActivityRow>()
  const visibleProcesses = new Set<string>()
  const jobControls = new Map<string, { name: string; id?: string }>()
  let maxSeq = 0
  let remoteHost = false
  let directory = originalRoot
  for (const raw of events) {
    const ev = raw as LogEvent
    if (ev === null || typeof ev !== 'object') continue
    const seq = typeof ev.seq === 'number' ? ev.seq : 0
    if (seq > maxSeq) maxSeq = seq
    const time = typeof ev.time === 'number' ? ev.time : null
    if (ev.type === 'workspace-root/change') {
      const { cwd, host } = ev.data as { cwd?: unknown; host?: unknown } ?? {}
      remoteHost = host !== undefined
      if (typeof cwd === 'string' && isAbsolute(cwd)) directory = cwd
      continue
    }
    if (ev.type === 'job/registered' || ev.type === 'job/settled') {
      const data = ev.data as { jobId?: unknown; owner?: unknown; label?: unknown; kind?: unknown; startedAt?: unknown; finishedAt?: unknown; status?: unknown; detail?: unknown; toolCall?: { callId?: unknown; rootCallId?: unknown } } | undefined
      if (data === undefined || typeof data.jobId !== 'string' || !isShellJobId(data.jobId)
        || (sessionId !== undefined && data.owner !== sessionId) || typeof data.startedAt !== 'number') continue
      const callId = typeof data.toolCall?.callId === 'string' ? data.toolCall.callId : undefined
      const row = procByJob.get(data.jobId) ?? (callId === undefined ? undefined : procByCall.get(callId)) ?? {
        id: data.jobId, callId,
        label: typeof data.label === 'string' ? data.label : data.jobId,
        status: 'running', detail: null, startedAt: data.startedAt, finishedAt: null,
      }
      const key = callId ?? data.jobId
      row.id = data.jobId
      row.startedAt = data.startedAt
      row.jobResultAt = time ?? data.startedAt
      if (ev.type === 'job/settled') {
        row.status = typeof data.status === 'string' ? data.status : 'failed'
        row.finishedAt = typeof data.finishedAt === 'number' ? data.finishedAt : time
        row.detail = typeof data.detail === 'string' ? data.detail : row.detail
      }
      procByCall.set(key, row); procByJob.set(data.jobId, row); visibleProcesses.add(key)
      continue
    }
    if (ev.type === 'tool/call') {
      const call = callFields(ev)
      if (call === undefined) continue
      if (SUBAGENT_TOOLS.has(call.name)) {
        const row: ActivityRow = {
          id: call.callId,
          label: typeof call.args.description === 'string' ? call.args.description : (typeof call.args.prompt === 'string' ? call.args.prompt.slice(0, 60) : '子代理'),
          status: 'running',
          detail: null,
          startedAt: time ?? 0,
          finishedAt: null,
        }
        agentByCall.set(call.callId, row)
        continue
      }
      if (['job_output', 'job_list', 'job_kill'].includes(call.name)) {
        jobControls.set(call.callId, { name: call.name, id: typeof call.args.job_id === 'string' ? call.args.job_id : undefined })
        continue
      }
      if ((call.name === 'bash' || call.name === 'pwsh') && typeof call.args.command === 'string') {
        if (call.args.run_in_background === true) visibleProcesses.add(call.callId)
        procByCall.set(call.callId, {
          id: call.callId,
          callId: call.callId,
          label: call.args.command,
          status: 'running',
          detail: null,
          startedAt: time ?? 0,
          finishedAt: null,
        })
        continue
      }
      if (!remoteHost && READ_TOOLS.has(call.name)) {
        const given = call.args.file_path ?? call.args.path
        if (typeof given !== 'string' || given.length === 0) continue
        const path = directory === undefined ? given : resolve(directory, given)
        const prev = sourcesByPath.get(path)
        sourcesByPath.set(path, { count: (prev?.count ?? 0) + 1, lastSeq: Math.max(prev?.lastSeq ?? 0, seq), lastTime: time ?? prev?.lastTime ?? null })
      }
      continue
    }
    if (ev.type === 'tool/result') {
      const result = resultText(ev)
      if (result === undefined) continue
      const control = jobControls.get(result.callId)
      if (control !== undefined && !result.isError) {
        const update = (id: string | undefined, status: string): void => {
          const row = id === undefined ? undefined : procByJob.get(id)
          if (row === undefined) return
          row.status = status
          row.finishedAt = status === 'running' || status === 'stopping' ? null : row.finishedAt ?? time
        }
        if (control.name === 'job_output') {
          const status = [...result.text.matchAll(/^\[status: (running|stopping|completed|killed|failed)\b[^\]]*\]\s*$/gm)].at(-1)?.[1]
          if (status !== undefined) update(control.id, status)
        } else if (control.name === 'job_list') {
          for (const match of result.text.matchAll(new RegExp(`^(${SHELL_JOB_ID_SOURCE}) \\[(?:bash|pwsh)\\] (running|stopping|completed|killed|failed)\\b`, 'gm'))) update(match[1], match[2] as string)
        } else if (result.text.includes('requested cancellation')) update(control.id, 'stopping')
        continue
      }
      const agent = agentByCall.get(result.callId)
      if (agent !== undefined) {
        if (result.isError) {
          agent.status = 'failed'
          agent.detail = result.text.slice(0, 200)
          agent.finishedAt = time
        } else {
          const child = /started subagent ([A-Za-z0-9_./-]+)/.exec(result.text)?.[1]
          if (child !== undefined) { agent.id = child; agentByChild.set(child, agent) }
          else { agent.status = 'completed'; agent.finishedAt = time }
        }
        continue
      }
      const proc = procByCall.get(result.callId)
      if (proc !== undefined) {
        if (result.isError) {
          proc.status = 'failed'
          proc.detail = result.text.slice(0, 200)
          proc.finishedAt = time
        } else {
          const job = new RegExp(`(?:started background job|moved to background job) (${SHELL_JOB_ID_SOURCE})\\b`).exec(result.text)?.[1]
          if (job !== undefined) {
            proc.id = job
            if (time !== null) proc.jobResultAt = time
            procByJob.set(job, proc); visibleProcesses.add(result.callId)
          }
        }
      }
      continue
    }
    if (ev.type === 'user/message') {
      for (const text of messageTexts(ev)) {
        const doneAgent = /Background subagent ([A-Za-z0-9_./-]+) (finished|failed|killed|cancelled|was stopped|ran out of room|declined the task|ended abnormally)/.exec(text)
        if (doneAgent !== null) {
          const row = agentByChild.get(doneAgent[1] as string)
          if (row !== undefined && row.finishedAt === null) {
            row.status = doneAgent[2] === 'finished' ? 'completed'
              : ['was stopped', 'killed', 'cancelled'].includes(doneAgent[2] as string) ? 'cancelled' : 'failed'
            row.finishedAt = time
          }
        }
        const doneJob = new RegExp(`background job (${SHELL_JOB_ID_SOURCE}) \\(([^)]*)\\) finished \\[status: (\\w+)[^\\]]*\\]`).exec(text)
        if (doneJob !== null) {
          const row = procByJob.get(doneJob[1] as string)
          if (row !== undefined && row.finishedAt === null) {
            row.status = doneJob[3] === 'completed' ? 'completed' : doneJob[3] as string
            row.detail = (doneJob[2] as string)
            row.finishedAt = time
          }
        }
      }
    }
  }
  const byRecent = (a: ActivityRow, b: ActivityRow): number => b.startedAt - a.startedAt
  const runningFirst = (a: ActivityRow, b: ActivityRow): number => {
    const ar = a.status === 'running' ? 0 : 1
    const br = b.status === 'running' ? 0 : 1
    return ar - br || byRecent(a, b)
  }
  return {
    sources: [...sourcesByPath.entries()]
      .map(([path, row]): SourceItem => ({
        path,
        rel: root === undefined ? null : workspaceRelativeFile(root, path),
        count: row.count,
        lastSeq: row.lastSeq,
        lastTime: row.lastTime,
      }))
      .sort((a, b) => b.lastSeq - a.lastSeq)
      .slice(0, 30),
    agents: [...agentByCall.values()].sort(runningFirst).slice(0, 20),
    processes: [...procByCall.entries()].filter(([id]) => visibleProcesses.has(id)).map(([, row]) => row).sort(runningFirst).slice(0, 20),
    maxSeq,
  }
}

async function handleGet(ctx: Context, res: ServerResponse, url: string): Promise<void> {
  const sessionId = new URL(url, 'http://localhost').searchParams.get('session') ?? ''
  if (sessionId.length === 0 || sessionId.length > 200) { respondJson(res, 400, { error: 'session 缺失' }); return }
  const root = await resolveSessionCwd(ctx, sessionId)
  const events = await sessionEvents(ctx, sessionId)
  const activity = extractActivity(events, root, sessionId, await resolveSessionCwd(ctx, sessionId, true))
  // Awaited reads/kills may suppress a separate completion notice. The native
  // registry is authoritative while live; the log remains the cold fallback.
  const jobs = ctx.get('jobs') as { list(owner: string): { id: string; owner?: string; status: string; startedAt: number; finishedAt?: number; detail?: string }[] } | undefined
  try {
    for (const job of jobs?.list(sessionId) ?? []) {
      if (job.owner !== sessionId) continue
      const row = activity.processes.find(row => row.id === job.id && row.startedAt <= job.startedAt
        && row.jobResultAt !== undefined && job.startedAt <= row.jobResultAt)
      if (row === undefined) continue
      row.status = job.status; row.finishedAt = job.finishedAt ?? null; row.detail = job.detail ?? row.detail
    }
  } catch { /* disposed registry: keep durable evidence */ }
  const deliverables = root === undefined ? { items: [] } : await listDeliverables(ctx, sessionId, root)
  respondJson(res, 200, {
    agents: activity.agents,
    jobs: activity.processes,
    deliverables: deliverables.items.slice(0, 30),
    sources: activity.sources,
    maxSeq: activity.maxSeq,
  })
}

/** 安装:功能开着才注册路由;关着返回 404,客户端面板不显示。 */
export function installActivityFeed(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  let dispose: (() => void) | undefined
  const sync = (): void => {
    const on = scope.get().activityEnabled !== false
    if (on && dispose === undefined) {
      dispose = ctx.webServer.register({
        kind: 'exact',
        path: ACTIVITY_ROUTE_PATH,
        handler: (req: IncomingMessage, res: ServerResponse) => {
          if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
          if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }); res.end(); return }
          handleGet(ctx, res, req.url ?? '').catch((error: unknown) => {
            respondJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
          })
        },
      })
    } else if (!on && dispose !== undefined) {
      const off = dispose
      dispose = undefined
      off()
    }
  }
  const unwatch = scope.watch(() => { sync() })
  sync()
  return () => { unwatch(); dispose?.() }
}
