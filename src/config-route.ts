/**
 * The plugin's own web route (`/ypuddin/settings`, GET/PUT) — the browser half
 * reads and writes the toolbox settings section through it, because DSH's API
 * gateway serves only a hardcoded namespace allowlist and never reaches a
 * plugin-registered namespace.
 *
 * The reverse proxy deliberately does NOT rewrite `Host` for this path, so the
 * handler sees the real authority and classifies the request into a trust tier:
 * a loopback `Host` is the physical machine (`local`, may write any field); one
 * of this machine's own LAN names is an allowlisted remote client that reached
 * the route through the proxy (`remote`, may write every feature except the
 * remote-access controls); anything else is a DNS-rebinding attempt (`deny`).
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/config-route
 */

import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
// Activates the webServer Context merge (config route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import { CONFIG_ROUTE_PATH, MAX_CONFIG_BODY_BYTES, PLUGIN_VERSION } from './constants.ts'
import { sampleOwnHostnames, isLoopbackHostname, bareHostname } from './hostnames.ts'
import {
  REMOTE_ACCESS_FIELDS,
  PROXY_ORIG_HOST_HEADER,
  PROXY_REMOTE_PEER_HEADER,
  PROXY_SECRET_HEADER,
  PROXY_INTERNAL_SECRET,
} from './remote-access.ts'
import { listConfiguredModels } from './model-catalog.ts'
import { hasNativeSubagentModelSelection, readNativeSubagentDefaultModel, syncNativeSubagentDefaultModel } from './sub-tune.ts'
import { validateToolsSettings } from './settings.ts'
import type { ToolsSettings } from './settings.ts'

/** Read one request body up to the config-route cap; over-cap rejects. */
function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
    req.on('error', reject)
  })
}

/** The trust tier of one config-route request: physical machine, allowlisted remote, or refused. */
export type ConfigTier = 'local' | 'remote' | 'deny'

/** Browser confused-deputy fence: no explicit cross-site marker, and a same-authority Origin when one is attached. */
function passesBrowserFence(req: Pick<IncomingMessage, 'headers'>, hostUrl: URL): boolean {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (typeof origin !== 'string') return true
  try {
    return new URL(origin).host === hostUrl.host
  } catch {
    return false
  }
}

function hasValidProxySecret(headers: IncomingMessage['headers']): boolean {
  const actual = headers[PROXY_SECRET_HEADER]
  if (typeof actual !== 'string' || actual.length !== PROXY_INTERNAL_SECRET.length) return false
  return timingSafeEqual(Buffer.from(actual, 'utf8'), Buffer.from(PROXY_INTERNAL_SECRET, 'utf8'))
}

/**
 * Classify a config-route request. For requests forwarded by our in-process
 * reverse proxy, read the authenticated original authority and remote-peer
 * marker so upstream route auth still sees a loopback Host + cookie while
 * remote LAN clients stay locked to the `remote` tier (cannot modify remote
 * access port/allowlist/toggle). Anything outside loopback or this machine's
 * own LAN names is `deny`.
 * @param req - the incoming request.
 * @param ownHostnames - this machine's own authority names (loopback aside).
 * @returns the request's trust tier.
 */
export function classifyConfigRequest(req: Pick<IncomingMessage, 'headers'>, ownHostnames: ReadonlySet<string>): ConfigTier {
  const wireHost = req.headers.host
  if (typeof wireHost !== 'string') return 'deny'
  let wireHostUrl: URL
  try {
    wireHostUrl = new URL(`http://${wireHost}`)
  } catch {
    return 'deny'
  }
  if (!passesBrowserFence(req, wireHostUrl)) return 'deny'
  const fromProxy = hasValidProxySecret(req.headers)
  let effectiveUrl = wireHostUrl
  if (fromProxy && typeof req.headers[PROXY_ORIG_HOST_HEADER] === 'string') {
    try {
      effectiveUrl = new URL(`http://${req.headers[PROXY_ORIG_HOST_HEADER]}`)
    } catch {
      return 'deny'
    }
  }
  const bare = bareHostname(effectiveUrl.hostname).toLowerCase()
  const isLocalHost = isLoopbackHostname(bare)
  const isOwnHost = ownHostnames.has(bare)
  if (!isLocalHost && !isOwnHost) return 'deny'
  if (fromProxy && req.headers[PROXY_REMOTE_PEER_HEADER] === '1') return 'remote'
  return isLocalHost ? 'local' : 'remote'
}

/**
 * Narrow a parsed PUT body to a partial settings patch; unknown keys or wrong
 * types reject. Retired settings and host-owned recovery records are not
 * writable from the browser.
 */
