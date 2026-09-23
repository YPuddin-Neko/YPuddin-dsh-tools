/**
 * 「视觉功能」— per-model vision toggles plus a global vision-model fallback.
 *
 * DSH decides whether a model accepts images from the pi-ai provider config
 * (`llm-pi-ai` settings, `providers.<id>.models[].input`), and enforces it at
 * three gates: prompt admission and model switching in the API gateway, and
 * the pi-ai adapter itself. Stock DSH ships no UI for that field, so every
 * user-added model defaults to text-only and image prompts are refused.
 *
 * This feature drives that official field and adds a fallback:
 *
 *  - A model the user marks as vision-capable gets `image` written into its
 *    `input` declaration — all three gates open, images go to it directly.
 *  - While the feature is enabled AND a global vision model is chosen, every
 *    other pi-ai model also gets `image` written (so the gateway admits image
 *    prompts), and an `llm/stream` waterfall listener reroutes any
 *    image-carrying request whose target is not vision-marked to the global
 *    vision model instead. The unsupporting model never actually receives an
 *    image; the vision model answers that turn.
 *  - Turning the feature off restores every `input` this module wrote
 *    (tracked in `visionManaged`, with the pre-write value), so user-authored
 *    declarations are never clobbered.
 *
 * The built-in `deepseek-official` provider is deliberately not listed or
 * managed — since DSH rc.8 it is natively multimodal and the reroute skips
 * every non-pi-ai provider entirely.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/vision
 */

import type { Context } from '@deepseek-ai/cordis'
import { parseEffortRoute } from './effort-route.ts'
import type {} from '@deepseek-ai/dsh-settings'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { settingsNamespace } from './constants.ts'
import { readSettingsNamespace, updateSettingsNamespace, settingsRevision } from './settings-compat.ts'
import type { SettingsScope } from './settings-compat.ts'

const PI_AI_NAMESPACE = settingsNamespace('llm-pi-ai')

/** The vision slice of the toolbox settings this module reads and maintains. */
export interface VisionSettingsSlice {
  visionEnabled: boolean
  /** `provider/model` key of the fallback vision model; empty = unset. */
  visionGlobalModel: string
  /** `provider/model` keys the user marked as genuinely vision-capable. */
  visionModels: string[]
  /** Recovery ledger: keys whose `input` this module wrote, with the pre-write value (null = the field was absent). */
  visionManaged: Record<string, string[] | null>
}

/** One user-configured pi-ai model as the vision page lists it. */
export interface VisionCatalogEntry {
  /** `provider/model` (the toggle/list key). */
  key: string
  provider: string
  model: string
  /** Provider display name + model id, for the row label. */
  label: string
  /** Whether the model's resolved `input` currently includes `image`. */
  vision: boolean
}

/** The minimal `llm-pi-ai` settings surface this module reads and patches. */
interface PiAiSettingsLike {
  providers?: Record<string, {
    displayName?: string
    defaultInput?: string[]
    models?: { id?: string; input?: string[]; [key: string]: unknown }[]
    [key: string]: unknown
  }>
}

function piAiSettings(ctx: Context): PiAiSettingsLike | undefined {
  return readSettingsNamespace(ctx, PI_AI_NAMESPACE) as PiAiSettingsLike | undefined
}

/**
 * The resolved input modalities of one configured model, matching pi-ai's own
 * `declaredInput` fallback: an ABSENT or EMPTY per-model `input` yields to the
 * provider default, which yields to text. (DSH materializes an absent `input`
 * as `[]` in the resolved settings, so treating `[]` as "declared" would drop
 * text when this feature adds `image`.)
 * @param entry - the model config entry.
 * @param provider - the owning provider config.
 * @returns the effective input modalities (never empty).
 */
function effectiveInput(entry: { input?: string[] }, provider: { defaultInput?: string[] }): string[] {
  if (entry.input !== undefined && entry.input.length > 0) return entry.input
  if (provider.defaultInput !== undefined && provider.defaultInput.length > 0) return provider.defaultInput
  return ['text']
}

/**
 * List the user-configured pi-ai models with their current vision capability.
 * @param ctx - plugin context (reads the live `llm-pi-ai` settings).
 * @returns one entry per configured model, providers in declaration order.
 */
