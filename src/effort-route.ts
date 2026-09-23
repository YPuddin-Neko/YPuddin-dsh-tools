/** Stable, reversible identity for an isolated extra-effort route. */
export interface EffortRoute { provider: string; model: string; key: string; wire: string }
const PREFIX = 'yp-effort-v1-'

export function effortRouteId(value: EffortRoute): string {
  return PREFIX + Array.from(new TextEncoder().encode(JSON.stringify(value)), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function parseEffortRoute(id: string): EffortRoute | undefined {
  if (!id.startsWith(PREFIX)) return undefined
  const hex = id.slice(PREFIX.length)
  if (hex.length > 8192 || !/^(?:[0-9a-f]{2})+$/.test(hex)) return undefined
  try {
    const row = JSON.parse(new TextDecoder().decode(Uint8Array.from(hex.match(/../g)!, pair => parseInt(pair, 16)))) as EffortRoute
    if (![row.provider, row.model, row.key, row.wire].every(v => typeof v === 'string' && v.length > 0 && v.length <= 500)) return undefined
    if (row.provider.startsWith(PREFIX) || !['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(row.key)) return undefined
    return row
  } catch { return undefined }
}
