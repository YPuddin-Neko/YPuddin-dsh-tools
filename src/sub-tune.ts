/** Child-model defaults applied to 0.1.7's declarative Agent presets. */
import { readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-config-editor'
import { afterConfigChange } from './settings-compat.ts'
import type { SettingsScope } from './settings-compat.ts'
import type { ToolsSettings } from './settings.ts'
import { profileDir } from './manage-shared.ts'

export interface SubTune { provider: string; model: string; effort: string }
type Options = Record<string, unknown>
type SavedOptions = { before: Options; applied: Options }
type Ledger = Record<string, SavedOptions>

export function childModelDefaults(value: Pick<ToolsSettings, 'uiOptimize' | 'subProvider' | 'subModel' | 'subEffort'>): Options {
  if (!value.uiOptimize) return {}
  const provider = value.subProvider.trim(), model = value.subModel.trim(), effort = value.subEffort.trim()
  return {
    ...(provider && model ? { provider, model } : {}),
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
      await ctx.root.loader.await()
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
      const sync = (): void => {
        const defaults = childModelDefaults(scope.get())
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