export function listVisionCatalog(ctx: Context): VisionCatalogEntry[] {
  const settings = piAiSettings(ctx)
  const out: VisionCatalogEntry[] = []
  for (const [pid, provider] of Object.entries(settings?.providers ?? {})) {
    if (parseEffortRoute(pid) !== undefined) continue
    for (const entry of provider.models ?? []) {
      if (typeof entry.id !== 'string' || entry.id.length === 0) continue
      out.push({
        key: `${pid}/${entry.id}`,
        provider: pid,
        model: entry.id,
        label: `${provider.displayName ?? pid} · ${entry.id}`,
        vision: effectiveInput(entry, provider).includes('image'),
      })
    }
  }
  return out
}

/** Whether any message content block carries an image (including nested tool results). */
export function messagesHaveImage(messages: readonly { content: unknown }[]): boolean {
  const blockHasImage = (value: unknown): boolean => {
    if (!Array.isArray(value)) return false
    return value.some((block: unknown) => {
      if (typeof block !== 'object' || block === null) return false
      const candidate = block as { type?: unknown; content?: unknown }
      return candidate.type === 'image'
        || (candidate.type === 'tool-result' && blockHasImage(candidate.content))
    })
  }
  return messages.some(message => blockHasImage(message.content))
}

/**
 * Validate the vision fields of a settings write; a malformed model key is
 * refused at the write instead of silently breaking routing.
 * @param value - the vision slice of the section being stored.
 */
export function validateVisionSettings(value: VisionSettingsSlice): void {
  // Provider ids are slugs, but MODEL ids come from the user's llm-pi-ai
  // config verbatim and may contain spaces/dots ("Qwen3.8 27B") — accept any
  // non-empty model part without line breaks; the catalog is the authority.
  const keyLike = /^[^/\s]+\/(?=\S)[^\n\r]{1,200}$/
  if (value.visionGlobalModel !== '' && !keyLike.test(value.visionGlobalModel)) {
    throw new Error(`visionGlobalModel ${JSON.stringify(value.visionGlobalModel)} is not a "provider/model" key`)
  }
  for (const key of value.visionModels) {
    if (!keyLike.test(key)) throw new Error(`visionModels entry ${JSON.stringify(key)} is not a "provider/model" key`)
  }
}

/** Split a `provider/model` key at the FIRST slash (model ids may contain slashes). */
function splitKey(key: string): [string, string] {
  const at = key.indexOf('/')
  return [key.slice(0, at), key.slice(at + 1)]
}

/**
 * Install the vision feature: reconcile the pi-ai `input` declarations with
 * the vision settings (live, both directions), and reroute image-carrying
 * requests aimed at non-vision models to the global vision model. Mounted via
 * `ctx.inject`, so a composition without the llm stack simply never runs it.
 * @param ctx - the plugin context.
 * @param scope - the toolbox settings scope (vision fields included).
 * @returns the disposer tearing the feature down.
 */
