/** Use the host terminal font in the two native terminal views without writing ui-theme preferences. */
import { createElement as h, useMemo, useSyncExternalStore, type ComponentType } from 'react'
import type { SnapshotSelectorHook, StoredEntry } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { RemoteAccessStore, Slots } from './store.ts'

const SLOT = 'sidebar.right.pane.tab'
const KEY = '@deepseek-ai/dsh-client-ui-sidebar-terminal'
const LOCAL_FONTS = '"MesloLGS NF", "MesloLGS Nerd Font", "JetBrainsMono Nerd Font", "FiraCode Nerd Font", "Hack Nerd Font", "Symbols Nerd Font Mono"'
const MESLO = 'local("MesloLGS NF Regular"), local("MesloLGS-NF-Regular"), url("/ypuddin/terminal?op=font") format("truetype")'

type TerminalProps = { useTheme: SnapshotSelectorHook<ThemeSnapshot> }
type TerminalSlots = Slots & {
  entries(name: string): readonly StoredEntry[]
  subscribe(name: string, listener: () => void): () => void
}

// One lookup per set of open tabs. Closing the last one or disabling the workbench releases the face.
function terminalFonts(store: RemoteAccessStore) {
  const listeners = new Set<() => void>()
  const enabled = () => store.getSnapshot().value?.workbenchEnabled === true
  let unsubscribe: (() => void) | undefined
  let request: AbortController | undefined
  let face: FontFace | undefined
  let fonts = LOCAL_FONTS

  const notify = () => { for (const listener of listeners) listener() }
  const load = async (signal: AbortSignal): Promise<void> => {
    const response = await fetch('/ypuddin/terminal?op=font-info', { signal })
    if (!response.ok) throw new Error(`Terminal font lookup failed (HTTP ${response.status})`)
    const { family, meslo } = await response.json() as { family: string; meslo: boolean }
    if (signal.aborted) return
    const preferred = family && family !== 'MesloLGS NF' && !/["\\<>\p{Cc}]/u.test(family) ? `"${family}", ` : ''
    if (preferred) {
      fonts = preferred + LOCAL_FONTS
      notify()
    }
    if (!meslo) return
    const loaded = await new FontFace('YPTerminalMeslo', MESLO).load()
    if (signal.aborted) return
    face = loaded
    document.fonts.add(loaded)
    fonts = preferred + '"YPTerminalMeslo", ' + LOCAL_FONTS
    notify()
  }

  const sync = (): void => {
    const active = enabled() && listeners.size > 0
    if (active === (request !== undefined)) return
    if (active) {
      request = new AbortController()
      const { signal } = request
      void load(signal).catch(error => {
        if (!signal.aborted) console.warn('[ypuddin-dsh-tools] Using local terminal fonts:', error)
      })
    } else {
      request?.abort()
      request = undefined
      if (face) document.fonts.delete(face)
      face = undefined
      fonts = LOCAL_FONTS
    }
    notify()
  }

  return {
    getSnapshot: () => enabled() ? fonts : '',
    subscribe(listener: () => void) {
      listeners.add(listener)
      unsubscribe ??= store.subscribe(sync)
      sync()
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        unsubscribe?.()
        unsubscribe = undefined
        sync()
      }
    },
  }
}

function registerTerminal(slots: Slots, entry: StoredEntry, store: RemoteAccessStore): () => void {
  const Original = entry.component as ComponentType<TerminalProps>
  const source = terminalFonts(store)
  function Terminal(props: TerminalProps) {
    const theme = props.useTheme(s => s)
    const fonts = useSyncExternalStore(source.subscribe, source.getSnapshot)
    // DSH refits xterm on a family change. Remounting the tab would also reclaim input from other viewers.
    const adjusted = useMemo(() => {
      if (!fonts) return theme
      const { fontFamilies } = theme
      const terminal = fontFamilies.terminal ? `${fontFamilies.terminal}, ${fonts}` : fonts
      return { ...theme, fontFamilies: { ...fontFamilies, terminal } }
    }, [theme, fonts])
    return h('div', { 'data-plugin': entry.module, style: { display: 'contents' } },
      h(Original, { ...props, useTheme: select => select(adjusted) }))
  }

  return slots.register({
    name: SLOT, key: KEY, priority: -1, inject: entry.inject, locale: entry.locale,
  }, Terminal)
}

/** The official terminal can load or unload independently of this plugin. */
export function installTerminalFont(registry: Slots, store: RemoteAccessStore): () => void {
  const slots = registry as TerminalSlots
  return slots.inject(SLOT, () => {
    let original: StoredEntry | undefined
    let remove: (() => void) | undefined
    const sync = (): void => {
      const entries = slots.entries(SLOT).filter(e => e.options.key === KEY)
      const entry = entries.find(e => e.module === KEY && (e.options.priority ?? 0) === 0)
      if (entry === original) return
      remove?.()
      remove = undefined
      original = undefined
      if (!entry || entries.some(e => (e.options.priority ?? 0) < 0)) return
      original = entry
      remove = registerTerminal(slots, entry, store)
    }
    sync()
    const unsubscribe = slots.subscribe(SLOT, sync)
    return () => { unsubscribe(); remove?.() }
  })
}
