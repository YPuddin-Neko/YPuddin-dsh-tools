/**
 * Browser data layer: the config-route client and the React binding every
 * settings surface (card + pages) subscribes to.
 *
 * Data rides the plugin's own loopback-pinned web route (`/ypuddin/settings`,
 * GET/PUT) instead of `settingsScope`: the DSH API gateway serves only a
 * hardcoded namespace allowlist to the browser, so a plugin-registered
 * namespace never reaches the settings RPC. On a remote (relay) connection the
 * route answers 403 and this UI degrades to read-only messaging, matching DSH's
 * own remote-settings behavior.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/store
 */

import { useEffect, useState } from 'react'
import pkg from '../../package.json' with { type: 'json' }

const CONFIG_ROUTE_PATH = '/ypuddin/settings'

/** Build-stamped version; the host half of the same build echoes the same value on the config route. */
const CLIENT_VERSION: string = pkg.version

/** The toolbox settings section as the browser reads and patches it. */
export type ToolsSettings = {
  enabled: boolean; port: number; allowedClientIps: string[]; sandboxEscalationFix: boolean
  uiOptimize: boolean; imageMaxMb: number; optRenderCompare: boolean; optWorkspaceGuidance: boolean
  optRailAnim: boolean; optStickBottom: boolean; optPasteFile: boolean; optArchiveDelete: boolean; pasteFileChars: number; litePresetEnabled: boolean; optNoAutoOpen: boolean; optThinkEffort: boolean
  llmIdleTimeoutSec: number; themeEnabled: boolean; themeActive: string; themePixelFont: boolean; themeCursor: boolean
  modelProbe: boolean; subProvider: string; subModel: string; subEffort: string
  pluginsEnabled: boolean; mcpEnabled: boolean; skillsEnabled: boolean; gitEnabled: boolean
  workbenchEnabled: boolean; activityEnabled: boolean; petEnabled: boolean
  workbenchWebMode: 'proxy' | 'direct' | 'unlock'; workbenchTermFontSize: number; browserExecutable: string; agentBrowserEnabled: boolean; agentBrowserPip: boolean; bingSearchEnabled: boolean
  petSize: number; petOpacity: number; petShowBadge: boolean; petGaze: boolean; petBlink: boolean; petWag: boolean
  memoryEnabled: boolean; mem0Url: string; mem0ApiKey: string; memoryUserId: string; memoryAgentId: string; memoryToolEnabled: boolean
  memoryAutoRecall: boolean; memoryAutoCapture: boolean; memoryRecallLimit: number
}
type ConfigStatus = 'loading' | 'ready' | 'unavailable'
/**
 * `restart` — the running DSH process predates the installed plugin build
 * (route missing or version mismatch), shown as a one-line notice.
 */
type ConfigHint = 'restart'
/**
 * Which machine this browser reached the config route from: `local` (the
 * physical machine) may edit every feature; `remote` (an allowlisted remote
 * client) may edit everything except the remote-access controls.
 */
export type ConfigTier = 'local' | 'remote'
/** One base model offered by the child-model selector. */
export type ModelCatalogEntry = { key: string; provider: string; model: string; label: string }
/** Settings, available models, and the connection state. */
export type ConfigSnapshot = { status: ConfigStatus; value: ToolsSettings | undefined; writable: boolean; tier: ConfigTier; hint?: ConfigHint; modelCatalog: ModelCatalogEntry[] }
/** Props every settings surface receives: the shared store. */
export type Props = { store: RemoteAccessStore }
/** The DSH client-UI slot registry this plugin injects the card and sections into. */
export type Slots = {
  inject: (name: string, callback: () => (() => void) | undefined) => () => void
  register: (options: object, component: unknown) => () => void
}

/** Loopback-route client: one GET on boot, merge-PUT on save, snapshot/subscribe for React. */
export class RemoteAccessStore {
  private requestVersion = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  private snapshot: ConfigSnapshot = { status: 'loading', value: undefined, writable: false, tier: 'local', modelCatalog: [] }
  private readonly listeners = new Set<() => void>()

