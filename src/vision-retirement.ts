/** Transfer legacy vision declarations to DSH and withdraw synthetic image capabilities. */
import type { Context } from '@deepseek-ai/cordis'
import { parseEffortRoute } from './effort-route.ts'
import { settingsNamespace } from './constants.ts'
import { readSettingsNamespace, settingsRevision, updateSettingsNamespace } from './settings-compat.ts'
import type { SettingsScope } from './settings-compat.ts'

/** Read-only legacy fields retained so upgrading can recover owned model declarations. */
export interface LegacyVisionSettings {
  visionEnabled: boolean
  visionGlobalModel: string
  visionModels: string[]
  visionManaged: Record<string, string[] | null>
}
interface Model { id?: string; input?: string[]; [key: string]: unknown }
interface Provider { defaultInput?: string[]; models?: Model[]; [key: string]: unknown }
export interface VisionMigrationCatalog { providers?: Record<string, Provider> }
const NAMESPACE = settingsNamespace('llm-pi-ai')
const inputOf = (model: Model, provider: Provider): string[] =>
  model.input?.length ? model.input : provider.defaultInput?.length ? provider.defaultInput : ['text']

/** Preserve explicit choices and later manual edits; remove only capabilities added for fallback routing. */
export function retireVisionDeclarations(catalog: VisionMigrationCatalog, legacy: LegacyVisionSettings): Record<string, { models: Model[] }> {
  const genuine = new Set(legacy.visionEnabled ? [...legacy.visionModels, legacy.visionGlobalModel] : [])
  const patches: Record<string, { models: Model[] }> = {}
  for (const [pid, provider] of Object.entries(catalog.providers ?? {})) {
    if (parseEffortRoute(pid) !== undefined) continue
    let changed = false
    const models = (provider.models ?? []).map(model => {
      if (!model.id) return model
      const key = `${pid}/${model.id}`
      if (Object.hasOwn(legacy.visionManaged, key)) {
        const previous = legacy.visionManaged[key]
        const applied = [...new Set([...inputOf({ input: previous ?? undefined }, provider), 'image'])]
        // A changed declaration belongs to the user even if it differs from the old toggle.
        if (JSON.stringify(model.input) !== JSON.stringify(applied)) return model
        if (genuine.has(key)) return model
        changed = true
        if (previous?.length) return { ...model, input: previous }
        const { input: _input, ...rest } = model
        return rest
      }
      // Non-owned declarations already accepting images remain native settings.
      if (!genuine.has(key) || inputOf(model, provider).includes('image')) return model
      changed = true
      return { ...model, input: [...new Set([...inputOf(model, provider), 'image'])] }
    })
    if (changed) patches[pid] = { models }
  }
  return patches
}

const pending = (s: LegacyVisionSettings): boolean =>
  s.visionEnabled || s.visionGlobalModel !== '' || s.visionModels.length > 0 || Object.keys(s.visionManaged).length > 0

/** Retry revision conflicts without discarding recovery records; no image stream interceptor is installed. */
export function installVisionRetirement(ctx: Context, scope: SettingsScope<LegacyVisionSettings>): () => void {
  const fiber = ctx.inject(['llm', 'settings'], migrationCtx => {
    let disposed = false
    let running = false
    let again = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = (delay = 0): void => {
      if (disposed) return
      if (running) { again = true; return }
      if (timer !== undefined) return
      timer = setTimeout(() => { timer = undefined; void migrate() }, delay)
    }
    const migrate = async (): Promise<void> => {
      if (disposed || !pending(scope.get())) return
      running = true
      let retry = false
      try {
        const before = structuredClone(scope.get())
        const revision = settingsRevision(migrationCtx, NAMESPACE)
        const catalog = readSettingsNamespace(migrationCtx, NAMESPACE) as VisionMigrationCatalog | undefined
        // Missing provider services must not consume the only recovery record.
        if (catalog?.providers === undefined) { retry = true; return }
        const providers = retireVisionDeclarations(catalog, before)
        if (Object.keys(providers).length) await updateSettingsNamespace(migrationCtx, NAMESPACE, { providers }, revision)
        if (disposed) return
        const current = scope.get()
        if (['visionEnabled', 'visionGlobalModel', 'visionModels', 'visionManaged'].some(key =>
          JSON.stringify(current[key as keyof LegacyVisionSettings]) !== JSON.stringify(before[key as keyof LegacyVisionSettings]))) {
          again = true
          return
        }
        await scope.update({ visionEnabled: false, visionGlobalModel: '', visionModels: [], visionManaged: {} })
      } catch (error) {
        retry = true
        migrationCtx.logger.warn(`Vision configuration migration failed; recovery records retained: ${String(error)}`)
      } finally {
        running = false
        if (retry || again) { again = false; schedule(retry ? 5000 : 0) }
      }
    }
    const own = scope.watch(() => { schedule() })
    const native = migrationCtx.on('settings/document-updated', ns => { if (ns === NAMESPACE) schedule() })
    schedule()
    return () => { disposed = true; if (timer !== undefined) clearTimeout(timer); own(); native() }
  })
  return () => { void fiber.dispose() }
}
