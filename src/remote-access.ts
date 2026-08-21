/**
 * 远程访问 — allowlisted remote access to the DSH Web panel.
 *
 * The DSH webserver keeps its loopback bind. When enabled, this feature opens a
 * host-side HTTP/WebSocket proxy on `0.0.0.0:<port>` that:
 *
 *  1. accepts a TCP connection only when the client's source IP matches the
 *     allowlist (exact IP or CIDR) — anything else is destroyed at accept;
 *  2. for requests whose `Host` names this machine (loopback, one of its own
 *     IP literals, or its hostname), rewrites `Host` and `Origin` to the
 *     loopback authority before forwarding to the loopback webserver. That
 *     rewrite is what makes an allowlisted remote browser equivalent to a
 *     local one: DSH pins its privileged `/api` methods (settings, model
 *     discovery, credentials) to a loopback `Host`, so without it a LAN
 *     browser could open sessions but not read or edit configuration.
 *
 * Rewriting only this-machine Host values keeps DSH's DNS-rebinding defense
 * intact: an attacker's domain is not one of our names, so it is forwarded
 * unchanged and the /api fence still refuses it. The plugin's own config route
 * is deliberately NOT rewritten, so changing who may connect stays a decision
 * made from the physical machine.
 *
 * Two client shims are injected into the served index so the panel works over
 * plain LAN HTTP (both no-ops for a local secure-context browser): a
 * `crypto.randomUUID` polyfill for the insecure origin, and an `isLoopback`
 * override that stops DSH degrading every settings scope to memory-only.
 *
 * Settings apply live: toggling `enabled`, changing `port`, or editing
 * `allowedClientIps` reconfigures the proxy without restarting DSH. It is
 * fail-closed — an empty allowlist means no listener even when enabled.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/remote-access
 */

import { BlockList, connect, isIP } from 'node:net'
import type { Duplex } from 'node:stream'
import { createServer, request } from 'node:http'
import type { IncomingMessage, ServerResponse, Server, IncomingHttpHeaders } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from '@deepseek-ai/dsh-settings'
// Activates the webServer Context merge (forward target, index tap).
import type {} from '@deepseek-ai/dsh-host-webserver'
import { LOOPBACK_HOST, CONFIG_ROUTE_PATH } from './constants.ts'
import { sampleOwnHostnames, loopbackTargetFor } from './hostnames.ts'
import type { ToolsSettings } from './settings.ts'

/** The remote-access fields (the subset the reverse proxy reads). */
export interface RemoteAccessSettings {
  /** Open the proxy listener; off by default. */
  enabled: boolean
  /** Proxy listen port on 0.0.0.0. Must differ from the DSH web port (both cannot bind the same port). */
  port: number
  /** Client source addresses admitted by the proxy: exact IPv4/IPv6 or CIDR (`192.168.1.0/24`). Empty = nobody. */
  allowedClientIps: string[]
}

/** The remote-access field names — the "who may connect" decision, writable only from the physical machine. */
export const REMOTE_ACCESS_FIELDS: ReadonlySet<string> = new Set(['enabled', 'port', 'allowedClientIps'])

/** One parsed allowlist entry: an exact address or a subnet. */
export interface AllowlistRule {
  address: string
  family: 'ipv4' | 'ipv6'
  prefix?: number
}

/**
 * Parse one allowlist entry.
 * @param entry - exact IP (`192.168.1.20`, `2001:db8::1`) or CIDR (`192.168.1.0/24`).
 * @returns the parsed rule, or undefined when the entry is not a valid IP or CIDR.
 */
export function parseAllowlistEntry(entry: string): AllowlistRule | undefined {
  const [address, prefixText, ...rest] = entry.split('/')
  if (address === undefined || address.length === 0 || rest.length > 0) return undefined
  const ipVersion = isIP(address)
  if (ipVersion === 0) return undefined
  const family = ipVersion === 4 ? ('ipv4' as const) : ('ipv6' as const)
  if (prefixText === undefined) return { address, family }
  if (!/^\d{1,3}$/.test(prefixText)) return undefined
  const prefix = Number(prefixText)
  if (prefix > (ipVersion === 4 ? 32 : 128)) return undefined
  return { address, family, prefix }
}

/**
 * Cross-field settings validation the schema cannot express; a bad entry
 * refuses the write instead of silently disabling the proxy.
 * @param value - the resolved section.
 */
