/**
 * 当前会话"正在干什么"——宠物与主题轮次状态条共用的一份推导。
 *
 * DSH 0.4 按轮次发布聊天节点。只读当前轮的工具和助手消息，避免流式更新时扫描历史。
 * 审批和提问等待状态来自 uiSession。
 *
 * 工具姿势有 1.5s 的保持:两次工具调用之间有几十到几百毫秒的空档,不保持的话每次
 * 调用都会思考↔工具来回闪。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/activity
 */

import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'

/** Minimal observable store face (matches DSH's ObservableSnapshot). */
export interface Obs<T> { getSnapshot(): T; subscribe(callback: () => void): () => void }

/** 模型这一步在做的事;工具按动作分桶,名字即宠物动作文件夹名。 */
export type Activity =
  | 'thinking' | 'answering'
  | 'tool-read' | 'tool-edit' | 'tool-run' | 'tool-web' | 'tool-agent' | 'tool'

export interface ActivitySnapLike {
  running?: boolean
}

/** 0.1.7 Session face also exposes projections on the selected binding. */
export interface ActivitySessionSource extends Obs<ActivitySnapLike> {
  projections?: { faceOf(key: string): Obs<unknown> | undefined }
}

/** 推导要用到的服务(全部可选——缺哪个就少哪种信号,不报错)。 */
export interface ActivitySources {
  sessions?: {
    list?: Obs<{ current?: string }>
    binding?(id: string): { session?: Obs<ActivitySnapLike> } | undefined
  }
  /** DSH 0.1.7's selected Session binding. */
  currentBinding?: Obs<{ key?: string; hooks?: { session?: ActivitySessionSource } }>
  /** `ctx.uiConversation`(0.1.5+)。 */
  conversation?: { binding(id: string): { target(name: 'chat'): Obs<ChatSnapshot | undefined> } }
  /** `ctx.uiSession.pendingInteractions`(0.1.5+)。 */
  pendingInteractions?: Obs<ReadonlyMap<string, unknown>>
  /** DSH 0.1.7's unified running/pending status projection. */
  sessionStatus?: Obs<ReadonlyMap<string, { running?: boolean; pendingInteraction?: unknown }>>
}

/** 一次推导的结果。 */
export interface ActivityState {
  sessionId: string
  running: boolean
  /** 有审批 / 提问挂着等用户。 */
  waiting: boolean
  /** running 时的活动;不在跑就是 undefined。 */
  activity: Activity | undefined
  /** 正在跑的工具名(有的话),给文案用。 */
  toolName: string | undefined
}

/** 工具切换空档里保持上一个工具姿势的时长。 */
const TOOL_HOLD_MS = 1_500

/** Map a model-facing tool name onto an action bucket. */
export function toolBucket(name: string): Activity {
  if (/^(read|read_image|grep|glob)$/.test(name)) return 'tool-read'
  if (/^(edit|write|apply_patch|str_replace_editor)$/.test(name)) return 'tool-edit'
  if (/^(bash|pwsh|exec_command|write_stdin)$/.test(name) || /^(user_)?terminal_/.test(name)) return 'tool-run'
  if (/^web_/.test(name)) return 'tool-web'
  if (/agent|send_message|workflow/.test(name)) return 'tool-agent'
  return 'tool'
}

/**
 * 跟着当前会话推导活动状态的订阅源。首个订阅者到来才开始跟踪,最后一个走了就全部
 * 解绑;快照按引用比较,值没变不通知。
 */
export class ActivityFeed implements Obs<ActivityState> {
  private readonly listeners = new Set<() => void>()
  private state: ActivityState = { sessionId: '', running: false, waiting: false, activity: undefined, toolName: undefined }
  private boundSession = ''
  private session: Obs<ActivitySnapLike> | undefined
  private chat: Obs<ChatSnapshot | undefined> | undefined
  private unsubs: (() => void)[] = []
  private rootUnsubs: (() => void)[] = []
  private lastBucket: Activity | undefined
  private lastBucketAt = 0
  private holdTimer: number | undefined

  constructor(private readonly sources: ActivitySources) {}

  getSnapshot(): ActivityState { return this.state }

  subscribe(callback: () => void): () => void {
    if (this.listeners.size === 0) this.start()
    this.listeners.add(callback)
    return () => {
      this.listeners.delete(callback)
      if (this.listeners.size === 0) this.stop()
    }
  }

