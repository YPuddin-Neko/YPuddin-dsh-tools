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

// The bundle is loaded at host startup, before live configuration transactions.
// Follow-up edits must leave the notifying HMR transaction's async context.
const configurationTasks = new AsyncResource('ypuddin-config-followup')
export function afterConfigChange<T>(operation: () => Promise<T>): Promise<T> {
  return configurationTasks.runInAsyncScope(() => new Promise<T>((resolve, reject) => {
    setImmediate(() => { void Promise.resolve().then(operation).then(resolve, reject) })
  }))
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
  describe?: () => readonly { ns: string; value: unknown; revision?: number }[]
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
        await afterConfigChange(() => service.mutate!(namespace, ops))
      } else {
        if (typeof service?.update !== 'function') throw new Error('DSH settings service does not support live updates')
        await afterConfigChange(() => service.update!(namespace, patch))
      }
    },
  }
}

/** Read another plugin's resolved settings section in the 0.1.7 settings service. */
export function readSettingsNamespace(ctx: Context, namespace: string): Record<string, unknown> | undefined {
  const service = settingsOf(ctx)
  const row = service?.describe?.().find(entry => entry.ns === namespace)
  const value = row?.value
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
  await afterConfigChange(() => service.mutate!(namespace, ops, expectedRevision))
}

/** Merge-update another plugin's volatile settings section. */
export async function updateSettingsNamespace(ctx: Context, namespace: string, patch: object, expectedRevision?: number): Promise<void> {
  const service = settingsOf(ctx)
  if (typeof service?.update !== 'function') throw new Error('DSH settings service does not support section updates')
  await afterConfigChange(() => service.update!(namespace, patch, expectedRevision))
}