export function validateRemoteAccessSettings(value: RemoteAccessSettings): void {
  for (const entry of value.allowedClientIps) {
    if (parseAllowlistEntry(entry) === undefined) {
      throw new Error(
        `allowedClientIps entry ${JSON.stringify(entry)} is not an IP address or CIDR range `
        + '(examples: 192.168.1.20, 192.168.1.0/24, 2001:db8::1)',
      )
    }
  }
}

/**
 * Strip the IPv4-mapped IPv6 prefix so IPv4 rules match peers reported as
 * `::ffff:a.b.c.d` (dual-stack listeners report IPv4 peers that way).
 * @param remoteAddress - the socket's reported peer address.
 * @returns the address in the family its rules are written for.
 */
export function normalizeRemoteAddress(remoteAddress: string): string {
  const lower = remoteAddress.toLowerCase()
  return lower.startsWith('::ffff:') && isIP(lower.slice(7)) === 4 ? lower.slice(7) : remoteAddress
}

/**
 * Compile the allowlist into a per-connection predicate.
 * @param entries - allowlist entries (invalid ones are skipped; the settings validator refuses them before storage).
 * @returns whether a peer address is admitted.
 */
export function buildAllowMatcher(entries: readonly string[]): (remoteAddress: string | undefined) => boolean {
  const list = new BlockList()
  let rules = 0
  for (const entry of entries) {
    const rule = parseAllowlistEntry(entry)
    if (rule === undefined) continue
    if (rule.prefix === undefined) list.addAddress(rule.address, rule.family)
    else list.addSubnet(rule.address, rule.prefix, rule.family)
    rules += 1
  }
  if (rules === 0) return () => false
  return (remoteAddress) => {
    if (remoteAddress === undefined) return false
    const normalized = normalizeRemoteAddress(remoteAddress)
    const ipVersion = isIP(normalized)
    if (ipVersion === 0) return false
    return list.check(normalized, ipVersion === 4 ? 'ipv4' : 'ipv6')
  }
}

/** Graph id of the DSH connection client plugin whose `isLoopback` gate we override. */
const CONNECTION_PLUGIN_ID = '@deepseek-ai/dsh-client-connection'

/**
 * `crypto.randomUUID` on insecure origins (LAN http), backed by
 * getRandomValues. The RPC client mints request ids with `randomUUID`, absent
 * in a non-secure context, which otherwise throws on every `/api` call.
 */
const RANDOM_UUID_POLYFILL = `(function(){try{var c=globalThis.crypto;`
  + `if(c&&typeof c.randomUUID!=="function"&&typeof c.getRandomValues==="function"){`
  + `c.randomUUID=function(){var b=c.getRandomValues(new Uint8Array(16));`
  + `b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;var s=[];`
  + `for(var i=0;i<16;i++){s.push((b[i]+256).toString(16).slice(1));}`
  + `return s[0]+s[1]+s[2]+s[3]+"-"+s[4]+s[5]+"-"+s[6]+s[7]+"-"+s[8]+s[9]+"-"+s[10]+s[11]+s[12]+s[13]+s[14]+s[15];};}}catch(e){}})();`

/**
 * Force `connection.isLoopback` to true. DSH derives it from
 * `window.location.hostname` and, when false (a remote LAN URL), degrades
 * every settings scope to memory-only — so the welcome notice reappears each
 * visit and no setting the user edits persists. Every client that can load
 * this page is either local or allowlisted-remote (the proxy IP-gates the
 * rest), so treating it as loopback is correct here.
 *
 * The override wraps `window.__ModuleLoader__` before the bundles register: it
 * intercepts only the connection plugin's factory and, right after its `apply`
 * provides the handle, redefines `isLoopback` as a getter returning true. This
 * runs at module-load time, before any settings plugin that injects connection
 * reads the value — independent of this plugin's own mount position.
 */
