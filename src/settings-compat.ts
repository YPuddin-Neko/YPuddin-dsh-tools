/**
 * The small settings seam shared by the toolbox host features.
 *
 * DSH 0.1.7 replaced `ctx.settings.register()` scopes with Config fields whose
 * values are `Volatile<T>` references. Keeping the feature modules on this
 * narrow scope face makes the migration explicit and leaves their live
 * reconciliation logic unchanged.
 */

import { AsyncResource } from 'node:async_hooks'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { SETTINGS_NAMESPACE } from './constants.ts'
import type { ToolsSettings } from './settings.ts'

// A code replacement can import this module inside an HMR transaction.
// Follow-up writes must leave that transaction even after such a replacement.
const configurationTasks = new AsyncResource('ypuddin-config-followup')
export function afterConfigChange<T>(operation: () => Promise<T>, ctx?: Context): Promise<T> {
  const schedule = () => new Promise<T>((resolve, reject) => {
    setImmediate(() => { void Promise.resolve().then(operation).then(resolve, reject) })
  })
  // 0.2.1's HMR uses this same ALS exit for configuration watchers. There is
  // no public transaction-exit method; keep this structural dependency here.
  const hmr = ctx?.get('hmr') as { executing?: { exit<R>(callback: () => R): R } } | undefined
  return typeof hmr?.executing?.exit === 'function'
    ? hmr.executing.exit(schedule)
    : configurationTasks.runInAsyncScope(schedule)
}

export type SettingsPathOp =
  | { op: 'set'; path: readonly string[]; value: unknown }
  | { op: 'unset'; path: readonly string[] }

export interface SettingsScope<T extends object> {
  get(): T
  watch(listener: (next: T) => void): () => void
  update(patch: Partial<T>): Promise<void>
}

type VolatileLike = { get(): unknown }
type SettingsService = {
  update?: (namespace: string, patch: object, expectedRevision?: number) => Promise<void>
  mutate?: (namespace: string, ops: readonly SettingsPathOp[], expectedRevision?: number) => Promise<void>
  describe?: () => readonly { ns: string; value: unknown; base?: unknown; revision?: number }[]
}

function isVolatile(value: unknown): value is VolatileLike {
  return typeof value === 'object' && value !== null && typeof (value as { get?: unknown }).get === 'function'
}

/** Unwrap a resolved Config object without depending on Cordis's Volatile type at runtime. */
export function plainConfig(value: unknown): unknown {
  if (isVolatile(value)) return plainConfig(value.get())
  if (Array.isArray(value)) return value.map(plainConfig)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, plainConfig(child)]))
  }
  return value
}

function settingsOf(ctx: Context): SettingsService | undefined {
  if (typeof (ctx as { get?: unknown } | undefined)?.get !== 'function') return undefined
  return ctx.get('settings') as SettingsService | undefined
}

/** Adapt a 0.1.7 Config object to the scope face used by toolbox features. */
export function createSettingsScope(ctx: Context, config: unknown): SettingsScope<ToolsSettings> {
  const read = (): ToolsSettings => plainConfig(config) as ToolsSettings
  const service = settingsOf(ctx)
  return {
    get: read,
    watch: (listener) => {
      const onUpdate = ctx.on('loader/volatile-update', () => { listener(read()) })
      return onUpdate
    },
    update: async (patch) => {
      const namespace = ctx.fiber.entry?.options.id ?? SETTINGS_NAMESPACE
      // Toolbox fields are complete values. Native update() recursively merges
      // objects, so {} would leave stale recovery-ledger entries forever.
      if (typeof service?.mutate === 'function') {
        const ops = Object.entries(patch).map(([key, value]): SettingsPathOp => ({ op: 'set', path: [key], value }))
        await afterConfigChange(() => service.mutate!(namespace, ops), ctx)
      } else {
        if (typeof service?.update !== 'function') throw new Error('DSH settings service does not support live updates')
        await afterConfigChange(() => service.update!(namespace, patch), ctx)
      }
    },
  }
}

/** Read another plugin's resolved settings section in the 0.1.7 settings service. */
export function readSettingsNamespace(ctx: Context, namespace: string, view: 'value' | 'base' = 'value'): Record<string, unknown> | undefined {
  const service = settingsOf(ctx)
  const row = service?.describe?.().find(entry => entry.ns === namespace)
  const value = row?.[view]
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** Capture the native optimistic-write revision along with a synchronous read. */
export function settingsRevision(ctx: Context, namespace: string): number | undefined {
  return settingsOf(ctx)?.describe?.().find(entry => entry.ns === namespace)?.revision
}

/** Apply path-addressed updates to another plugin's volatile settings. */
export async function mutateSettingsNamespace(ctx: Context, namespace: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void> {
  const service = settingsOf(ctx)
  if (typeof service?.mutate !== 'function') throw new Error('DSH settings service does not support path mutations')
  await afterConfigChange(() => service.mutate!(namespace, ops, expectedRevision), ctx)
}

/** Merge-update another plugin's volatile settings section. */
export async function updateSettingsNamespace(ctx: Context, namespace: string, patch: object, expectedRevision?: number): Promise<void> {
  const service = settingsOf(ctx)
  if (typeof service?.update !== 'function') throw new Error('DSH settings service does not support section updates')
  await afterConfigChange(() => service.update!(namespace, patch, expectedRevision), ctx)
}
