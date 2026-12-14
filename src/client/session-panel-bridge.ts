/**
 * DSH 0.3.0+ 原生「会话面板」融合桥接 — 优先保留原生 `ui-session-panel`
 * 自带的「环境 / 子智能体 / 共享任务 / 后台任务 / 电脑操作」，把我们独有的
 * 「产物（已写入/修改的工作区文件）」与「来源（AI 读取/检索过的文件）」通过
 * `ctx.sessionPanelActivities` 无缝注册进原生会话面板，点击条目直接在原生
 * 右侧边栏打开预览。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/session-panel-bridge
 */

import { createElement as h, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  SessionPanelActivities,
  SessionPanelActivityItem,
} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { RemoteAccessStore, Slots } from './store.ts'
import type { ActivityFeed } from './activity.ts'

const ACTIVITY_ROUTE = '/ypuddin/activity'

interface FileRow {
  path: string
  rel: string | null
  count?: number
  lastTime?: number | null
  exists?: boolean
}

interface FeedResponse {
  deliverables?: FileRow[]
  sources?: FileRow[]
  maxSeq?: number
}

interface SidebarRightOpener {
  openResource?(address: string): void
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%3A/gi, ':')
}

function sessionFileAddress(sessionId: string, rel: string): string {
  const normalized = rel.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  return `dsh-resource://file/session/${encodeSegment(sessionId)}/${normalized.split('/').map(encodeSegment).join('/')}`
}

function ArtifactsIcon(): ReactNode {
  return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
    h('path', {
      d: 'M3.5 2.5h5.8L12.5 5.7v7.8a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z',
      stroke: 'currentColor', strokeWidth: 1.35, strokeLinejoin: 'round',
    }),
    h('path', { d: 'M9 2.5v3.5h3.5', stroke: 'currentColor', strokeWidth: 1.35, strokeLinejoin: 'round' }))
}

function SourcesIcon(): ReactNode {
  return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
    h('circle', { cx: 7, cy: 7, r: 4.2, stroke: 'currentColor', strokeWidth: 1.35 }),
    h('path', { d: 'M10.2 10.2 13.5 13.5', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }))
}

interface SessionChannel {
  artifacts: readonly SessionPanelActivityItem[]
  sources: readonly SessionPanelActivityItem[]
  artifactsSig: string
  sourcesSig: string
  listeners: Set<() => void>
  timer: number | undefined
  inflight: boolean
  abort: AbortController | undefined
  offFeed: (() => void) | undefined
}

const ARTIFACTS_ID = 'yp-artifacts'
const SOURCES_ID = 'yp-sources'

/**
 * Mount the native SessionPanel bridge while `ctx.sessionPanelActivities` is present.
 * Returns a disposer cleaning up all registrations and timers.
 */