export function installVisionFeature(ctx: Context, scope: SettingsScope<VisionSettingsSlice>): () => void {
  const fiber = ctx.inject(['llm', 'settings'], (visionCtx) => {
    let disposed = false
    let tail: Promise<void> = Promise.resolve()
    const enqueue = (op: () => Promise<void>): void => {
      tail = tail.then(op).catch((err: unknown) => {
        visionCtx.logger.warn(`ypuddin-dsh-tools vision sync failed: ${String(err)}`)
      })
    }

    /**
     * Reconcile every configured pi-ai model's `input` with the vision state,
     * then restore what we wrote when it no longer applies.
     *
     * A MARKED model (in `visionModels`) genuinely accepts images, so it gets
     * `image` whenever the feature is on — this is exactly DSH's own
     * `input: [text, image]` declaration, done from a UI DSH lacks, and images
     * go straight to it. An UNMARKED model only gets `image` when a global
     * vision model is set: that opens DSH's admission gate so the `llm/stream`
     * reroute can answer the turn from the global model instead — without a
     * global fallback there is nowhere to route, so it stays text-only.
     */
    const sync = (): void => enqueue(async () => {
      if (disposed) return
      const vision = scope.get()
      const revision = settingsRevision(visionCtx, PI_AI_NAMESPACE)
      const settings = piAiSettings(visionCtx)
      if (settings?.providers === undefined) return
      const managed: Record<string, string[] | null> = { ...vision.visionManaged }
      let managedDirty = false
      const [fallbackProvider, fallbackModel] = splitKey(vision.visionGlobalModel)
      const hasFallback = settings.providers[fallbackProvider]?.models?.some(entry => entry.id === fallbackModel) === true
      const wantImage = (key: string): boolean =>
        vision.visionEnabled && (vision.visionModels.includes(key) || hasFallback)
      const providerPatches: Record<string, { models: unknown[] }> = {}
      for (const [pid, provider] of Object.entries(settings.providers)) {
        // Extra-effort routes mirror the base model; only one reconciler owns
        // their copied config, otherwise vision and route sync can fight.
        if (parseEffortRoute(pid) !== undefined) continue
        const models = provider.models ?? []
        let changed = false
        const nextModels = models.map((entry) => {
          if (typeof entry.id !== 'string' || entry.id.length === 0) return entry
          const key = `${pid}/${entry.id}`
          const current = effectiveInput(entry, provider)
          const hasImage = current.includes('image')
          if (wantImage(key) && !hasImage) {
            if (!(key in managed)) {
              managed[key] = entry.input === undefined ? null : [...entry.input]
              managedDirty = true
            }
            changed = true
            return { ...entry, input: [...new Set([...current, 'image'])] }
          }
          if (!wantImage(key) && key in managed) {
            const previous = managed[key]
            delete managed[key]
            managedDirty = true
            // Restore only our own declaration. A later manual change belongs
            // to the user, even when this feature is being disabled.
            const applied = [...new Set([...effectiveInput({ input: previous ?? undefined }, provider), 'image'])]
            if (JSON.stringify(entry.input) !== JSON.stringify(applied)) return entry
            changed = true
            // Restore the pre-write declaration. A null or empty record means
            // the model had no meaningful `input` of its own, so drop the
            // field entirely and let it fall back to the provider default,
            // rather than leaving a meaningless `input: []`.
            if (previous === null || previous.length === 0) {
              const { input: _dropped, ...rest } = entry
              return rest
            }
            return { ...entry, input: previous }
          }
          return entry
        })
        if (changed) providerPatches[pid] = { models: nextModels }
      }
      if (Object.keys(providerPatches).length > 0) {
        await updateSettingsNamespace(visionCtx, PI_AI_NAMESPACE, { providers: providerPatches }, revision)
      }
      if (managedDirty && !disposed) await scope.update({ visionManaged: managed })
    })

    visionCtx.effect(() => {
      const unwatchOwn = scope.watch(() => { sync() })
      const unwatchPi = visionCtx.on('settings/document-updated', (ns) => {
        if (ns === PI_AI_NAMESPACE) sync()
      })
      sync()
      return () => {
        disposed = true
        unwatchOwn()
        unwatchPi()
      }
    }, 'ypuddin-vision: input reconciliation')

    // Reroute: an image-carrying request aimed at a model the user did NOT
    // mark vision-capable is answered by the global vision model instead. The
    // rerouted call re-enters this listener and passes the marked/global test,
    // so it cannot recurse.
    visionCtx.effect(() => visionCtx.on('llm/stream', (options: GenerateOptions, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> => {
      const vision = scope.get()
      if (!vision.visionEnabled || vision.visionGlobalModel === '') return next()
      if (!messagesHaveImage(options.messages)) return next()
      // Only reroute models THIS feature manages (pi-ai providers). Anything
      // else — notably deepseek-official, natively multimodal since rc.8 —
      // handles its own images and must never be hijacked.
      const piai = piAiSettings(visionCtx)
      if (piai?.providers === undefined || !(options.provider in piai.providers)) return next()
      const alias = parseEffortRoute(options.provider)
      const key = `${alias?.provider ?? options.provider}/${options.model}`
      if (key === vision.visionGlobalModel || vision.visionModels.includes(key)) return next()
      const [provider, model] = splitKey(vision.visionGlobalModel)
      if (!piai.providers[provider]?.models?.some(entry => entry.id === model)) return next()
      const { reasoningEffort: _dropped, ...rest } = options
      visionCtx.logger.info(`ypuddin-dsh-tools vision: rerouting image request ${key} -> ${vision.visionGlobalModel}`)
      return visionCtx.llm.stream({ ...rest, provider, model })
    }), 'ypuddin-vision: image reroute')
  })
  return () => { void (fiber as { dispose?: () => unknown }).dispose?.() }
}