function parseSettingsPatch(raw: unknown): Partial<ToolsSettings> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('body must be a JSON object')
  const patch: Partial<ToolsSettings> = {}
  const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(item => typeof item === 'string')
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'enabled' && typeof value === 'boolean') patch.enabled = value
    else if (key === 'port' && typeof value === 'number') patch.port = value
    else if (key === 'allowedClientIps' && isStringArray(value)) patch.allowedClientIps = value
    else if (key === 'sandboxEscalationFix' && typeof value === 'boolean') patch.sandboxEscalationFix = value
    else if (key === 'uiOptimize' && typeof value === 'boolean') patch.uiOptimize = value
    else if (key === 'optRailAnim' && typeof value === 'boolean') patch.optRailAnim = value
    else if (key === 'optStickBottom' && typeof value === 'boolean') patch.optStickBottom = value
    else if (key === 'optPasteFile' && typeof value === 'boolean') patch.optPasteFile = value
    else if (key === 'optArchiveDelete' && typeof value === 'boolean') patch.optArchiveDelete = value
    else if (key === 'pasteFileChars' && typeof value === 'number') patch.pasteFileChars = value
    else if (key === 'litePresetEnabled' && typeof value === 'boolean') patch.litePresetEnabled = value
    else if (key === 'optNoAutoOpen' && typeof value === 'boolean') patch.optNoAutoOpen = value
    else if (key === 'optWorkspaceGuidance' && typeof value === 'boolean') patch.optWorkspaceGuidance = value
    else if (key === 'optRenderCompare' && typeof value === 'boolean') patch.optRenderCompare = value
    else if (key === 'optThinkEffort' && typeof value === 'boolean') patch.optThinkEffort = value
    else if (key === 'imageMaxMb' && typeof value === 'number') patch.imageMaxMb = value
    else if (key === 'llmIdleTimeoutSec' && typeof value === 'number') patch.llmIdleTimeoutSec = value
    else if (key === 'modelProbe' && typeof value === 'boolean') patch.modelProbe = value
    else if (key === 'subProvider' && typeof value === 'string') patch.subProvider = value
    else if (key === 'subModel' && typeof value === 'string') patch.subModel = value
    else if (key === 'subEffort' && (value === '' || value === 'off' || value === 'minimal' || value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max')) patch.subEffort = value
    else if (key === 'pluginsEnabled' && typeof value === 'boolean') patch.pluginsEnabled = value
    else if (key === 'mcpEnabled' && typeof value === 'boolean') patch.mcpEnabled = value
    else if (key === 'skillsEnabled' && typeof value === 'boolean') patch.skillsEnabled = value
    else if (key === 'gitEnabled' && typeof value === 'boolean') patch.gitEnabled = value
    else if (key === 'workbenchEnabled' && typeof value === 'boolean') patch.workbenchEnabled = value
    else if (key === 'activityEnabled' && typeof value === 'boolean') patch.activityEnabled = value
    else if (key === 'workbenchWebMode' && (value === 'proxy' || value === 'direct' || value === 'unlock')) patch.workbenchWebMode = value
    else if (key === 'workbenchTermFontSize' && typeof value === 'number') patch.workbenchTermFontSize = value
    else if (key === 'browserExecutable' && typeof value === 'string') patch.browserExecutable = value
    else if (key === 'agentBrowserEnabled' && typeof value === 'boolean') patch.agentBrowserEnabled = value
    else if (key === 'agentBrowserPip' && typeof value === 'boolean') patch.agentBrowserPip = value
    else if (key === 'bingSearchEnabled' && typeof value === 'boolean') patch.bingSearchEnabled = value
    else if (key === 'petEnabled' && typeof value === 'boolean') patch.petEnabled = value
    else if (key === 'petSize' && typeof value === 'number') patch.petSize = value
    else if (key === 'petOpacity' && typeof value === 'number') patch.petOpacity = value
    else if (key === 'petShowBadge' && typeof value === 'boolean') patch.petShowBadge = value
    else if (key === 'petGaze' && typeof value === 'boolean') patch.petGaze = value
    else if (key === 'petBlink' && typeof value === 'boolean') patch.petBlink = value
    else if (key === 'petWag' && typeof value === 'boolean') patch.petWag = value
    else if (key === 'themeEnabled' && typeof value === 'boolean') patch.themeEnabled = value
    else if (key === 'themeActive' && typeof value === 'string') patch.themeActive = value
    else if (key === 'themePixelFont' && typeof value === 'boolean') patch.themePixelFont = value
    else if (key === 'themeCursor' && typeof value === 'boolean') patch.themeCursor = value
    else if (key === 'memoryEnabled' && typeof value === 'boolean') patch.memoryEnabled = value
    else if (key === 'mem0Url' && typeof value === 'string') patch.mem0Url = value
    else if (key === 'mem0ApiKey' && typeof value === 'string') patch.mem0ApiKey = value
    else if (key === 'memoryUserId' && typeof value === 'string') patch.memoryUserId = value
    else if (key === 'memoryAgentId' && typeof value === 'string') patch.memoryAgentId = value
    else if (key === 'memoryToolEnabled' && typeof value === 'boolean') patch.memoryToolEnabled = value
    else if (key === 'memoryAutoRecall' && typeof value === 'boolean') patch.memoryAutoRecall = value
    else if (key === 'memoryAutoCapture' && typeof value === 'boolean') patch.memoryAutoCapture = value
    else if (key === 'memoryRecallLimit' && typeof value === 'number') patch.memoryRecallLimit = value
    else throw new Error(`unexpected field ${JSON.stringify(key)}`)
  }
  // The GET mask round-tripped back through a save means "unchanged" — never
  // store the sentinel as the actual key.
  if (patch.mem0ApiKey === MEM0_KEY_MASK) delete patch.mem0ApiKey
  return patch
}