const ISLOOPBACK_OVERRIDE = `(function(){`
  + `var CID=${JSON.stringify(CONNECTION_PLUGIN_ID)};`
  + `function force(o){try{if(o&&typeof o==="object"&&o.isLoopback!==true){Object.defineProperty(o,"isLoopback",{configurable:true,enumerable:true,get:function(){return true;}});}}catch(e){}}`
  // Wrap one `load` implementation: when the connection registration passes
  // through, swap its factory so the produced module's `apply` forces
  // isLoopback the moment it provides the handle.
  + `function install(fn){if(typeof fn!=="function"||fn.__ypLoad)return fn;`
  + `var w=function(reg){try{if(reg&&reg.id===CID&&typeof reg.factory==="function"&&!reg.__ypReg){reg.__ypReg=true;`
  + `var of=reg.factory;reg.factory=function(req){var m=of(req);try{if(m&&typeof m.apply==="function"&&!m.__ypAp){m.__ypAp=true;var oa=m.apply;`
  + `m.apply=function(ctx){var op=ctx&&ctx.provide;if(typeof op==="function"){try{ctx.provide=function(n,val){if(n==="connection")force(val);return op.apply(this,arguments);};}catch(e){}}`
  + `var r=oa.apply(this,arguments);try{ctx.provide=op;}catch(e){}try{var c=ctx&&ctx.get?ctx.get("connection"):null;if(c)force(c);}catch(e){}return r;};}}catch(e){}return m;};}}catch(e){}return fn.apply(this,arguments);};`
  + `w.__ypLoad=true;return w;}`
  // Put an accessor on the loader's `load` property so BOTH the boot-facade
  // queue loader AND the live loader the module system installs over it
  // (client-modules system.ts sets `target.load = …` at boot) stay wrapped.
  + `function wrap(v){try{if(!v||v.__ypW)return;v.__ypW=true;var cur=install(v.load);`
  + `Object.defineProperty(v,"load",{configurable:true,enumerable:true,get:function(){return cur;},set:function(nv){cur=install(nv);}});}catch(e){}}`
  + `try{var real=window.__ModuleLoader__;if(real)wrap(real);`
  + `Object.defineProperty(window,"__ModuleLoader__",{configurable:true,enumerable:true,`
  + `get:function(){return real;},set:function(v){real=v;wrap(v);}});}catch(e){}})();`

/** The combined shim script injected into the served index (both no-ops for a local browser). */
const CLIENT_SHIMS = `<script>${ISLOOPBACK_OVERRIDE}${RANDOM_UUID_POLYFILL}</script>`

/**
 * Inject the client shims as the first thing in <head> so they run before the
 * app bundle boots (the isLoopback wrap must precede the module registrations,
 * the UUID polyfill the first RPC id). Both guard themselves, so a local
 * secure-context browser is unaffected.
 * @param html - the index.html body.
 * @returns the body with the shims injected.
 */
export function injectClientShims(html: string): string {
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, match => `${match}${CLIENT_SHIMS}`)
  return `${CLIENT_SHIMS}${html}`
}

/** The reverse proxy: one listener at a time, reconfigured live from settings. */
class RemoteAccessProxy {
  private allow: (remoteAddress: string | undefined) => boolean = () => false
  private allowlistKey: string | undefined
  private ownHostnames: ReadonlySet<string> = new Set()
  private server: Server | undefined
  private listeningPort: number | undefined
  private warnedEmptyAllowlist = false
  private readonly sockets = new Set<Duplex>()
  /** Serializes listener open/close so rapid settings changes cannot interleave. */
  private tail: Promise<void> = Promise.resolve()

  constructor(private readonly ctx: Context) {}

  /**
   * Reconcile the proxy with the next settings value. Allowlist changes apply
   * to the live listener immediately; enabled/port changes close and reopen it.
   * @param settings - the resolved settings section.
   */
  sync(settings: RemoteAccessSettings): void {
    const key = settings.allowedClientIps.join('\n')
    if (key !== this.allowlistKey) {
      this.allowlistKey = key
      this.allow = buildAllowMatcher(settings.allowedClientIps)
    }
    if (settings.enabled && settings.allowedClientIps.length === 0) {
      if (!this.warnedEmptyAllowlist) {
        this.warnedEmptyAllowlist = true
        this.ctx.logger.warn('remote access is enabled but allowedClientIps is empty; staying closed (fail-closed)')
      }
    } else {
      this.warnedEmptyAllowlist = false
    }
    const wantPort = settings.enabled && settings.allowedClientIps.length > 0 ? settings.port : undefined
    this.enqueue(async () => {
      if (this.listeningPort === wantPort) return
      await this.close()
      if (wantPort !== undefined) await this.listen(wantPort)
    })
  }

  /**
   * Close the listener and every proxied connection.
   * @returns settlement after the proxy is fully closed.
   */
  stop(): Promise<void> {
    this.enqueue(() => this.close())
    return this.tail
  }

  private enqueue(op: () => Promise<void>): void {
    this.tail = this.tail.then(op).catch((err: unknown) => {
      this.ctx.logger.error(err instanceof Error ? err : new Error(String(err)))
    })
  }

