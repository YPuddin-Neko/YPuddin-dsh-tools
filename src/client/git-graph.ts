/**
 * Git 图谱 — pure lane layout for the commit graph. Takes a topo-ordered
 * commit page (newest first, each with parent shas) and assigns every commit a
 * swim lane plus the per-row line segments the SVG renderer draws: verticals
 * for lanes passing through, and connectors where a branch merges into or
 * forks out of a row's commit. No DOM here — testable in plain Node.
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