/**
 * Placeholder the config route returns instead of the stored mem0 API key: the
 * key is used host-side only and never travels to the browser. The settings
 * page shows "已配置" and sends this same value back on an untouched save,
 * which the parser drops (= keep the stored key).
 */
export const MEM0_KEY_MASK = '__yp_mem0_key_set__'

/**
 * Serve GET (read) and PUT (merge-patch) of the settings section and configured model catalog. The physical machine (`local`) may write any field; an
 * allowlisted remote client (`remote`) may read everything and write every
 * feature EXCEPT the remote-access controls (端口/白名单/开关), which stay a
 * decision made from the machine. A foreign/rebinding request is refused.
 */
async function handleConfigRoute(
  ctx: Context,
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<ToolsSettings>,
): Promise<void> {
  const respond = (status: number, body: object): void => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  const tier = classifyConfigRequest(req, sampleOwnHostnames())
  const ok = (): void => {
    const { visionEnabled: _enabled, visionGlobalModel: _fallback, visionModels: _models, visionManaged: _managed, ...value } = scope.get()
    const nativeSub = hasNativeSubagentModelSelection(ctx)
    const nativeRoute = nativeSub ? readNativeSubagentDefaultModel(ctx) : undefined
    // Secrets stay host-side: the browser only learns whether a key is set.
    // The two model-key stashes are host-internal probe fallbacks — never sent.
    const masked = {
      ...value,
      ...(nativeSub ? { subProvider: nativeRoute?.provider ?? '', subModel: nativeRoute?.model ?? '' } : {}),
      ...(value.mem0ApiKey.length > 0 ? { mem0ApiKey: MEM0_KEY_MASK } : {}),
      memoryLlmApiKey: value.memoryLlmApiKey.length > 0 ? MEM0_KEY_MASK : '',
      memoryEmbApiKey: value.memoryEmbApiKey.length > 0 ? MEM0_KEY_MASK : '',
    }
    respond(200, { value: masked, version: PLUGIN_VERSION, modelCatalog: listConfiguredModels(ctx), scope: tier })
  }
  if (tier === 'deny') {
    respond(403, { error: 'forbidden' })
    return
  }
  if (req.method === 'GET') {
    ok()
    return
  }
  if (req.method !== 'PUT') {
    res.writeHead(405, { allow: 'GET, PUT' })
    res.end()
    return
  }
  try {
    const patch = parseSettingsPatch(JSON.parse(await readBody(req, MAX_CONFIG_BODY_BYTES)))
    if (tier === 'remote' && Object.keys(patch).some(key => REMOTE_ACCESS_FIELDS.has(key))) {
      respond(403, { error: '「远程访问」的端口 / 白名单 / 开关只能在运行 DSH 的那台电脑上修改。' })
      return
    }
    validateToolsSettings({ ...scope.get(), ...patch })
    if (hasNativeSubagentModelSelection(ctx) && (patch.subProvider !== undefined || patch.subModel !== undefined)) {
      const current = readNativeSubagentDefaultModel(ctx)
      const nextProvider = (patch.subProvider ?? current?.provider ?? '').trim()
      const nextModel = (patch.subModel ?? current?.model ?? '').trim()
      await syncNativeSubagentDefaultModel(
        ctx,
        nextProvider.length > 0 && nextModel.length > 0 ? { provider: nextProvider, model: nextModel } : undefined,
      )
      delete patch.subProvider
      delete patch.subModel
    }
    if (Object.keys(patch).length > 0) await scope.update(patch)
  } catch (err) {
    respond(400, { error: err instanceof Error ? err.message : String(err) })
    return
  }
  ok()
}

/**
 * Register the loopback config route serving the toolbox settings section.
 * Mounted inside an `ctx.effect`, whose disposer this returns.
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope the route reads and writes.
 * @returns the route registration disposer.
 */
export function installConfigRoute(ctx: Context, scope: SettingsScope<ToolsSettings>): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: CONFIG_ROUTE_PATH,
    handler: (req, res) => handleConfigRoute(ctx, req, res, scope),
  })
}
