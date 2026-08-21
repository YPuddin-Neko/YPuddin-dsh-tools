/**
 * Git 图谱 — lane layout AND the shared rendering primitives for the commit
 * graph, used by both surfaces (the composer's 图谱 overlay in `git-ui.ts` and
 * the workbench Git page's 历史 tab). `layoutGraph` takes a topo-ordered
 * commit page (newest first, each with parent shas) and assigns every commit a
 * swim lane plus the per-row line segments `graphSvg` draws: verticals for
 * lanes passing through, and connectors where a branch merges into or forks
 * out of a row's commit.
 *
 * Classic incremental algorithm: `lanes[i]` holds the sha that lane is waiting
 * to see next. A commit lands on the first lane expecting it (or a free lane),
 * extra expecting lanes collapse into it (merge edges downward into the dot),
 * and its parents re-seed lanes (first parent keeps the commit's own lane;
 * each further parent joins the lane already waiting for it or opens a new
 * one — the fork edges out of the dot).
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/git-graph
 */

/** The commit fields the layout consumes (matches the git route's log op). */
export interface GraphCommit {
  sha: string
  parents: string[]
}

/** One connector segment at a row: a line from `from`'s lane into/out of the commit dot. */
export interface GraphLink {
  /** lane the segment starts on (at the row's top edge). */
  fromLane: number
  /** lane the segment ends on (at the row's bottom edge). */
  toLane: number
  /** color-stable lane index for the segment. */
  colorLane: number
}

/** Layout of one commit row. */
export interface GraphRow {
  /** lane carrying this row's commit dot. */
  lane: number
  /** lanes with a straight vertical passing through this row (excluding the dot lane's own continuation). */
  through: number[]
  /** segments entering the dot from the row's top edge (children/merged lanes). */
  into: GraphLink[]
  /** segments leaving the dot to the row's bottom edge (parents). */
  outof: GraphLink[]
}

/** The finished layout: one row per commit plus the widest lane count (for viewport width). */
export interface GraphLayout {
  rows: GraphRow[]
  laneCount: number
}

/**
 * Assign lanes to a topo-ordered commit list (newest first).
 * @param commits - one loaded page run (recompute over the full loaded array when paging).
 * @returns per-row lane geometry for the SVG renderer.
 */
export function layoutGraph(commits: readonly GraphCommit[]): GraphLayout {
  /** sha each lane expects next; null = free. */
  const lanes: (string | null)[] = []
  let laneCount = 0
  const rows: GraphRow[] = []

  const firstFree = (): number => {
    const i = lanes.indexOf(null)
    if (i >= 0) return i
    lanes.push(null)
    return lanes.length - 1
  }

  // Branch lanes prefer to grow to the RIGHT of the commit that forks them
  // (a left slot drags the branch edge across the lanes in between); a left
  // slot is reused only when nothing right is free, before widening the graph.
  const firstFreeRight = (from: number): number => {
    for (let i = from + 1; i < lanes.length; i++) if (lanes[i] === null) return i
    const left = lanes.indexOf(null)
    if (left >= 0) return left
    lanes.push(null)
    return lanes.length - 1
  }

  for (const commit of commits) {
    // Lanes waiting for this commit (its children's parent edges).
    const hits: number[] = []
    for (let i = 0; i < lanes.length; i++) if (lanes[i] === commit.sha) hits.push(i)
    const lane = hits.length > 0 ? hits[0] : firstFree()

    const into: GraphLink[] = []
    for (const h of hits) {
      into.push({ fromLane: h, toLane: lane, colorLane: h })
      lanes[h] = null
    }

    // Verticals: every other occupied lane passes straight through this row.
    const through: number[] = []
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] !== null && i !== lane) through.push(i)
    }

    const outof: GraphLink[] = []
    const [first, ...rest] = commit.parents
    if (first !== undefined) {
      // First parent ALWAYS continues straight in the commit's own lane, even
      // when another lane expects the same parent: the two lines then converge
      // at the parent's row (a fork drawn at the fork point). Bending this
      // line into the other lane here instead would make the trunk hop
      // sideways at every merge — the unreadable weave.
      lanes[lane] = first
      outof.push({ fromLane: lane, toLane: lane, colorLane: lane })
      for (const parent of rest) {
        const already = lanes.indexOf(parent)
        if (already >= 0) {
          outof.push({ fromLane: lane, toLane: already, colorLane: already })
        } else {
          const free = firstFreeRight(lane)
          lanes[free] = parent
          outof.push({ fromLane: lane, toLane: free, colorLane: free })
        }
      }
    } else {
      // Root commit: its lane simply ends.
      lanes[lane] = null
    }

    rows.push({ lane, through, into, outof })
    if (lanes.length > laneCount) laneCount = lanes.length
  }

  return { rows, laneCount: Math.max(laneCount, 1) }
}

