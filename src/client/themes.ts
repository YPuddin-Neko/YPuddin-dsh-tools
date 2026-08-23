/**
 * 主题注册表与管理器 — the switchboard between the 主题 feature settings and
 * the individual theme packs. A theme pack is one module exporting an
 * `install(store, service)` that fully applies itself and returns a disposer
 * removing every trace; the manager mounts whichever pack `themeActive`
 * names while `themeEnabled` is on, and swaps packs by disposing the old one
 * first. Adding a theme = one definition file + one registry row here (the
 * settings page's picker lists this registry).
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/themes
 */

import type { RemoteAccessStore } from './store.ts'
import { installStardewTheme } from './theme-stardew.ts'
import type { StardewThemeService } from './theme-stardew.ts'

/** One selectable theme pack. */
export interface YpThemeDefinition {
  /** Stable id stored in `themeActive` (also the theme's asset subdirectory). */
  id: string
  /** Picker label. */
  label: string
  /** Apply the whole pack; the disposer must remove every trace. */
  install: (store: RemoteAccessStore, service: () => StardewThemeService | undefined) => () => void
}

/** Registered theme packs, picker order. */
export const YP_THEMES: readonly YpThemeDefinition[] = [
  { id: 'stardew', label: '星露谷物语', install: installStardewTheme },
]

/**
 * Watch the theme settings and keep exactly the selected pack mounted.
 * @param store - settings store carrying themeEnabled/themeActive.
 * @param service - lazy accessor for DSH's `ctx.theme` token service.
 * @returns disposer unmounting whatever is currently applied.
 */
export function installThemes(
  store: RemoteAccessStore,
  service: () => StardewThemeService | undefined,
): () => void {
  let mounted: { id: string; dispose: () => void } | undefined
  const sync = (): void => {
    const value = store.getSnapshot().value
    const id = value?.themeEnabled === true ? value.themeActive : undefined
    const def = id === undefined ? undefined : YP_THEMES.find(theme => theme.id === id)
    if (mounted !== undefined && mounted.id === def?.id) return
    if (mounted !== undefined) {
      const previous = mounted
      mounted = undefined
      previous.dispose()
    }
    if (def !== undefined) mounted = { id: def.id, dispose: def.install(store, service) }
  }
  const unsubscribe = store.subscribe(sync)
  sync()
  return () => {
    unsubscribe()
    mounted?.dispose()
    mounted = undefined
  }
}