  getSnapshot(): ConfigSnapshot {
    return this.snapshot
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  dispose(): void {
    this.disposed = true
    this.requestVersion++
    clearTimeout(this.retryTimer)
    this.listeners.clear()
  }

  async load(retries = 3): Promise<void> {
    if (this.disposed) return
    clearTimeout(this.retryTimer)
    const version = ++this.requestVersion
    const retry = (): void => {
      if (retries === 0 || this.disposed || version !== this.requestVersion) return
      this.retryTimer = setTimeout(() => {
        if (!this.disposed && version === this.requestVersion) void this.load(retries - 1)
      }, 250 * (4 - retries))
    }
    try {
      const res = await fetch(CONFIG_ROUTE_PATH)
      if (version !== this.requestVersion) return
      if (!res.ok) {
        // 403 (a foreign/rebinding request) or an older DSH build whose config
        // route pinned to loopback and refuses this remote read: either way the
        // panel cannot manage settings until DSH is (re)started.
        this.publish({ status: 'unavailable', value: undefined, writable: false, tier: 'local', hint: 'restart', modelCatalog: [] })
        if (res.status === 404 || res.status >= 500) retry()
        return
      }
      // An older DSH process serves this path as the SPA fallback (HTML) or
      // answers without a version stamp — both mean "installed build newer
      // than the running process", so the JSON parse throw lands in the same
      // restart hint as an explicit mismatch.
      const body = await res.json() as { value: ToolsSettings; version?: string; scope?: ConfigTier; modelCatalog?: ModelCatalogEntry[] }
      if (version !== this.requestVersion) return
      const tier: ConfigTier = body.scope === 'remote' ? 'remote' : 'local'
      if (body.version !== CLIENT_VERSION) {
        this.publish({ status: 'ready', value: body.value, writable: true, tier, hint: 'restart', modelCatalog: body.modelCatalog ?? [] })
        return
      }
      this.publish({ status: 'ready', value: body.value, writable: true, tier, modelCatalog: body.modelCatalog ?? [] })
    } catch {
      if (version !== this.requestVersion) return
      this.publish({ status: 'unavailable', value: undefined, writable: false, tier: 'local', hint: 'restart', modelCatalog: [] })
      retry()
    }
  }

  /**
   * Merge-patch the settings section.
   * @returns undefined on success, else the host's rejection message (schema
   * or validator failure) for the form to show.
   */
  async save(patch: Partial<ToolsSettings>): Promise<string | undefined> {
    const version = ++this.requestVersion
    try {
      const res = await fetch(CONFIG_ROUTE_PATH, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      })
      const body = await res.json().catch(() => undefined) as { value?: ToolsSettings; error?: string; modelCatalog?: ModelCatalogEntry[] } | undefined
      if (!res.ok) return body?.error ?? `保存失败(HTTP ${String(res.status)})`
      if (version === this.requestVersion && body?.value !== undefined) this.publish({ ...this.snapshot, status: 'ready', value: body.value, writable: true, modelCatalog: body.modelCatalog ?? this.snapshot.modelCatalog })
      return undefined
    } catch {
      return '保存失败:无法连接服务器。'
    }
  }

  private publish(next: ConfigSnapshot): void {
    this.snapshot = next
    for (const listener of [...this.listeners]) {
      try { listener() }
      catch (error) { console.error('[ypuddin-dsh-tools] settings subscriber failed', error) }
    }
  }
}

/** Subscribe a React component to the store and re-render on every publish. */
export function useStore(store: RemoteAccessStore): ConfigSnapshot {
  const [snapshot, setSnapshot] = useState(store.getSnapshot())
  useEffect(() => store.subscribe(() => setSnapshot(store.getSnapshot())), [store])
  return snapshot
}
