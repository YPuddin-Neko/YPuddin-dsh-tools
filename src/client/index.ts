/**
 * Browser half assembly: inject the plugin stylesheet, register the toolbox
 * card into the plugin list, and register each feature's settings section —
 * gated so a section exists only while its feature is on (the card toggle is
 * the way in, and turning a feature off removes its nav entry).
 *
 * The card and pages live in their own modules (`./card.ts`, `./remote-access.ts`,
 * `./vision.ts`); the shared data layer and UI primitives in `./store.ts` and
 * `./ui.ts`.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-plugins/client'
import { RemoteAccessStore } from './store.ts'
import type { Props, Slots } from './store.ts'
import { injectStyles } from './ui.ts'
import { FeatureCard } from './card.ts'
import { RemoteSettingsPage } from './remote-access.ts'
import { VisionPage } from './vision.ts'
import { PluginsPage } from './plugins-page.ts'
import { McpPage } from './mcp-page.ts'
import { SkillsPage } from './skills-page.ts'
import { installUiOptimize } from './ui-optimize.ts'
import { UiOptimizePage } from './ui-optimize-page.ts'
import { installGitUi } from './git-ui.ts'
import type { GitSessionSource } from './git-ui.ts'
import { ArchivedPage, setArchivedSessionsRefresh } from './archived-page.ts'
import { installWorkbench } from './workbench.ts'
import { WorkbenchPage } from './workbench-page.ts'
import type { TasksSource, SessionLite as TaskSessionLite, JobLite as TaskJobLite } from './workbench-tasks.ts'
import { installPet } from './pet.ts'
import type { PetSources } from './pet.ts'
import { PetPage } from './pet-page.ts'

export const name = 'ypuddin-dsh-tools-client'
export const inject = ['slots']

export function apply(ctx: Context): void {
  const slots = ctx.get('slots') as Slots | undefined
  if (slots === undefined) return
  ctx.effect(() => injectStyles(), 'ypuddin-dsh-tools: stylesheet')
  const store = new RemoteAccessStore()
  void store.load()
  ctx.effect(() => installUiOptimize(store), 'ypuddin-dsh-tools: ui-optimize')
  // The `sessions` client service carries the current conversation id; its
  // list store fires on session switches, so the git bar follows the user.
  // Read via ctx.get (optional service — absent on builds without it).
  // The `sessions` client service's list snapshot carries `current`, plus the
  // full `byId` and `jobsBySession` the 任务 panel reads; its manager selects.
  const sessions = ctx.get('sessions') as {
    list?: {
      getSnapshot(): { current?: string; byId?: Record<string, TaskSessionLite>; jobsBySession?: Record<string, readonly TaskJobLite[]> }
      subscribe(cb: () => void): () => void
    }
    manager?: { select?(id: string): void }
    /** Full list re-pull from the host (DSH `sessions.refresh()`). */
    refresh?: () => void | Promise<void>
  } | undefined
  // After the archived page releases/deletes a session on the host out-of-band,
  // re-pull DSH's session list so its pull-only summary store converges without
  // a manual page refresh (stale summaries were surfacing deleted sessions as
  // dead 「session-not-found」rows).
  if (typeof sessions?.refresh === 'function') {
    setArchivedSessionsRefresh(() => { void sessions.refresh?.() })
  }
  const sessionSource: GitSessionSource = {
    get: () => sessions?.list?.getSnapshot().current,
    subscribe: (callback) => sessions?.list?.subscribe(callback) ?? (() => undefined),
  }
  ctx.effect(() => installGitUi(store, sessionSource), 'ypuddin-dsh-tools: git-ui')
  // The 任务 panel is offered only when the sessions list store is present.
  const tasksSource: TasksSource | undefined = sessions?.list === undefined ? undefined : {
    snapshot: () => {
      const snap = sessions.list?.getSnapshot()
      return { current: snap?.current, byId: snap?.byId ?? {}, jobsBySession: snap?.jobsBySession ?? {} }
    },
    subscribe: (callback) => sessions.list?.subscribe(callback) ?? (() => undefined),
    select: (id) => { sessions.manager?.select?.(id) },
  }
  // The workbench follows the same current-session handle as the git bar.
  ctx.effect(() => installWorkbench(store, sessionSource, tasksSource), 'ypuddin-dsh-tools: workbench')
  // The pet reads the same sessions service (plus the connection handle) with
  // its own structural face — richer fields, all optional.
  const petSources: PetSources = {
    sessions: ctx.get('sessions') as PetSources['sessions'],
    connection: ctx.get('connection') as PetSources['connection'],
  }
  ctx.effect(() => installPet(store, petSources), 'ypuddin-dsh-tools: pet')
  const props: Props = { store }
  const injectProps = () => props
  // rc.7 made `settings.plugin.item` a KEYED slot: the tab pairs each settings
  // namespace the Host serves with the card registered under that key. (rc.5
  // was a `list` slot keyed by id/order — incompatible; do not carry both.)
  slots.inject('settings.plugin.item', () => slots.register({ name: 'settings.plugin.item', key: 'ypuddin-dsh-tools', inject: injectProps }, FeatureCard))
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
  gatedSection(() => store.getSnapshot().value?.visionEnabled === true, { id: 'ypuddin-vision', order: 31, label: '视觉功能' }, VisionPage)
  gatedSection(() => store.getSnapshot().value?.pluginsEnabled === true, { id: 'ypuddin-plugins', order: 32, label: '插件管理' }, PluginsPage)
  gatedSection(() => store.getSnapshot().value?.mcpEnabled === true, { id: 'ypuddin-mcp', order: 33, label: 'MCP 管理' }, McpPage)
  gatedSection(() => store.getSnapshot().value?.skillsEnabled === true, { id: 'ypuddin-skills', order: 34, label: 'Skills 管理' }, SkillsPage)
  gatedSection(() => store.getSnapshot().value?.archivedEnabled === true, { id: 'ypuddin-archived', order: 36, label: '会话归档' }, ArchivedPage)
  gatedSection(() => store.getSnapshot().value?.workbenchEnabled === true, { id: 'ypuddin-workbench', order: 37, label: '工作台设置' }, WorkbenchPage)
  gatedSection(() => store.getSnapshot().value?.petEnabled === true, { id: 'ypuddin-pet', order: 35, label: '宠物设置' }, PetPage)
}