export function installSessionPanelBridge(
  ctx: Context,
  store: RemoteAccessStore,
  feed: ActivityFeed,
): () => void {
  const fiber = ctx.inject(['sessionPanelActivities'], (scope: Context) => {
    const activities = scope.get('sessionPanelActivities') as SessionPanelActivities | undefined
    const slots = scope.get('slots') as Slots | undefined
    if (activities === undefined) return

    const channels = new Map<string, SessionChannel>()

    const openWorkspaceFile = (sessionId: string, rel: string): void => {
      const sidebar = scope.get('sidebarRight') as SidebarRightOpener | undefined
      sidebar?.openResource?.(sessionFileAddress(sessionId, rel))
    }

    const pollSession = async (sessionId: string, ch: SessionChannel): Promise<void> => {
      if (ch.inflight || ch.listeners.size === 0) return
      ch.inflight = true
      const controller = new AbortController()
      ch.abort = controller
      try {
        const res = await fetch(`${ACTIVITY_ROUTE}?session=${encodeURIComponent(sessionId)}`, { signal: controller.signal })
        if (!res.ok) return
        const body = await res.json() as FeedResponse
        const deliverables = Array.isArray(body.deliverables) ? body.deliverables : []
        const sources = Array.isArray(body.sources) ? body.sources : []

        const nextArtifactsSig = JSON.stringify(deliverables.map(r => [r.path, r.rel, r.exists, r.lastTime]))
        const nextSourcesSig = JSON.stringify(sources.map(r => [r.path, r.rel, r.count, r.lastTime]))
        let changed = false

        if (nextArtifactsSig !== ch.artifactsSig) {
          ch.artifactsSig = nextArtifactsSig
          ch.artifacts = deliverables.map((row): SessionPanelActivityItem => {
            const label = row.rel ?? row.path
            const exists = row.exists !== false
            return {
              id: `art:${row.path}`,
              status: exists ? 'done' : 'canceled',
              text: label,
              time: row.lastTime ?? null,
              action: exists && row.rel !== null
                ? { kind: 'goto', onClick: () => { openWorkspaceFile(sessionId, row.rel!) } }
                : undefined,
              details: {
                title: label,
                statusText: exists ? '已生成' : '已删除',
                description: [row.path],
              },
            }
          })
          changed = true
        }

        if (nextSourcesSig !== ch.sourcesSig) {
          ch.sourcesSig = nextSourcesSig
          ch.sources = sources.map((row): SessionPanelActivityItem => {
            const label = row.rel ?? row.path
            return {
              id: `src:${row.path}`,
              status: 'inactive',
              text: label,
              time: row.count !== undefined && row.count > 1 ? `${String(row.count)}次` : (row.lastTime ?? null),
              action: row.rel !== null
                ? { kind: 'goto', onClick: () => { openWorkspaceFile(sessionId, row.rel!) } }
                : undefined,
              details: {
                title: label,
                statusText: '已读取',
                description: [row.path],
              },
            }
          })
          changed = true
        }

        if (changed) {
          for (const listener of [...ch.listeners]) listener()
        }
      } catch {
        // Ignore transient fetch/abort errors; next tick retries.
      } finally {
        ch.inflight = false
        if (ch.abort === controller) ch.abort = undefined
      }
    }

    const scheduleSession = (sessionId: string, ch: SessionChannel): void => {
      if (ch.timer !== undefined) clearTimeout(ch.timer)
      if (ch.listeners.size === 0) return
      const running = feed.getSnapshot().running && feed.getSnapshot().sessionId === sessionId
      const delay = running ? 3000 : 12000
      ch.timer = window.setTimeout(() => {
        ch.timer = undefined
        void pollSession(sessionId, ch).finally(() => { scheduleSession(sessionId, ch) })
      }, delay)
    }

    const getChannel = (sessionId: string): SessionChannel => {
      let ch = channels.get(sessionId)
      if (ch === undefined) {
        ch = {
          artifacts: [],
          sources: [],
          artifactsSig: '',
          sourcesSig: '',
          listeners: new Set(),
          timer: undefined,
          inflight: false,
          abort: undefined,
          offFeed: undefined,
        }
        channels.set(sessionId, ch)
      }
      return ch
    }

    const subscribeChannel = (sessionId: string, listener: () => void): (() => void) => {
      const ch = getChannel(sessionId)
      const first = ch.listeners.size === 0
      ch.listeners.add(listener)
      if (first) {
        let wasRunning = feed.getSnapshot().running
        ch.offFeed = feed.subscribe(() => {
          const snap = feed.getSnapshot()
          if (snap.sessionId === sessionId && (snap.running !== wasRunning || snap.running)) {
            wasRunning = snap.running
            void pollSession(sessionId, ch)
          }
        })
        void pollSession(sessionId, ch).finally(() => { scheduleSession(sessionId, ch) })
      }
      return () => {
        ch.listeners.delete(listener)
        if (ch.listeners.size === 0) {
          if (ch.timer !== undefined) { clearTimeout(ch.timer); ch.timer = undefined }
          ch.abort?.abort()
          ch.offFeed?.()
          ch.offFeed = undefined
        }
      }
    }

    const observe = (kind: 'artifacts' | 'sources') => (sessionId: SessionId) => {
      const id = String(sessionId)
      return {
        getSnapshot: () => {
          const ch = channels.get(id)
          return kind === 'artifacts' ? (ch?.artifacts ?? []) : (ch?.sources ?? [])
        },
        subscribe: (listener: () => void) => subscribeChannel(id, listener),
      }
    }

    let disposers: (() => void)[] = []
    const unmount = (): void => {
      for (const dispose of disposers) dispose()
      disposers = []
      for (const ch of channels.values()) {
        if (ch.timer !== undefined) clearTimeout(ch.timer)
        ch.abort?.abort()
        ch.offFeed?.()
      }
      channels.clear()
    }

    const sync = (): void => {
      const enabled = store.getSnapshot().value?.activityEnabled !== false
      if (enabled && disposers.length === 0) {
        disposers.push(
          activities.register({
            id: ARTIFACTS_ID,
            order: 350,
            showOnIsland: false,
            title: () => '产物',
            observe: observe('artifacts'),
          }),
          activities.register({
            id: SOURCES_ID,
            order: 360,
            showOnIsland: false,
            title: () => '来源',
            observe: observe('sources'),
          }),
        )
        if (slots !== undefined) {
          disposers.push(
            slots.inject('conversation.session.panel.activity.icon', () => slots.register({
              name: 'conversation.session.panel.activity.icon',
              key: ARTIFACTS_ID,
            }, ArtifactsIcon)),
            slots.inject('conversation.session.panel.activity.icon', () => slots.register({
              name: 'conversation.session.panel.activity.icon',
              key: SOURCES_ID,
            }, SourcesIcon)),
          )
        }
      } else if (!enabled && disposers.length > 0) {
        unmount()
      }
    }

    const unsubStore = store.subscribe(sync)
    sync()
    return () => {
      unsubStore()
      unmount()
    }
  })

  return () => { void fiber.dispose() }
}