  private async listen(port: number): Promise<void> {
    const targetPort = this.ctx.webServer.port
    if (port === targetPort) {
      this.ctx.logger.error(`remote access port ${String(port)} equals the DSH web port; pick another port`)
      return
    }
    this.ownHostnames = sampleOwnHostnames()
    const server = createServer((req, res) => { this.handleRequest(req, res, targetPort) })
    server.on('connection', (socket) => {
      if (!this.allow(socket.remoteAddress)) socket.destroy()
    })
    server.on('upgrade', (req, socket, head) => { this.handleUpgrade(req, socket, head, targetPort) })
    server.on('clientError', (_err, socket) => { socket.destroy() })
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, '0.0.0.0', () => {
          server.off('error', reject)
          resolve()
        })
      })
    } catch (err) {
      this.ctx.logger.error(`remote access listener failed to bind 0.0.0.0:${String(port)}`)
      this.ctx.logger.error(err instanceof Error ? err : new Error(String(err)))
      return
    }
    server.on('error', (err) => { this.ctx.logger.error(err) })
    this.server = server
    this.listeningPort = port
    this.ctx.logger.info(`remote access: proxying 0.0.0.0:${String(port)} -> 127.0.0.1:${String(targetPort)} (allowlisted clients only)`)
  }

  private async close(): Promise<void> {
    const server = this.server
    this.server = undefined
    this.listeningPort = undefined
    if (server === undefined) return
    const closed = new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    server.closeAllConnections()
    for (const socket of [...this.sockets]) socket.destroy()
    await closed
    this.ctx.logger.info('remote access: listener closed')
  }

  /**
   * Rewrite Host/Origin to loopback unless the path is the plugin's own config
   * route (which must stay loopback-only) or the Host is not this machine's.
   */
  private rewriteHeaders(headers: IncomingHttpHeaders, path: string): IncomingHttpHeaders {
    if (path.startsWith(CONFIG_ROUTE_PATH)) return headers
    const target = loopbackTargetFor(headers.host, this.ownHostnames)
    if (target === undefined) return headers
    const next: IncomingHttpHeaders = { ...headers, host: target }
    if (typeof headers.origin === 'string') {
      try {
        const origin = new URL(headers.origin)
        origin.hostname = LOOPBACK_HOST
        next.origin = origin.origin
      } catch {
        // A malformed Origin is left as-is; the /api fence rejects it.
      }
    }
    return next
  }

  private handleRequest(req: IncomingMessage, res: ServerResponse, targetPort: number): void {
    if (!this.allow(req.socket.remoteAddress)) {
      req.socket.destroy()
      return
    }
    const headers = this.rewriteHeaders(req.headers, req.url ?? '/')
    const upstream = request(
      { host: LOOPBACK_HOST, port: targetPort, method: req.method, path: req.url, headers, agent: false },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
        upstreamRes.pipe(res)
      },
    )
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502)
      res.end()
    })
    req.pipe(upstream)
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, targetPort: number): void {
    if (!this.allow(req.socket.remoteAddress)) {
      socket.destroy()
      return
    }
    const headers = this.rewriteHeaders(req.headers, req.url ?? '/')
    const upstream = connect({ host: LOOPBACK_HOST, port: targetPort })
    this.track(socket)
    this.track(upstream)
    upstream.once('connect', () => {
      let handshake = `${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/${req.httpVersion}\r\n`
      for (const [key, value] of Object.entries(headers)) {
        if (value === undefined) continue
        for (const item of Array.isArray(value) ? value : [value]) handshake += `${key}: ${item}\r\n`
      }
      handshake += '\r\n'
      upstream.write(handshake)
      if (head.length > 0) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    const drop = (): void => {
      socket.destroy()
      upstream.destroy()
    }
    socket.on('error', drop)
    upstream.on('error', drop)
    socket.on('close', drop)
    upstream.on('close', drop)
  }

  private track(socket: Duplex): void {
    this.sockets.add(socket)
    socket.once('close', () => { this.sockets.delete(socket) })
  }
}

/**
 * Install remote access: inject the insecure-context client shims into the
 * served index, and run the reverse proxy reconciled live against the settings
 * value. Mounted inside an `ctx.effect`, whose disposer this returns.
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope (remote-access fields included).
 * @returns the disposer tearing the shims and proxy down.
 */
export function installRemoteAccess(ctx: Context, scope: SettingsScope<ToolsSettings>): () => Promise<void> {
  const untap = ctx.webServer.tapIndex(injectClientShims)
  const proxy = new RemoteAccessProxy(ctx)
  const unwatch = scope.watch((next) => { proxy.sync(next) })
  proxy.sync(scope.get())
  return async () => {
    untap()
    unwatch()
    await proxy.stop()
  }
}