// --- shared rendering primitives ---

/** px per lane column. */
const LANE_W = 10
/** Lanes beyond this clamp to the last column (keeps ancient wide history readable). */
const MAX_LANES = 20
/** Lanes from this index on render faded, so deep parallel history stops dominating the left edge. */
const FADE_LANE = 12
/** The trunk's fixed color (matches the brand blue of the HEAD badge). */
const TRUNK_COLOR = '#3b6ad4'
/** Side-branch palette (warm/muted, distinct from the trunk blue). */
const LANE_COLORS = ['#f28e2b', '#59a14f', '#e15759', '#b07aa1', '#76b7b2', '#c9a227', '#9c755f']

const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * Render the WHOLE loaded graph as one continuous SVG column (height =
 * rows × `rowH`, so the caller's row height keeps dots and rows aligned). A
 * single surface keeps every lane an unbroken line — per-row cells leave
 * hairline seams at row boundaries.
 * @param layout - lane geometry from {@link layoutGraph}.
 * @param rowH - the caller's own commit-row height in px.
 */
export function graphSvg(layout: GraphLayout, rowH: number): SVGSVGElement {
  const laneCount = Math.min(layout.laneCount, MAX_LANES)
  const width = laneCount * LANE_W + 8
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(layout.rows.length * rowH))
  const x = (lane: number): number => (Math.min(lane, MAX_LANES - 1) + 0.5) * LANE_W + 2
  // The trunk (the lane carrying the most commits) is always brand blue; each
  // side line gets one warm color — color = which line, blue = the main line.
  const dotsPerLane = new Map<number, number>()
  for (const row of layout.rows) dotsPerLane.set(row.lane, (dotsPerLane.get(row.lane) ?? 0) + 1)
  let trunkLane = 0
  let best = -1
  for (const [lane, count] of dotsPerLane) if (count > best) { best = count; trunkLane = lane }
  const color = (lane: number): string => (lane === trunkLane ? TRUNK_COLOR : LANE_COLORS[lane % LANE_COLORS.length])
  const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, faded: boolean): void => {
    const p = document.createElementNS(SVG_NS, 'path')
    p.setAttribute('d', x1 === x2
      ? `M${String(x1)} ${String(y1)} L${String(x2)} ${String(y2)}`
      : `M${String(x1)} ${String(y1)} C${String(x1)} ${String((y1 + y2) / 2)} ${String(x2)} ${String((y1 + y2) / 2)} ${String(x2)} ${String(y2)}`)
    p.setAttribute('stroke', stroke)
    p.setAttribute('stroke-width', '1.8')
    p.setAttribute('fill', 'none')
    // Deep lanes fade so ancient parallel history stops dominating the left edge.
    if (faded) p.setAttribute('stroke-opacity', '0.32')
    svg.append(p)
  }
  layout.rows.forEach((row, i) => {
    const top = i * rowH
    const mid = top + rowH / 2
    for (const lane of row.through) line(x(lane), top, x(lane), top + rowH, color(lane), lane >= FADE_LANE)
    for (const seg of row.into) line(x(seg.fromLane), top, x(seg.toLane), mid, color(seg.colorLane), Math.min(seg.fromLane, seg.toLane) >= FADE_LANE)
    for (const seg of row.outof) line(x(seg.fromLane), mid, x(seg.toLane), top + rowH, color(seg.colorLane), Math.min(seg.fromLane, seg.toLane) >= FADE_LANE)
  })
  layout.rows.forEach((row, i) => {
    const dot = document.createElementNS(SVG_NS, 'circle')
    dot.setAttribute('cx', String(x(row.lane)))
    dot.setAttribute('cy', String(i * rowH + rowH / 2))
    dot.setAttribute('r', '3.4')
    dot.setAttribute('fill', color(row.lane))
    svg.append(dot)
  })
  return svg
}

/** Badge kind for a decoration ref. */
export function badgeKind(ref: string): 'head' | 'tag' | 'branch' {
  if (ref.includes('HEAD')) return 'head'
  if (ref.startsWith('tag: ')) return 'tag'
  return 'branch'
}

/** Compact relative stamp for one commit row (falls back to a date beyond a month). */
export function timeAgo(unix: number): string {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - unix))
  if (s < 3600) return `${String(Math.max(1, Math.floor(s / 60)))} 分钟前`
  if (s < 86400) return `${String(Math.floor(s / 3600))} 小时前`
  if (s < 86400 * 30) return `${String(Math.floor(s / 86400))} 天前`
  const d = new Date(unix * 1000)
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
