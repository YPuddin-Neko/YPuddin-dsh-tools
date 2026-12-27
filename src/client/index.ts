/**
 * Browser half assembly: inject the plugin stylesheet, register the toolbox
 * card into the plugin list, and register each feature's settings section —
 * gated so a section exists only while its feature is on (the card toggle is
 * the way in, and turning a feature off removes its nav entry).
 *
 * The card and pages live in their own modules (`./card.ts`, `./remote-access.ts`,
 * `./workbench.ts`); the shared data layer and UI primitives in `./store.ts` and
 * `./ui.ts`.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { RemoteAccessStore } from './store.ts'
import type { Props, Slots } from './store.ts'
import { injectStyles } from './ui.ts'
import { installStickyAnchorFix } from './sticky-anchor-fix.ts'
import { FeatureCard } from './card.ts'
import { RemoteSettingsPage } from './remote-access.ts'
import { PluginsPage } from './plugins-page.ts'
import { McpPage } from './mcp-page.ts'
import { SkillsPage } from './skills-page.ts'
import { installUiOptimize } from './ui-optimize.ts'
import { installArchiveDelete } from './archive-delete.ts'
import type { ArchiveSessionsFace, ArchiveWorkspacesFace } from './archive-delete.ts'
import { installPasteToFile } from './paste-file.ts'
import { UiOptimizePage } from './ui-optimize-page.ts'
import { installGitUi } from './git-ui.ts'
import type { GitSessionSource } from './git-ui.ts'
import { installDiffPill } from './diff-pill.ts'
import { installSessionPanelBridge } from './session-panel-bridge.ts'
import { installSidebarRightBridge } from './sidebar-right-bridge.ts'
import { installAgentPip } from './agent-pip.ts'
import { WorkbenchPage } from './workbench-page.ts'
import { ActivityFeed } from './activity.ts'
import { ModelEffortSeat } from './model-seat.ts'
import type { ModelDirectoriesService, ModelSeatInjected, SelectTeamMode, SessionsForSeat } from './model-seat.ts'
import { installPet } from './pet.ts'
import type { PetSources } from './pet.ts'
import { installTurnStatusSkin } from './turn-status.ts'
import { PetPage } from './pet-page.ts'
import { MemoryPage } from './memory-page.ts'
import { installThemes } from './themes.ts'
import type { StardewThemeService } from './theme-stardew.ts'
import { ThemePage } from './theme-page.ts'

export const name = 'ypuddin-dsh-tools-client'
export const inject = ['slots', 'sessions', 'uiSession', 'uiConversation', 'connection']

export function apply(ctx: Context): void {
  const slots = ctx.get('slots') as Slots | undefined
  if (slots === undefined) return
  ctx.effect(() => injectStyles(), 'ypuddin-dsh-tools: stylesheet')
  ctx.effect(() => installStickyAnchorFix(), 'ypuddin-dsh-tools: sticky-anchor-fix')
  const store = new RemoteAccessStore()
  ctx.effect(() => () => { store.dispose() }, 'ypuddin-dsh-tools: settings store')
  void store.load()
  // Native settings pages, another browser and HMR may all edit our Config.
  // The local PUT response is only one producer of settings changes.
  ctx.inject(['remote'], (scope: Context) => {
    const remote = scope.get('remote') as { $on(event: string, fn: () => void): () => void } | undefined
    let queued = false
    let disposed = false
    const refresh = (): void => {
      if (queued || disposed) return
      queued = true
      queueMicrotask(() => { queued = false; if (!disposed) void store.load() })
    }
    const off = remote?.$on('settings/document-updated', refresh)
    const offReset = scope.on('connection/reset', refresh)
    refresh()
    return () => { disposed = true; off?.(); offReset() }
  })
  // The `sessions` client service carries the current conversation id; its
  // list store fires on session switches, so the git bar and workbench follow
  // the user. Read LAZILY via ctx.get on every use: since 0.1.2 the service is
  // provided after plugin clients apply (Remote controller boot), so a value
  // captured here would stay undefined forever.
  type SessionsService = {
    list?: {
      getSnapshot(): { current?: string; byId?: Record<string, { running?: boolean }> }
      subscribe(cb: () => void): () => void
    }
    binding?(id: string): { session?: { getSnapshot(): { running?: boolean; lastAgentError?: string | null }; subscribe(callback: () => void): () => void } } | undefined
    manager?: { select?(id: string): void }
    /** Full list re-pull from the host (DSH `sessions.refresh()`). */
    refresh?: () => void | Promise<void>
  }
  const sessionsOf = (): SessionsService | undefined => ctx.get('sessions') as SessionsService | undefined
  type CurrentBinding = {
    getSnapshot(): { key?: string; hooks?: { session?: { getSnapshot(): { running?: boolean; lastAgentError?: string | null }; subscribe(callback: () => void): () => void; projections?: { faceOf(key: string): { getSnapshot(): unknown; subscribe(callback: () => void): () => void } | undefined } } } }
    subscribe(callback: () => void): () => void
  }
  type UiSessionService = {
    adapter?: { current?: CurrentBinding }
    sessionStatus?: { getSnapshot(): ReadonlyMap<string, { running?: boolean; pendingInteraction?: unknown }>; subscribe(callback: () => void): () => void }
  }
  const uiSessionOf = (): UiSessionService | undefined => ctx.get('uiSession') as UiSessionService | undefined
  const currentBinding = (): CurrentBinding | undefined => uiSessionOf()?.adapter?.current
  const currentSessionId = (): string | undefined => {
    const legacy = sessionsOf()?.list?.getSnapshot().current
    return legacy ?? currentBinding()?.getSnapshot().key
  }
  const directorySource = () => currentBinding()?.getSnapshot().hooks?.session?.projections?.faceOf('workingDirectory')
  const currentDirectory = (): string | undefined => {
    const value = directorySource()?.getSnapshot()
    return typeof value === 'string' ? value : undefined
  }
  /**
   * Subscribe to the session list, surviving the 0.1.2 boot order: when the
   * service is not up yet at install time, poll until it appears (bounded),
   * then subscribe for real and fire one catch-up callback.
   */
  const lazySubscribe = (callback: () => void): (() => void) => {
    const list = sessionsOf()?.list
    if (list !== undefined) return list.subscribe(callback)
    let disposed = false
    let unsubscribe: (() => void) | undefined
    let tries = 0
    const timer = setInterval(() => {
      const late = sessionsOf()?.list
      tries += 1
      if (late === undefined) {
        if (tries > 240) clearInterval(timer)
        return
      }
      clearInterval(timer)
      if (disposed) return
      unsubscribe = late.subscribe(callback)
      callback()
    }, 500)
    return () => {
      disposed = true
      clearInterval(timer)
      unsubscribe?.()
    }
  }
  /** View selection and the Host catalog have independent lifetimes in 0.1.7. */
  const currentSubscribe = (callback: () => void): (() => void) => {
    let source: ReturnType<typeof directorySource>
    let offDirectory: (() => void) | undefined
    const sync = (): void => {
      const next = directorySource()
      if (next !== source) { offDirectory?.(); source = next; offDirectory = next?.subscribe(callback) }
      callback()
    }
    const disposers = [currentBinding()?.subscribe(sync), sessionsOf()?.list?.subscribe(sync)]
    source = directorySource()
    offDirectory = source?.subscribe(callback)
    return () => { offDirectory?.(); for (const dispose of disposers) dispose?.() }
  }
  // 导航栏 hover 卡的时间行要知道当前会话 id(去查 turn-times 路由);惰性读取,
  // 因为 0.1.2 起 sessions 服务在插件 apply 之后才注册(apply 时捕获=永远 undefined)。
  const runningSource = {
    currentId: currentSessionId,
  }
  ctx.effect(() => installUiOptimize(store, runningSource), 'ypuddin-dsh-tools: ui-optimize')
  ctx.effect(() => installArchiveDelete(store, () => sessionsOf() as ArchiveSessionsFace | undefined, () => ctx.get('workspaces') as ArchiveWorkspacesFace | undefined), 'ypuddin-dsh-tools: archive-delete')
  ctx.effect(() => installPasteToFile(store), 'ypuddin-dsh-tools: paste-file')
  const sessionSource: GitSessionSource & { sidebarRight: () => { isExpanded(): boolean; toggleExpanded(): void; openResource?(address: string): void } | undefined } = {
    get: currentSessionId,
    directory: currentDirectory,
    subscribe: currentSubscribe,
    sidebarRight: () => ctx.get('sidebarRight') as { isExpanded(): boolean; toggleExpanded(): void; openResource?(address: string): void } | undefined,
  }
  ctx.effect(() => installGitUi(store, sessionSource), 'ypuddin-dsh-tools: git-ui')
  // 改动提示牌:与分支条同一个 gitEnabled 闸门和会话句柄。
  ctx.effect(() => installDiffPill(store, sessionSource), 'ypuddin-dsh-tools: diff-pill')
  // DSH 0.3.0+ native Right Sidebar integration: keep native right sidebar (files,
  // previews, terminal, diff review, subagent chat, and header ExpandButton) intact,
  // and mount our unique Browser / Git / Editor tabs directly into `ctx.sidebarRightTabs`.
  ctx.effect(() => installSidebarRightBridge(ctx, store, currentDirectory), 'ypuddin-dsh-tools: sidebar-right-bridge')
  // The agent-browser picture-in-picture watch window: global, pops up on its
  // own when the model drives the browser (no panel needed to see it). It
  // closes fast once the driving turn ends — and any session could be the one
  // driving the browser (a background run, not necessarily the current tab),
  // so its close signal is "is ANY session still running", not just current.
  const anyRunningSource = {
    running: (): boolean => {
      const byId = sessionsOf()?.list?.getSnapshot().byId
      if (byId === undefined) return false
      for (const s of Object.values(byId)) if (s?.running === true) return true
      return false
    },
    subscribe: lazySubscribe,
  }
  ctx.effect(() => installAgentPip(store, anyRunningSource), 'ypuddin-dsh-tools: agent-pip')
  // The pet reads the same sessions service (plus the connection handle) with
  // its own structural face — richer fields, all optional. Getters keep the
  // reads lazy (the pet's own tick loop re-reads them every beat).
  const activitySessions: PetSources['sessions'] = {
    list: {
      getSnapshot: () => ({
        current: currentSessionId(),
        byId: sessionsOf()?.list?.getSnapshot().byId,
      }),
      subscribe: currentSubscribe,
    },
    binding: (id: string) => sessionsOf()?.binding?.(id),
  }
  const petSources: PetSources = {
    sessions: activitySessions,
    get currentBinding() { return currentBinding() },
    get sessionStatus() { return ctx.get('uiSession:sessionStatus') as PetSources['sessionStatus'] },
    get connection() { return ctx.get('connection') as PetSources['connection'] },
    get conversation() { return ctx.get('uiConversation') as PetSources['conversation'] },
    get pendingInteractions() {
      return (ctx.get('uiSession') as { pendingInteractions?: PetSources['pendingInteractions'] } | undefined)?.pendingInteractions
    },
  }
  ctx.effect(() => installPet(store, petSources), 'ypuddin-dsh-tools: pet')
  ctx.effect(() => installTurnStatusSkin(store, petSources), 'ypuddin-dsh-tools: turn-status')
  // The theme manager mounts whichever registered pack themeActive names.
  // The packs' token layers ride DSH's own theme service, read lazily so a
  // composition without it still gets the stylesheet half.
  ctx.effect(() => installThemes(store, () => ctx.get('theme') as StardewThemeService | undefined), 'ypuddin-dsh-tools: themes')
  const props: Props = { store }
  const injectProps = () => props
  // 0.3.0+ replaced settings.plugins.tab with ui-plugin-manager's bundle/row config slots
  // and settings.section. Register FeatureCard in Settings (order 28, right above sub-pages)
  // as well as Plugins → bundle/row detail views so all entry points work seamlessly.
  const PACKAGE_NAME = '@ypuddin-neko/ypuddin-dsh-tools'
  slots.inject('settings.section', () => slots.register({
    name: 'settings.section', id: 'ypuddin-dsh-tools', order: 28, label: 'YPuddin DSH Tools', inject: injectProps,
  }, FeatureCard))
  slots.inject('plugins.bundle.config', () => slots.register({
    name: 'plugins.bundle.config', key: PACKAGE_NAME, inject: injectProps,
  }, FeatureCard))
  slots.inject('plugins.row.config', () => slots.register({
    name: 'plugins.row.config', key: `${PACKAGE_NAME}#ypuddin-dsh-tools`, inject: injectProps,
  }, FeatureCard))

  // 0.3.0+ web-app always registers the `directory.browser.web` Component Factory, while
  // directory-picker-auto's client half occupies the workspace directoryFlow single
  // slots. When uiOptimize pins the Host to directory-picker-browse, shadow those
  // single slots at priority -100 to route straight to `directory.browser.web`.
  const DIRECTORY_FLOW_SLOTS = [
    'conversation.hero.workspace.directoryFlow',
    'sidebar.workspaces.directoryFlow',
    'workspace.picker.directoryFlow',
    'workspace.dialogs.directoryFlow',
  ] as const
  const BrowseDirectoryOutlet = ({
    open, busy, onPicked, onCancel, onError, renderFactorySlot,
  }: {
    open: boolean
    busy: boolean
    onPicked: (path: string) => void
    onCancel: () => void
    onError: (message: string) => void
    renderFactorySlot?: (name: string, ownerProps: object, options?: { fallback?: unknown }) => unknown
  }) => renderFactorySlot?.('directory.browser.web', { open, busy, onPicked, onCancel, onError }, { fallback: null }) ?? null
  for (const hole of DIRECTORY_FLOW_SLOTS) {
    slots.inject(hole, () => {
      let active: (() => void) | undefined
      const sync = (): void => {
        const on = store.getSnapshot().value?.uiOptimize === true
        if (on && active === undefined) {
          active = slots.register({ name: hole, priority: -100 }, BrowseDirectoryOutlet)
        } else if (!on && active !== undefined) {
          const dispose = active
          active = undefined
          dispose()
        }
      }
      const unsubscribe = store.subscribe(sync)
      sync()
      return () => { unsubscribe(); active?.(); active = undefined }
    })
  }
  // DSH 0.3.0+ native SessionPanel integration: register our unique 产物 / 来源
  // sections into `ctx.sessionPanelActivities`, keeping native header corner and
  // native SessionPanel sections (环境 / 子智能体 / 共享任务 / 后台任务 / 电脑操作) untouched.
  const sharedFeed = new ActivityFeed(petSources)
  ctx.effect(() => installSessionPanelBridge(ctx, store, sharedFeed), 'ypuddin-dsh-tools: session-panel-bridge')
  // 0.2.2+ 智能体团队协作开关走独立的 optional inject:老宿主或未启用
  // agent-team 时不影响模型座注册;服务晚注册时通过 store 通知已挂载组件。
  let selectTeamModeImpl: SelectTeamMode | undefined
  const teamModeListeners = new Set<() => void>()
  const notifyTeamMode = (): void => { for (const listener of teamModeListeners) listener() }
  const teamModeStore = {
    getSnapshot: (): SelectTeamMode | undefined => selectTeamModeImpl,
    subscribe: (listener: () => void): (() => void) => {
      teamModeListeners.add(listener)
      return () => { teamModeListeners.delete(listener) }
    },
  }
  ctx.inject(['remote', 'remote:agentTeams'], (scope: Context) => {
    const remote = scope.get('remote') as {
      agentTeams?: {
        setEnabled(sessionId: string, enabled: boolean): Promise<{ ok: true } | { ok: false; error: { message: string } }>
      }
    } | undefined
    const api = remote?.agentTeams
    selectTeamModeImpl = api === undefined
      ? undefined
      : async (sessionId: string, enabled: boolean): Promise<string | null> => {
          const response = await api.setEnabled(sessionId, enabled)
          if (!response.ok) throw new Error(response.error.message)
          const settings = scope.get('configForms')?.get('agent-team')
          const saved = await settings?.set('defaultEnabled', enabled).catch((error: unknown) => {
            scope.logger.warn(error)
            return false
          })
          return saved === false ? '当前会话已切换，但未能确认新会话的默认值已保存。' : null
        }
    notifyTeamMode()
    return () => {
      selectTeamModeImpl = undefined
      notifyTeamMode()
    }
  })
  // 模型+思考强度座:以 priority -100 顶替原生 conversation.input.model 单占位
  // (升序、最低者渲染;原生为 0 被遮蔽但仍在,注销即回来)。
  // 必须在声明了 sessions/remote/remote:session 的 scope 里调 directoryFor:cordis
  // 服务方法跑在调用方 ctx 下,首次为会话建目录要摸 ctx.remote.session,缺注入
  // 即抛 "cannot get property without inject"(原生座在时它先建好、我们命中缓存
  // 才侥幸不炸)。ctx.inject 同时解决 0.1.2 的服务晚注册:依赖齐了才执行。
  ctx.inject(['sessions', 'remote', 'remote:session', 'modelDirectories'], (scope: Context) => {
    const scopedSlots = scope.get('slots') as Slots | undefined
    if (scopedSlots === undefined) return
    scopedSlots.inject('conversation.input.model', () => {
      let seat: (() => void) | undefined
      const sync = (): void => {
        const value = store.getSnapshot().value
        const on = value?.uiOptimize === true && value.optThinkEffort !== false
        if (on && seat === undefined) {
          seat = scopedSlots.register({
            name: 'conversation.input.model',
            priority: -100,
            inject: (sessionId: string): ModelSeatInjected => ({
              store,
              sessionId,
              directories: () => scope.get('modelDirectories') as ModelDirectoriesService | undefined,
              sessions: () => scope.get('sessions') as SessionsForSeat | undefined,
              teamMode: teamModeStore,
            }),
          }, ModelEffortSeat)
        } else if (!on && seat !== undefined) {
          const dispose = seat
          seat = undefined
          dispose()
        }
      }
      const unsubscribe = store.subscribe(sync)
      sync()
      return () => {
        unsubscribe()
        seat?.()
      }
    })
  })
  // Each section exists only while its feature is on: the card toggle is the
  // way in, and turning a feature off removes its nav entry.
  const gatedSection = (
    read: () => boolean,
    options: { id: string; order: number; label: string },
    component: unknown,
  ): void => {
    slots.inject('settings.section', () => {
      let section: (() => void) | undefined
      const sync = (): void => {
        const on = read()
        if (on && section === undefined) {
          section = slots.register({ name: 'settings.section', inject: injectProps, ...options }, component)
        } else if (!on && section !== undefined) {
          const dispose = section
          section = undefined
          dispose()
        }
      }
      const unsubscribe = store.subscribe(sync)
      sync()
      return () => {
        unsubscribe()
        section?.()
        section = undefined
      }
    })
  }
  gatedSection(() => store.getSnapshot().value?.uiOptimize === true, { id: 'ypuddin-uioptimize', order: 29, label: '原生功能优化' }, UiOptimizePage)
  gatedSection(() => store.getSnapshot().value?.enabled === true, { id: 'ypuddin-remote-access', order: 30, label: '远程访问' }, RemoteSettingsPage)
  gatedSection(() => store.getSnapshot().value?.pluginsEnabled === true, { id: 'ypuddin-plugins', order: 32, label: '插件管理' }, PluginsPage)
  gatedSection(() => store.getSnapshot().value?.mcpEnabled === true, { id: 'ypuddin-mcp', order: 33, label: 'MCP 管理' }, McpPage)
  gatedSection(() => store.getSnapshot().value?.skillsEnabled === true, { id: 'ypuddin-skills', order: 34, label: 'Skills 管理' }, SkillsPage)
  gatedSection(() => store.getSnapshot().value?.workbenchEnabled === true, { id: 'ypuddin-workbench', order: 37, label: '工作台设置' }, WorkbenchPage)
  gatedSection(() => store.getSnapshot().value?.memoryEnabled === true, { id: 'ypuddin-memory', order: 38, label: '记忆设置' }, MemoryPage)
  gatedSection(() => store.getSnapshot().value?.themeEnabled === true, { id: 'ypuddin-theme', order: 39, label: '主题设置' }, ThemePage)
  gatedSection(() => store.getSnapshot().value?.petEnabled === true, { id: 'ypuddin-pet', order: 35, label: '宠物设置' }, PetPage)
}
