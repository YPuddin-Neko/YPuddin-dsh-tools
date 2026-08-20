/**
 * Shared fetch helpers for the three management pages (插件管理 / MCP 管理 /
 * Skills 管理). Each page GETs its own loopback route and PUTs `{ op }`
 * mutations; the host answers 404 when the feature is off and 403 from a foreign
 * origin, both surfaced as the thrown message.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/manage-client
 */

/** GET a management route and return its JSON payload (throws on non-2xx). */
export async function getJson<T>(route: string): Promise<T> {
  const res = await fetch(route)
  if (!res.ok) throw new Error(`加载失败 (${String(res.status)})`)
  return await res.json() as T
}

/** PUT one `{ op }` mutation and return the refreshed JSON payload (throws the host's message on non-2xx). */
export async function putJson<T>(route: string, body: object): Promise<T> {
  const res = await fetch(route, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const parsed = await res.json().catch(() => ({})) as T & { error?: string }
  if (!res.ok) throw new Error(parsed.error ?? `操作失败 (${String(res.status)})`)
  return parsed
}

/** Shared inline styles for a management list row + its label + add controls. */
export const LABEL = { fontSize: '13px', fontWeight: 600, margin: '2px 0 8px', color: 'var(--dsw-alias-label-primary)' } as const
export const ROW = { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 0', borderTop: '1px solid var(--dsw-alias-border-l2)' } as const
export const GROW = { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const

/** Change-event shape for the plain inputs/textareas the pages render. */
export type ValueEvent = { currentTarget: { value: string } }
