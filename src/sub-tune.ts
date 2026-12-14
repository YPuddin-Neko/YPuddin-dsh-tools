/**
 * Child-model defaults for Agent presets + seamless two-way sync with DSH 0.3.0's
 * native `subagent-model-selection-settings` (`defaultModel`).
 *
 * In DSH 0.3.0+, `subagent-model-selection-settings.defaultModel` natively owns
 * the default child `{ provider, model }` route without rewriting preset YAML.
 * Writing `provider`/`model` into `tool-subagent.agentOptions` would shadow that
 * native setting, so when the native namespace is served we:
 *  1. sync `subProvider`/`subModel` directly to/from `subagent-model-selection-settings.defaultModel`;
 *  2. strip any legacy `provider`/`model` previously written to presets by this plugin;
 *  3. only write `reasoningEffort` into `tool-subagent.agentOptions` (the effort
 *     default DSH 0.3.0 native settings does not yet expose, which coexists cleanly
 *     with `defaultModel`).
 */
import { readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-config-editor'
import { afterConfigChange, mutateSettingsNamespace, readSettingsNamespace, settingsRevision } from './settings-compat.ts'
import type { SettingsScope } from './settings-compat.ts'
import type { ToolsSettings } from './settings.ts'
import { profileDir } from './manage-shared.ts'

export const SUBAGENT_MODEL_SELECTION_NS = 'subagent-model-selection-settings'

export interface SubTune { provider: string; model: string; effort: string }
type Options = Record<string, unknown>
type SavedOptions = { before: Options; applied: Options }
type Ledger = Record<string, SavedOptions>

/** Whether the running DSH host exposes native subagent default-model settings (0.3.0+). */
export function hasNativeSubagentModelSelection(ctx: Context): boolean {
  return readSettingsNamespace(ctx, SUBAGENT_MODEL_SELECTION_NS) !== undefined
}

/** Read the native `subagent-model-selection-settings.defaultModel`, or undefined if absent/inherit. */
export function readNativeSubagentDefaultModel(ctx: Context): { provider: string; model: string } | undefined {
  const section = readSettingsNamespace(ctx, SUBAGENT_MODEL_SELECTION_NS)
  const route = section?.defaultModel
  if (typeof route !== 'object' || route === null || Array.isArray(route)) return undefined
  const provider = (route as { provider?: unknown }).provider
  const model = (route as { model?: unknown }).model
  if (typeof provider !== 'string' || typeof model !== 'string' || provider.trim() === '' || model.trim() === '') return undefined
  return { provider: provider.trim(), model: model.trim() }
}

/** Write (or unset) DSH 0.3.0's native `subagent-model-selection-settings.defaultModel`. */
export async function syncNativeSubagentDefaultModel(
  ctx: Context,
  route: { provider: string; model: string } | undefined,
): Promise<boolean> {
  if (!hasNativeSubagentModelSelection(ctx)) return false
  const current = readNativeSubagentDefaultModel(ctx)
  if (current?.provider === route?.provider && current?.model === route?.model) return false
  const rev = settingsRevision(ctx, SUBAGENT_MODEL_SELECTION_NS)
  if (route === undefined) {
    await mutateSettingsNamespace(ctx, SUBAGENT_MODEL_SELECTION_NS, [{ op: 'unset', path: ['defaultModel'] }], rev)
  } else {
    await mutateSettingsNamespace(ctx, SUBAGENT_MODEL_SELECTION_NS, [{ op: 'set', path: ['defaultModel'], value: route }], rev)
  }
  return true
}

export function childModelDefaults(
  value: Pick<ToolsSettings, 'uiOptimize' | 'subProvider' | 'subModel' | 'subEffort'>,
  nativeModelSelection = false,
): Options {
  if (!value.uiOptimize) return {}
  const provider = value.subProvider.trim(), model = value.subModel.trim(), effort = value.subEffort.trim()
  return {
    ...(!nativeModelSelection && provider && model ? { provider, model } : {}),
    ...(effort ? { reasoningEffort: effort } : {}),
  }
}

/** Restore only fields still owned by our last write; retain unrelated and user-edited options. */
export function tunePresetPlugins(plugins: unknown[], defaults: Options, ledger: Ledger, prefix: string): unknown[] {
  return plugins.map((input, index) => {
    if (typeof input !== 'object' || input === null) return input
    const row = input as Record<string, unknown>
    const key = `${prefix}/${String(row.id ?? index)}`
    if (row.group === true && Array.isArray(row.config)) {
      return { ...row, config: tunePresetPlugins(row.config, defaults, ledger, key) }
    }
    if (row.name !== '@deepseek-ai/dsh-tool-subagent' || typeof row.config !== 'object' || row.config === null) return row
    const config = row.config as Options
    if (config.provider !== 'spawn') return row
    const options = { ...config.agentOptions as Options | undefined }
    const previous = ledger[key]
    if (previous) {
      for (const [field, value] of Object.entries(previous.applied)) {
        if (!isDeepStrictEqual(options[field], value)) continue
        if (Object.hasOwn(previous.before, field)) options[field] = previous.before[field]
        else delete options[field]
      }
    }
    const before = { ...options }
    Object.assign(options, defaults)
    if (Object.keys(defaults).length) ledger[key] = { before, applied: { ...defaults } }
    else delete ledger[key]
    const next = { ...config }
    if (Object.keys(options).length) next.agentOptions = options
    else delete next.agentOptions
    return { ...row, config: next }
  })
}

export function installSubTune(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  const fiber = ctx.inject(['configEditor'], child => {
    let stopped = false
    let last = ''
    let chain = Promise.resolve()
    const path = join(profileDir(), 'ypuddin-sub-tune.json')
    const apply = async (defaults: Options): Promise<void> => {
      await ctx[Context.root].loader.await()
      if (stopped) return
      let ledger: Ledger = {}
      try { ledger = JSON.parse(await readFile(path, 'utf8')) as Ledger }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      for (const entry of child.configEditor.entries()) {
        if (stopped) break
        if (entry.options.name !== '@deepseek-ai/dsh-agent-preset') continue
        const config = entry.options.config as Options | undefined
        if (!Array.isArray(config?.plugins)) continue
        const nextLedger = structuredClone(ledger)
        const plugins = tunePresetPlugins(config.plugins, defaults, nextLedger, entry.options.id)
        if (isDeepStrictEqual(config.plugins, plugins)) continue
        const persist = async (value: Ledger): Promise<void> => {
          await writeFile(`${path}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 })
          await rename(`${path}.tmp`, path)
        }
        // Keep restoration records until the profile edit has actually succeeded.
        await persist({ ...ledger, ...nextLedger })
        try {
          await child.configEditor.edit(entry, current => ({
            ...current,
            plugins: tunePresetPlugins(current.plugins as unknown[], defaults, structuredClone(ledger), entry.options.id),
          }))
        } catch (error) { await persist(ledger); throw error }
        await persist(nextLedger)
        ledger = nextLedger
      }
    }
    child.effect(() => {
      let migratedLegacyRoute = false
      const sync = (): void => {
        const current = scope.get()
        const nativeSelection = hasNativeSubagentModelSelection(ctx)
        // One-time seamless transfer from legacy 0.2.x plugin settings into DSH 0.3.0 native
        // subagent defaultModel when the native setting is still unset, then clear legacy fields.
        if (nativeSelection && !migratedLegacyRoute) {
          migratedLegacyRoute = true
          const legacyProvider = current.subProvider.trim()
          const legacyModel = current.subModel.trim()
          if (current.uiOptimize && legacyProvider && legacyModel && readNativeSubagentDefaultModel(ctx) === undefined) {
            chain = chain.then(async () => {
              if (stopped) return
              await syncNativeSubagentDefaultModel(ctx, { provider: legacyProvider, model: legacyModel })
              await scope.update({ subProvider: '', subModel: '' })
            }).catch((error: unknown) => {
              console.warn('[ypuddin-dsh-tools] 迁移子代理默认模型到原生设置失败:', error)
            })
          }
        }
        const defaults = childModelDefaults(current, nativeSelection)
        const signature = JSON.stringify(defaults)
        if (signature === last) return
        last = signature
        chain = chain.then(() => afterConfigChange(() => apply(defaults), ctx)).catch((error: unknown) => {
          last = ''; console.warn('[ypuddin-dsh-tools] 子代理调优失败:', error)
        })
      }
      const off = scope.watch(sync)
      sync()
      return async () => { stopped = true; off(); await chain }
    })
  })
  return () => { void fiber.dispose() }
}
