/**
 * This-machine identity: the hostnames a browser legitimately uses to reach
 * this host, and the loopback authority a matching request is rewritten to.
 *
 * Shared by two callers that must agree on "is this one of our own names":
 * the reverse proxy (which rewrites a matching `Host`/`Origin` to loopback) and
 * the config-route tier classifier (loopback vs own-name vs foreign). A `Host`
 * outside this set is someone else's name (a DNS-rebinding attacker's domain),
 * so it is never rewritten and DSH's `/api` fence refuses it.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/hostnames
 */

import { networkInterfaces, hostname } from 'node:os'
import { isIP } from 'node:net'
import { LOOPBACK_HOST } from './constants.ts'

/** Whether a URL hostname (brackets stripped) names the loopback authority. */
export function isLoopbackHostname(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '::1') return true
  const parts = hostname.split('.')
  return parts.length === 4
    && parts[0] === '127'
    && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

/** IPv6 URL hostnames arrive bracketed; the interface and loopback checks compare bare literals. */
export function bareHostname(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
}

/**
 * The names by which a browser legitimately reaches THIS machine: loopback,
 * every non-internal interface literal, and the host's own name. A `Host`
 * outside this set is someone else's name (a DNS-rebinding attacker's domain),
 * so it is never rewritten and the /api fence refuses it.
 * @returns lowercased own-authority hostnames.
 */
export function sampleOwnHostnames(): Set<string> {
  const names = new Set<string>()
  for (const iface of Object.values(networkInterfaces()).flat()) {
    if (iface !== undefined && !iface.internal) names.add(iface.address.toLowerCase())
  }
  const own = hostname().toLowerCase()
  names.add(own)
  if (!own.endsWith('.local')) names.add(`${own}.local`)
  return names
}

/**
 * The loopback authority to rewrite a request's `Host` to, or undefined when
 * the Host is not one of this machine's names (left unchanged for the fence).
 * @param host - the request `Host` header.
 * @param ownHostnames - this machine's own authority names.
 * @returns `127.0.0.1[:port]` (port preserved from the original Host) or undefined.
 */
export function loopbackTargetFor(host: string | undefined, ownHostnames: ReadonlySet<string>): string | undefined {
  if (host === undefined) return undefined
  let url: URL
  try {
    url = new URL(`http://${host}`)
  } catch {
    return undefined
  }
  const bare = bareHostname(url.hostname).toLowerCase()
  if (!isLoopbackHostname(bare) && !ownHostnames.has(bare)) return undefined
  return url.port === '' ? LOOPBACK_HOST : `${LOOPBACK_HOST}:${url.port}`
}
