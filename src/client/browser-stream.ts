/** Logical browser subscriptions share one HTTP connection per page. */
export interface BrowserStream {
  addEventListener(type: string, listener: (event: Event) => void): void
  close(): void
}

interface Channel {
  targetId: string | null
  viewers: Set<EventTarget>
}

interface Group {
  route: string
  channels: Map<string, Channel>
  source?: EventSource
  sourceUrl?: string
  pending: boolean
}

const groups = new Map<string, Group>()

function disconnect(group: Group): void {
  group.source?.close()
  group.source = undefined
  group.sourceUrl = undefined
}

function sync(group: Group): void {
  if (groups.get(group.route) !== group) return
  if (document.visibilityState === 'hidden') { disconnect(group); return }
  const ids = [...new Set([...group.channels.values()].flatMap(channel => channel.targetId === null ? [] : [channel.targetId]))].sort()
  const query = new URLSearchParams({ op: 'browserEvents' })
  for (const id of ids) query.append('id', id)
  const url = `${group.route}?${query.toString()}`
  if (group.source !== undefined && group.sourceUrl === url) return
  disconnect(group)
  const source = new EventSource(url)
  group.source = source
  group.sourceUrl = url
  for (const kind of ['agent', 'frame', 'nav', 'fail', 'gone']) {
    source.addEventListener(kind, (event) => {
      if (group.source !== source) return
      const data = (event as MessageEvent).data as string
      const id = kind === 'agent' ? null : (JSON.parse(data) as { id: string }).id
      for (const channel of group.channels.values()) {
        if (channel.targetId !== id) continue
        for (const viewer of channel.viewers) viewer.dispatchEvent(new MessageEvent(kind, { data }))
      }
    })
  }
}

function scheduleSync(group: Group): void {
  if (group.pending) return
  group.pending = true
  queueMicrotask(() => { group.pending = false; sync(group) })
}

function visibilityChanged(): void {
  for (const group of groups.values()) sync(group)
}

/** Fan out activity and target events; the last viewer releases the connection. */
export function openBrowserStream(url: string): BrowserStream {
  const [route = '', query = ''] = url.split('?')
  const targetId = new URLSearchParams(query).get('id')
  let group = groups.get(route)
  if (group === undefined) {
    if (groups.size === 0) document.addEventListener('visibilitychange', visibilityChanged)
    group = { route, channels: new Map(), pending: false }
    groups.set(route, group)
  }
  const owned = group
  let channel = owned.channels.get(url)
  if (channel === undefined) {
    channel = { targetId, viewers: new Set() }
    owned.channels.set(url, channel)
  }
  const joined = channel
  const viewer = new EventTarget()
  joined.viewers.add(viewer)
  scheduleSync(owned)
  return {
    addEventListener(type, listener) {
      if (joined.viewers.has(viewer)) viewer.addEventListener(type, listener)
    },
    close() {
      if (!joined.viewers.delete(viewer) || joined.viewers.size > 0) return
      owned.channels.delete(url)
      if (owned.channels.size > 0) { scheduleSync(owned); return }
      disconnect(owned)
      groups.delete(route)
      if (groups.size === 0) document.removeEventListener('visibilitychange', visibilityChanged)
    },
  }
}