  private start(): void {
    const list = this.sources.sessions?.list
    if (list !== undefined) this.rootUnsubs.push(list.subscribe(() => { this.recompute() }))
    const pending = this.sources.pendingInteractions
    if (pending !== undefined) this.rootUnsubs.push(pending.subscribe(() => { this.recompute() }))
    const current = this.sources.currentBinding
    if (current !== undefined) this.rootUnsubs.push(current.subscribe(() => { this.recompute() }))
    const status = this.sources.sessionStatus
    if (status !== undefined) this.rootUnsubs.push(status.subscribe(() => { this.recompute() }))
    this.recompute()
  }

  private stop(): void {
    for (const off of this.rootUnsubs) off()
    this.rootUnsubs = []
    this.unbind()
    this.boundSession = ''
    if (this.holdTimer !== undefined) { window.clearTimeout(this.holdTimer); this.holdTimer = undefined }
  }

  private unbind(): void {
    for (const off of this.unsubs) off()
    this.unsubs = []
    this.session = undefined
    this.chat = undefined
  }

  /** Re-resolve the current session's faces when the selection changes. */
  private rebind(): void {
    const current = this.sources.sessions?.list?.getSnapshot().current
      ?? this.sources.currentBinding?.getSnapshot().key
      ?? ''
    let session: Obs<ActivitySnapLike> | undefined
    try {
      session = this.sources.sessions?.binding?.(current)?.session
        ?? (this.sources.currentBinding?.getSnapshot().key === current
          ? this.sources.currentBinding.getSnapshot().hooks?.session
          : undefined)
    } catch { /* a generation may have just been released */ }
    if (current === this.boundSession && this.session === session && session !== undefined) return
    this.boundSession = current
    this.unbind()
    this.lastBucket = undefined
    if (current.length === 0) return
    this.session = session
    if (this.session !== undefined) this.unsubs.push(this.session.subscribe(() => { this.recompute() }))
    try {
      this.chat = this.sources.conversation?.binding(current).target('chat')
    } catch {
      // 会话还没物化(unknown session)或旧宿主没有这个服务:只靠快照上的旧字段。
      this.chat = undefined
    }
    if (this.chat !== undefined) this.unsubs.push(this.chat.subscribe(() => { this.recompute() }))
  }

  private recompute(): void {
    this.rebind()
    const now = Date.now()
    const snap = this.session?.getSnapshot()
    const status = this.sources.sessionStatus?.getSnapshot().get(this.boundSession)
    const running = snap?.running === true || status?.running === true
    const pendingMap = this.sources.pendingInteractions?.getSnapshot()
    const waiting = status?.pendingInteraction !== undefined
      || (pendingMap !== undefined && this.boundSession.length > 0 && pendingMap.has(this.boundSession))
    let activity: Activity | undefined
    let toolName: string | undefined
    if (running) {
      const chat = this.chat?.getSnapshot()
      const turn = chat?.timeline.turnOrder.at(-1)
      const active = chat && turn !== undefined && chat.timeline.turns.get(turn)?.status === 'open'
      const calls = active ? chat.nodes.turnDataSource(turn, 'tool-call').getSnapshot() : []
      const last = calls.findLast(({ root }) => !('kind' in root))?.root
      if (last?.name) {
        activity = toolBucket(last.name)
        toolName = last.name
        this.lastBucket = activity
        this.lastBucketAt = now
      } else if (this.lastBucket !== undefined && now - this.lastBucketAt < TOOL_HOLD_MS) {
        activity = this.lastBucket
        // 保持期结束要再算一次,否则姿势会一直挂到下一个事件。
        if (this.holdTimer === undefined) {
          this.holdTimer = window.setTimeout(() => { this.holdTimer = undefined; this.recompute() }, TOOL_HOLD_MS - (now - this.lastBucketAt) + 20)
        }
      } else {
        const step = active ? chat.nodes.turnDataSource(turn, 'assistant-step').getSnapshot().at(-1) : undefined
        activity = step?.status === 'running' && step.blocks.at(-1)?.kind === 'text' ? 'answering' : 'thinking'
      }
    } else {
      this.lastBucket = undefined
    }
    const prev = this.state
    if (prev.sessionId === this.boundSession && prev.running === running && prev.waiting === waiting
      && prev.activity === activity && prev.toolName === toolName) return
    this.state = { sessionId: this.boundSession, running, waiting, activity, toolName }
    for (const listener of this.listeners) listener()
  }
}
