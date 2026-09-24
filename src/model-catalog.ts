/** Configured base models offered by the toolbox's child-model selector. */
import type { Context } from '@deepseek-ai/cordis'
import { settingsNamespace } from './constants.ts'
import { readSettingsNamespace } from './settings-compat.ts'
import { parseEffortRoute } from './effort-route.ts'

export interface ConfiguredModel { key: string; provider: string; model: string; label: string }
export function listConfiguredModels(ctx: Context): ConfiguredModel[] {
  const settings = readSettingsNamespace(ctx, settingsNamespace('llm-pi-ai')) as {
    providers?: Record<string, { displayName?: string; models?: { id?: string }[] }>
  } | undefined
  return Object.entries(settings?.providers ?? {}).flatMap(([provider, config]) =>
    parseEffortRoute(provider) !== undefined ? [] : (config.models ?? []).flatMap(entry =>
      !entry.id ? [] : [{ key: `${provider}/${entry.id}`, provider, model: entry.id, label: `${config.displayName ?? provider} · ${entry.id}` }]))
}
