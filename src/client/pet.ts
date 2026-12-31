/**
 * 宠物 — a desk-pet widget that mirrors the current conversation's live state
 * with different expressions. Pure DOM (no react-dom), draggable, position
 * persisted locally. Emoji placeholders render every state until real art is
 * dropped in (the face layer is one element — swapping it for `<img>` sprites
 * later touches nothing else).
 *
 * State sources (all plain getSnapshot/subscribe stores, no React):
 *  - `sessions.list` — which session is current;
 *  - `sessions.binding(current).session` — the session face: `running`,
 *    `lastAgentError`;
 *  - `ActivityFeed`(activity.ts)— thinking vs answering、tool name → action
 *    bucket、approval/question waits。与主题轮次状态条共用当前轮的聊天节点。
 *  - `session.projections.faceOf('contextPressure')` — context percent;
 *  - `connection.hostDescription` — undefined ⟺ host disconnected.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/pet
 */

import type { RemoteAccessStore } from './store.ts'
import { ActivityFeed, type ActivitySources, type Obs } from './activity.ts'

/** The session-face fields the pet reads itself (structural, host-version tolerant). */
interface SnapLike {
  running?: boolean
  lastAgentError?: string | null
}

/** The session face: the snapshot store plus the projections registry. */
interface SessionFaceLike extends Obs<SnapLike> {
  projections?: { faceOf(key: string): Obs<unknown> | undefined }
}

/** What the pet needs from the client services (all optional — absent = feature degrades). */
export interface PetSources extends ActivitySources {
  sessions?: ActivitySources['sessions'] & {
    binding?(id: string): { session?: SessionFaceLike } | undefined
  }
  connection?: { hostDescription?: Obs<unknown> }
}

/** Every pet state; asset files are named after these. */
type PetState =
  | 'idle' | 'thinking' | 'answering'
  | 'tool-read' | 'tool-edit' | 'tool-run' | 'tool-web' | 'tool-agent' | 'tool'
  | 'waiting' | 'happy' | 'error' | 'sleeping' | 'faint' | 'full'

/** Placeholder faces until real art lands. */
const FACES: Record<PetState, string> = {
  'idle': '🐱',
  'thinking': '🤔',
  'answering': '✍️',
  'tool-read': '🔍',
  'tool-edit': '📝',
  'tool-run': '⚙️',
  'tool-web': '🌐',
  'tool-agent': '📣',
  'tool': '🔧',
  'waiting': '🙋',
  'happy': '🎉',
  'error': '😿',
  'sleeping': '😴',
  'faint': '😵',
  'full': '🤢',
}

/** Bubble label per state. */
const LABELS: Record<PetState, string> = {
  'idle': '待机中',
  'thinking': '思考中……',
  'answering': '正在回复',
  'tool-read': '在找文件 / 读文件',
  'tool-edit': '在改文件',
  'tool-run': '在跑命令',
  'tool-web': '在上网查资料',
  'tool-agent': '在指挥子代理',
  'tool': '在干活',
  'waiting': '等你拍板!',
  'happy': '搞定啦',
  'error': '出错了……',
  'sleeping': '睡着了 zzz',
  'faint': '连不上主机了',
  'full': '上下文快吃撑了',
}

/** Working states animate with a bob. */
const WORKING = new Set<PetState>(['thinking', 'answering', 'tool-read', 'tool-edit', 'tool-run', 'tool-web', 'tool-agent', 'tool'])

/** Asset route (host serves `<profile>/pet-assets/<name>`; 404s fall back to emoji). */
const ASSET_ROUTE = '/ypuddin/pet-asset?name='
/** Manifest endpoint: VPet-style scan of state folders → frame lists. */
const MANIFEST_ROUTE = '/ypuddin/pet-asset?manifest=1'

/** One sequence state's phases (frame paths relative to the asset root). */
interface SeqPhases { start: string[]; loop: string[]; end: string[] }

/** The bust eye rig (v1 circle-avatar fallback; coords in `size`-space). */
interface PetRig {
  size: number
  maxShift: number
  eyes: { x: number; y: number; w: number; h: number }[]
}

/** The full-body rig: tail pivot for the wag, blink overlay box, iris boxes (coords in w×h-space). */
interface PetRig2 {
  v: 2
  w: number
  h: number
  maxShift: number
  pivot: { x: number; y: number }
  blink: { x: number; y: number; w: number; h: number }
  eyes: { x: number; y: number; w: number; h: number }[]
}

const STYLE_ID = 'ypuddin-pet-style'
/** localStorage key for the dragged position. */
export const PET_POS_KEY = 'ypuddin-pet-pos'
const POS_KEY = PET_POS_KEY
/** Last reply actions (32px) and their gap to the sticky composer (16px). */
const REPLY_ACTIONS_HEIGHT = 48
/** Window event the settings page fires to snap the pet back to its default corner. */
export const PET_RESET_EVENT = 'yp-pet-reset'
/** Idle this long → sleeping. */
const SLEEP_AFTER_MS = 5 * 60_000
/** Celebrate this long after a run finishes. */
const HAPPY_MS = 2_500

/** Show the error face this long after a new agent error. */
const ERROR_MS = 8_000
/** Context percent that flips the idle face to "full". */
const FULL_AT = 85

const PET_CSS = `
.yp-pet {
  position: fixed; z-index: 60; width: 72px; height: 72px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  background: var(--dsw-alias-bg-base, #fff); box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22));
  box-shadow: 0 6px 24px rgba(0,0,0,.14);
  cursor: grab; user-select: none; touch-action: none;
}
.yp-pet:active { cursor: grabbing; }
.yp-pet.yp-pet-art { width: 92px; height: 92px; }
.yp-pet.yp-pet-body {
  width: auto; height: auto; border-radius: 0;
  background: transparent; border: none; box-shadow: none;
}
.yp-pet-stage { position: relative; pointer-events: none; }
.yp-pet-stage img { position: absolute; user-select: none; -webkit-user-drag: none; }
.yp-pet-layer { left: 0; top: 0; width: 100%; height: 100%; }
.yp-pet-seq { object-fit: contain; }
.yp-pet-tail { animation: yp-pet-wag 2.6s ease-in-out infinite; }
.yp-pet[data-anim="work"] .yp-pet-tail { animation-duration: 1.2s; }
.yp-pet[data-state="sleeping"] .yp-pet-stage { filter: saturate(.85) brightness(.92); }
.yp-pet[data-state="faint"] .yp-pet-stage { filter: grayscale(.8) brightness(.9); }
@keyframes yp-pet-wag { 0%, 100% { transform: rotate(-13deg) } 50% { transform: rotate(15deg) } }
.yp-pet-face { font-size: 36px; line-height: 1; pointer-events: none; }
.yp-pet-rig {
  position: absolute; inset: 2px; border-radius: 50%; overflow: hidden;
  pointer-events: none; display: none;
  animation: yp-pet-breathe 3.6s ease-in-out infinite; transform-origin: 50% 92%;
}
.yp-pet-rig img { position: absolute; display: block; }
.yp-pet-rig .yp-pet-flat { left: 0; top: 0; width: 100%; height: 100%; }
@keyframes yp-pet-breathe { 0%, 100% { transform: scale(1) } 50% { transform: scale(1.015) } }
.yp-pet[data-anim="work"] .yp-pet-face { animation: yp-pet-bob .9s ease-in-out infinite; }
.yp-pet[data-anim="happy"] .yp-pet-face { animation: yp-pet-jump .5s ease-in-out 4; }
.yp-pet[data-anim="waiting"] .yp-pet-face { animation: yp-pet-wave 1.1s ease-in-out infinite; }
@keyframes yp-pet-bob { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-5px) } }
@keyframes yp-pet-jump { 0%,100% { transform: translateY(0) scale(1) } 50% { transform: translateY(-10px) scale(1.08) } }
@keyframes yp-pet-wave { 0%,100% { transform: rotate(-8deg) } 50% { transform: rotate(10deg) } }
`

/** Inject the pet stylesheet once; returns the remover. */
function ensurePetStyles(): () => void {
  document.getElementById(STYLE_ID)?.remove()
  const node = document.createElement('style')
  node.id = STYLE_ID
  node.textContent = PET_CSS
  document.head.append(node)
  return () => { if (node.isConnected) node.remove() }
}

/** The pet widget: a draggable full-body sprite driven by the state machine (art tells the state — no badge, no bubble). */
class PetWidget {
  private readonly root: HTMLElement
  private readonly face: HTMLElement
  private readonly unsubs: (() => void)[] = []
  private faceUnsub: (() => void) | undefined
  private ctxUnsub: (() => void) | undefined
  private session: SessionFaceLike | undefined
  private boundSession = ''
  private ctxPercent: number | undefined
  private readonly tick: number
  private readonly bornAt = Date.now()
  private lastActivity = Date.now()
  private happyUntil = 0
  private errorUntil = 0
  private prevRunning = false
  private prevError: string | null = null
  private state: PetState = 'idle'
  private disposed = false
  /** Last mouse position, consumed by the rAF-throttled idle gaze. */
  private mouseX = 0
  private mouseY = 0
  private gazeRaf = 0
  private positioned = false
  private dragging = false
  private layoutRaf = 0
  private readonly onMouse: (e: MouseEvent) => void
  private onReset: (() => void) | undefined
  /** Layered idle art (loaded from the asset route; absent = emoji mode). */
  private rig: PetRig | undefined
  private rigEl: HTMLElement | undefined
  private irisEls: HTMLElement[] = []
  /** Full-body rig (preferred over the bust rig when present). */
  private rig2: PetRig2 | undefined
  private blinkEl: HTMLElement | undefined
  private blinkTimer = 0
  /** VPet-style frame sequences (highest-priority display mode). */
  private seq: Map<string, SeqPhases> | undefined
  private seqImg: HTMLImageElement | undefined
  private seqFps = 8
  private seqTimer = 0
  private readonly upcoming = new Map<string, HTMLImageElement>()
  /** What is playing right now. */
  private playing: { state: string; phase: 'start' | 'loop' | 'end'; idx: number } | undefined
  /** Folder the state machine wants next (switched at frame boundaries). */
  private desiredSeq = 'idle'
  /** One-shot reaction (摸头) overriding the desired state until its cycle ends. */
  private transientSeq: string | undefined
  private seqAspect = 0.625
  /** Shared "what is the model doing" feed (tool bucket / thinking / answering / waits). */
  private readonly feed: ActivityFeed
  /** Per-folder loop position, so re-entering a state resumes instead of resetting. */
  private readonly loopPos = new Map<string, number>()

  constructor(private readonly store: RemoteAccessStore, private readonly sources: PetSources) {
    this.face = document.createElement('span')
    this.face.className = 'yp-pet-face'
    this.root = document.createElement('div')
    this.root.className = 'yp-pet'
    this.root.append(this.face)
    document.body.append(this.root)
    this.restorePosition()
    this.installDrag()
    const scheduleLayout = (): void => {
      if (this.layoutRaf !== 0 || this.disposed) return
      this.layoutRaf = requestAnimationFrame(() => {
        this.layoutRaf = 0
        const next = this.mainComposerCard()
        if (next !== composer) {
          if (composer !== null) resize.unobserve(composer)
          composer = next
          if (composer !== null) resize.observe(composer)
        }
        this.applyConfig()
      })
    }
    let composer: HTMLElement | null = null
    const resize = new ResizeObserver(scheduleLayout)
    resize.observe(this.root)
    resize.observe(document.documentElement)
    const mutations = new MutationObserver(scheduleLayout)
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'data-open', 'data-sidebar-right-open', 'data-sidebar-right-panel'],
    })
    window.addEventListener('resize', scheduleLayout)
    this.unsubs.push(() => { resize.disconnect(); mutations.disconnect(); window.removeEventListener('resize', scheduleLayout) })
    const list = sources.sessions?.list
    if (list !== undefined) this.unsubs.push(list.subscribe(() => { this.update() }))
    this.feed = new ActivityFeed(sources)
    this.unsubs.push(this.feed.subscribe(() => { this.update() }))
    const host = sources.connection?.hostDescription
    if (host !== undefined) this.unsubs.push(host.subscribe(() => { this.update() }))
    // Periodic tick drives the sleep/happy/error timers even without events.
    this.tick = window.setInterval(() => { this.update() }, 5_000)
    // Idle gaze: the face leans a few px toward the cursor (rAF-throttled).
    // Working states own the transform via their CSS animations, so the gaze
    // only ever writes while idle and clears itself on leave.
    this.onMouse = (e: MouseEvent): void => {
      if (this.seq !== undefined || this.dragging) return
      this.mouseX = e.clientX
      this.mouseY = e.clientY
      if (this.gazeRaf !== 0) return
      this.gazeRaf = requestAnimationFrame(() => {
        this.gazeRaf = 0
        if (this.disposed || this.dragging) return
        // Full-body: eyes track in every awake state; sleeping/fainted eyes rest.
        const awake = this.rig2 !== undefined
          ? this.state !== 'sleeping' && this.state !== 'faint'
          : this.state === 'idle' || this.state === 'full'
        if (!awake) {
          if (this.face.style.transform !== '') this.face.style.transform = ''
          for (const iris of this.irisEls) iris.style.transform = ''
          return
        }
        const rect = this.root.getBoundingClientRect()
        const dx = this.mouseX - (rect.left + rect.width / 2)
        const dy = this.mouseY - (rect.top + rect.height * 0.2)
        const len = Math.hypot(dx, dy)
        if (this.rig2 !== undefined) {
          const reach = this.rig2.maxShift / this.rig2.h * rect.height
          const x = len > 0 ? dx / len * Math.min(reach, len / 30) : 0
          const y = len > 0 ? dy / len * Math.min(reach, len / 30) : 0
          const t = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)`
          for (const iris of this.irisEls) iris.style.transform = t
          return
        }
        if (this.rig !== undefined && this.rigEl?.style.display === 'block') {
          // Real pupil tracking: shift the iris layers inside their sockets.
          const reach = this.rig.maxShift / this.rig.size * rect.width
          const x = len > 0 ? dx / len * Math.min(reach, len / 30) : 0
          const y = len > 0 ? dy / len * Math.min(reach, len / 30) : 0
          const t = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)`
          for (const iris of this.irisEls) iris.style.transform = t
          return
        }
        const reach = 4
        const x = len > 0 ? dx / len * Math.min(reach, len / 40) : 0
        const y = len > 0 ? dy / len * Math.min(reach, len / 40) : 0
        this.face.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`
      })
    }
    document.addEventListener('mousemove', this.onMouse, { passive: true })
    this.onReset = (): void => {
      try { localStorage.removeItem(POS_KEY) } catch { /* nothing to clear */ }
      this.root.style.left = ''
      this.root.style.top = ''
      this.restorePosition()
      this.applyConfig()
    }
    window.addEventListener(PET_RESET_EVENT, this.onReset)
    this.unsubs.push(store.subscribe(() => { this.applyConfig(); this.render() }))
    void this.loadRig()
    this.applyConfig()
    this.update()
  }

  /** Current pet config with defaults (host may predate a field). Blink/wag/gaze are character behavior, not config. */
  private cfg(): { size: number; opacity: number } {
    const v = this.store.getSnapshot().value
    return {
      size: typeof v?.petSize === 'number' ? v.petSize : 320,
      opacity: typeof v?.petOpacity === 'number' ? v.petOpacity : 100,
    }
  }

  /** Apply size/opacity/wag to the DOM (live, no remount). */
  private applyConfig(): void {
    const c = this.cfg()
    const composer = this.composerBounds()
    const aspect = this.rig2 !== undefined ? this.rig2.w / this.rig2.h : this.seqAspect
    const available = composer !== undefined && composer.top > 84 ? composer.top - 84 : window.innerHeight - 84
    const size = Math.min(c.size, available, (window.innerWidth - 32) / aspect,
      window.innerWidth < 640 ? window.innerHeight * 0.25 : c.size)
    this.root.style.opacity = String(c.opacity / 100)
    if (this.seq !== undefined && this.rigEl !== undefined) {
      this.rigEl.style.height = `${String(size)}px`
      this.rigEl.style.width = `${String(Math.round(size * this.seqAspect))}px`
    } else if (this.rig2 !== undefined && this.rigEl !== undefined) {
      this.rigEl.style.height = `${String(size)}px`
      this.rigEl.style.width = `${String(Math.round(size * aspect))}px`
    }
    this.keepClearOfComposer(composer)
  }

  private mainComposerCard(): HTMLElement | null {
    for (const el of document.querySelectorAll<HTMLElement>('[data-composer-card]')) {
      if (el.offsetParent !== null && el.closest('[data-sidebar-right-session], [data-sidebar-chat]') === null) return el
    }
    return null
  }

  private composerBounds(): { top: number; bottom: number; left: number; right: number } | undefined {
    const card = this.mainComposerCard()
    if (card === null) return undefined
    const bounds = card.getBoundingClientRect()
    // RC2 measures the entire sticky input stack. Keep its last reply actions clear too.
    const seat = card.closest('[data-composer-seat]')
    const top = seat === null ? bounds.top : seat.getBoundingClientRect().top - (card.dataset.composerSession ? REPLY_ACTIONS_HEIGHT : 0)
    return { top, bottom: bounds.bottom, left: bounds.left, right: bounds.right }
  }

  private defaultRightLimit(): number {
    let limit = window.innerWidth
    for (const rightbar of document.querySelectorAll<HTMLElement>('[data-sidebar-right-panel][data-sidebar-right-open]')) {
      if (rightbar.closest('[hidden]') !== null || rightbar.getAttribute('data-sidebar-right-panel') === 'fullscreen') continue
      const r = rightbar.getBoundingClientRect()
      if (r.width > 0 && r.left > 0) limit = Math.min(limit, Math.floor(r.left))
    }
    const wb = document.querySelector<HTMLElement>('.yp-wb[data-open="true"]')
    if (wb !== null) {
      const r = wb.getBoundingClientRect()
      if (r.width > 0 && r.left > 0) limit = Math.min(limit, Math.floor(r.left))
    }
    return limit
  }

  private chromeTop(): number {
    const raw = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dsh-frame-chrome-top'))
    return Number.isFinite(raw) && raw > 0 ? raw : 0
  }

  /** Fit restored positions to the real artwork bounds and keep the composer usable. */
  private keepClearOfComposer(composer = this.composerBounds()): void {
    if (this.dragging) return
    const minTop = this.chromeTop() + 8
    const rect = this.root.getBoundingClientRect()
    const rightLimit = this.positioned ? window.innerWidth : Math.max(rect.width + 32, this.defaultRightLimit())
    const x = Math.max(8, Math.min(this.positioned ? rect.left : rightLimit - rect.width - 24, window.innerWidth - rect.width - 8))
    let y = Math.max(minTop, Math.min(this.positioned ? rect.top : window.innerHeight - rect.height - 110, window.innerHeight - rect.height - 8))
    if (composer !== undefined && x < composer.right && x + rect.width > composer.left
      && y < composer.bottom && y + rect.height > composer.top) y = Math.max(minTop, composer.top - rect.height - 12)
    this.root.style.left = `${String(x)}px`
    this.root.style.top = `${String(y)}px`
    this.root.style.right = 'auto'
    this.root.style.bottom = 'auto'
  }

  /** Display mode ladder: frame sequences → full-body rig → bust rig → emoji. */
  private async loadRig(): Promise<void> {
    if (await this.loadSequence()) return
    if (await this.loadBodyRig()) return
    await this.loadBustRig()
  }

  /** VPet-style sequence mode: needs at least an `idle` folder with loop frames. */
  private async loadSequence(): Promise<boolean> {
    try {
      const res = await fetch(MANIFEST_ROUTE)
      if (!res.ok) return false
      const data = await res.json() as { fps?: number; states?: Record<string, Partial<SeqPhases>> }
      const map = new Map<string, SeqPhases>()
      for (const [state, v] of Object.entries(data.states ?? {})) {
        const phases: SeqPhases = { start: v.start ?? [], loop: v.loop ?? [], end: v.end ?? [] }
        if (phases.start.length + phases.loop.length + phases.end.length > 0) map.set(state, phases)
      }
      const idle = map.get('idle')
      if (this.disposed || idle === undefined || idle.loop.length === 0) return false
      this.seq = map
      this.seqFps = typeof data.fps === 'number' ? Math.min(30, Math.max(2, data.fps)) : 8
      const stage = document.createElement('div')
      stage.className = 'yp-pet-stage'
      const img = document.createElement('img')
      img.className = 'yp-pet-layer yp-pet-seq'
      img.draggable = false
      img.addEventListener('load', () => {
        if (img.naturalWidth === 0 || img.naturalHeight === 0) return
        const aspect = img.naturalWidth / img.naturalHeight
        if (aspect === this.seqAspect) return
        this.seqAspect = aspect
        this.applyConfig()
      })
      stage.append(img)
      this.seqImg = img
      this.rigEl = stage
      this.root.insertBefore(stage, this.face)
      this.root.classList.add('yp-pet-body')
      this.applyConfig()
      this.playing = { state: 'idle', phase: idle.start.length > 0 ? 'start' : 'loop', idx: -1 }
      this.seqTick()
      this.render()
      return true
    } catch {
      return false
    }
  }

  /** Map a pet state onto the best existing sequence folder (tool-* and answering → tool → idle). */
  private seqFolderFor(state: PetState): string {
    if (this.seq === undefined) return 'idle'
    if (this.seq.has(state)) return state
    // Typing out the reply is desk work too — reuse the tool art unless a
    // dedicated answering folder exists.
    if ((state.startsWith('tool-') || state === 'answering') && this.seq.has('tool')) return 'tool'
    return 'idle'
  }

  /**
   * Advance one frame. VPet grammar: `start` plays once, `loop` repeats,
   * `end` plays once on the way out; the desired state is re-checked at every
   * frame boundary so switches feel snappy but never tear a frame.
   */
  private seqTick(): void {
    if (this.disposed || this.seq === undefined || this.seqImg === undefined) return
    let p = this.playing
    if (p === undefined) return
    const target = this.transientSeq ?? this.desiredSeq
    let frames = (this.seq.get(p.state) ?? { start: [], loop: [], end: [] })[p.phase]
    p.idx++
    if (p.phase === 'loop' && target !== p.state && p.idx < frames.length && frames.length > 0) {
      // Leaving mid-pass: jump to the exit phase at this frame boundary — a
      // 5-second loop must not delay a state switch until the pass ends.
      // (A transient playing its own folder has target === state, so one-shot
      // reactions still finish their full pass before clearing.)
      p.phase = 'end'
      p.idx = 0
      frames = (this.seq.get(p.state) ?? { start: [], loop: [], end: [] }).end
      if (frames.length === 0) p.idx = -1
    } else if (p.idx >= frames.length || frames.length === 0) {
      if (p.phase === 'start') {
        p.phase = 'loop'
        p.idx = 0
      } else if (p.phase === 'loop') {
        if (target !== p.state || (this.transientSeq !== undefined && this.transientSeq === p.state)) {
          // Leaving (or a one-shot reaction finished its single loop pass).
          if (this.transientSeq === p.state) this.transientSeq = undefined
          p.phase = 'end'
          p.idx = 0
        } else {
          p.idx = 0
        }
      } else {
        // end finished → enter the target state. A folder without a start
        // phase RESUMES its loop where it last left off — rapid tool↔thinking
        // alternation must not reset the desk animation to frame 0 every call.
        // (A start phase is a deliberate performance and still replays.)
        const next = this.transientSeq ?? this.desiredSeq
        const np = this.seq.get(next) ?? { start: [], loop: [], end: [] }
        const resume = np.start.length > 0 ? 0 : Math.min(this.loopPos.get(next) ?? 0, Math.max(0, np.loop.length - 1))
        p = { state: next, phase: np.start.length > 0 ? 'start' : 'loop', idx: np.start.length > 0 ? 0 : resume }
        this.playing = p
      }
      frames = (this.seq.get(p.state) ?? { start: [], loop: [], end: [] })[p.phase]
      if (frames.length === 0 && p.phase !== 'end') {
        // A state with no art in this phase: hop to its exit handling next tick.
        p.phase = 'end'
        p.idx = -1
      }
    }
    if (p.phase === 'loop' && p.idx >= 0) this.loopPos.set(p.state, p.idx)
    const frame = frames[Math.min(Math.max(0, p.idx), Math.max(0, frames.length - 1))]
    if (frame !== undefined) {
      const encoded = encodeURIComponent(frame)
      if (!this.seqImg.src.endsWith(encoded)) this.seqImg.src = ASSET_ROUTE + encoded
      // Preload only the next six frames so other states do not delay theme artwork.
      const next = frames.slice(p.idx + 1, p.idx + 7)
      if (next.length < 6 && p.phase !== 'end') {
        next.push(...this.seq.get(p.state)!.loop.slice(0, 6 - next.length))
      }
      for (const file of this.upcoming.keys()) {
        if (!next.includes(file)) this.upcoming.delete(file)
      }
      for (const file of next) {
        if (this.upcoming.has(file)) continue
        const img = new Image()
        img.fetchPriority = 'low'
        img.src = ASSET_ROUTE + encodeURIComponent(file)
        this.upcoming.set(file, img)
      }
    }
    this.seqTimer = window.setTimeout(() => { this.seqTick() }, Math.round(1000 / this.seqFps))
  }

  /** Full-body mode: tail-wag layer + iris gaze + real blink overlay. */
  private async loadBodyRig(): Promise<boolean> {
    try {
      const res = await fetch(`${ASSET_ROUTE}rig2.json`)
      if (!res.ok) return false
      const rig = await res.json() as PetRig2
      if (this.disposed || rig.v !== 2 || !Array.isArray(rig.eyes) || rig.w <= 0 || rig.h <= 0) return false
      const size = this.cfg().size
      const stage = document.createElement('div')
      stage.className = 'yp-pet-stage'
      stage.style.width = `${String(Math.round(size * rig.w / rig.h))}px`
      stage.style.height = `${String(size)}px`
      const layer = (name: string, cls: string): HTMLImageElement => {
        const img = document.createElement('img')
        img.src = `${ASSET_ROUTE}${name}`
        img.className = cls
        img.draggable = false
        stage.append(img)
        return img
      }
      const place = (img: HTMLImageElement, b: { x: number; y: number; w: number; h: number }): void => {
        img.style.left = `${String(b.x / rig.w * 100)}%`
        img.style.top = `${String(b.y / rig.h * 100)}%`
        img.style.width = `${String(b.w / rig.w * 100)}%`
        img.style.height = `${String(b.h / rig.h * 100)}%`
      }
      const tail = layer('idle2-tail.png', 'yp-pet-layer yp-pet-tail')
      tail.style.transformOrigin = `${String(rig.pivot.x / rig.w * 100)}% ${String(rig.pivot.y / rig.h * 100)}%`
      layer('idle2-body.png', 'yp-pet-layer')
      this.irisEls = rig.eyes.map((e, i) => {
        const img = layer(`idle2-iris-${String(i)}.png`, '')
        place(img, e)
        return img
      })
      layer('idle2-front.png', 'yp-pet-layer')
      const blink = layer('idle2-blink.png', '')
      place(blink, rig.blink)
      blink.style.display = 'none'
      this.blinkEl = blink
      this.rig2 = rig
      this.rigEl = stage
      this.root.insertBefore(stage, this.face)
      this.root.classList.add('yp-pet-body')
      this.scheduleBlink()
      this.render()
      return true
    } catch {
      return false
    }
  }

  /** Random natural blink loop (held closed while sleeping/fainted — render() owns that). */
  private scheduleBlink(): void {
    if (this.disposed || this.blinkEl === undefined) return
    this.blinkTimer = window.setTimeout(() => {
      const holding = this.state === 'sleeping' || this.state === 'faint'
      if (!holding && this.blinkEl !== undefined && this.rigEl?.style.display !== 'none') {
        this.blinkEl.style.display = 'block'
        window.setTimeout(() => {
          if (!this.disposed && this.state !== 'sleeping' && this.state !== 'faint' && this.blinkEl !== undefined) {
            this.blinkEl.style.display = 'none'
          }
        }, 130)
      }
      this.scheduleBlink()
    }, 2800 + Math.random() * 3600)
  }

  /** Bust circle-avatar mode (v1 fallback). */
  private async loadBustRig(): Promise<void> {
    try {
      const res = await fetch(`${ASSET_ROUTE}rig.json`)
      if (!res.ok) return
      const rig = await res.json() as PetRig
      if (this.disposed || !Array.isArray(rig.eyes) || rig.size <= 0) return
      const container = document.createElement('div')
      container.className = 'yp-pet-rig'
      const layer = (name: string, cls: string): HTMLImageElement => {
        const img = document.createElement('img')
        img.src = `${ASSET_ROUTE}${name}`
        img.className = cls
        img.draggable = false
        container.append(img)
        return img
      }
      layer('idle-back.png', 'yp-pet-flat')
      this.irisEls = rig.eyes.map((e, i) => {
        const img = layer(`idle-iris-${String(i)}.png`, '')
        img.style.left = `${String(e.x / rig.size * 100)}%`
        img.style.top = `${String(e.y / rig.size * 100)}%`
        img.style.width = `${String(e.w / rig.size * 100)}%`
        img.style.height = `${String(e.h / rig.size * 100)}%`
        return img
      })
      layer('idle-front.png', 'yp-pet-flat')
      this.rig = rig
      this.rigEl = container
      this.root.insertBefore(container, this.face)
      this.root.classList.add('yp-pet-art')
      this.render()
    } catch { /* asset route absent (old host) or bad rig: emoji mode stays */ }
  }

  /** Re-resolve the current session's face when the selection changes. */
  private rebind(): void {
    const current = this.sources.sessions?.list?.getSnapshot().current
      ?? this.sources.currentBinding?.getSnapshot().key
      ?? ''
    let nextSession: SessionFaceLike | undefined
    try {
      nextSession = this.sources.sessions?.binding?.(current)?.session
        ?? this.sources.currentBinding?.getSnapshot().hooks?.session
    } catch { /* released binding */ }
    if (current === this.boundSession && nextSession === this.session) return
    this.boundSession = current
    this.faceUnsub?.()
    this.faceUnsub = undefined
    this.ctxUnsub?.()
    this.ctxUnsub = undefined
    this.session = undefined
    this.ctxPercent = undefined
    if (current.length === 0) return
    this.session = nextSession
    if (this.session === undefined) return
    this.faceUnsub = this.session.subscribe(() => { this.update() })
    try {
      const ctx = this.session.projections?.faceOf('contextPressure')
      if (ctx !== undefined) {
        const read = (): void => {
          const value = ctx.getSnapshot() as { projectedTokens?: number; pressureTokens?: number; contextWindow?: number } | undefined
          const used = value?.projectedTokens ?? value?.pressureTokens
          this.ctxPercent = value?.contextWindow !== undefined && value.contextWindow > 0 && used !== undefined
            ? Math.min(100, Math.round(used / value.contextWindow * 100))
            : undefined
        }
        this.ctxUnsub = ctx.subscribe(() => { read(); this.update() })
        read()
      }
    } catch {
      this.ctxPercent = undefined
    }
  }

  /** Recompute the state machine and re-render when it changed. */
  private update(): void {
    if (this.disposed) return
    this.rebind()
    const now = Date.now()
    const snap = this.session?.getSnapshot()
    const running = snap?.running === true
    // Edges first: celebration on finish, grief on a fresh agent error.
    if (this.prevRunning && !running) {
      this.happyUntil = now + HAPPY_MS
      this.lastActivity = now
    }
    if (running) this.lastActivity = now
    this.prevRunning = running
    const agentError = snap?.lastAgentError ?? null
    if (agentError !== null && agentError !== this.prevError) {
      this.errorUntil = now + ERROR_MS
      this.happyUntil = 0
    }
    this.prevError = agentError
    this.state = this.compute(snap, running, now)
    this.render()
    // Timers (happy/error decay) need one follow-up paint shortly after expiry.
    if (this.happyUntil > now || this.errorUntil > now) {
      window.setTimeout(() => { this.update() }, Math.min(this.happyUntil > now ? this.happyUntil - now : Infinity, this.errorUntil > now ? this.errorUntil - now : Infinity) + 50)
    }
  }

  /** The state machine, highest priority first. */
  private compute(snap: SnapLike | undefined, running: boolean, now: number): PetState {
    const host = this.sources.connection?.hostDescription
    // Grace period after mount: hostDescription is also undefined before the
    // first connect, which is not a faint.
    if (host !== undefined && host.getSnapshot() === undefined && now - this.bornAt > 5_000) return 'faint'
    const activity = this.feed.getSnapshot()
    if (activity.waiting) { this.lastActivity = now; return 'waiting' }
    if (this.errorUntil > now) return 'error'
    if (running) return activity.activity ?? 'thinking'
    if (this.happyUntil > now) return 'happy'
    if (this.ctxPercent !== undefined && this.ctxPercent >= FULL_AT) return 'full'
    if (now - this.lastActivity > SLEEP_AFTER_MS) return 'sleeping'
    return 'idle'
  }

  /** Paint the current state: the art carries the expression (no badge, no bubble; hover title only). */
  private render(): void {
    if (this.seq !== undefined || this.rig2 !== undefined) {
      // Full-body mode: she is always on screen; sleeping/fainting dim the art.
      if (this.seq !== undefined) this.desiredSeq = this.seqFolderFor(this.state)
      this.face.style.display = 'none'
      if (this.blinkEl !== undefined) {
        const hold = this.state === 'sleeping' || this.state === 'faint'
        if (hold) this.blinkEl.style.display = 'block'
      }
      if (this.root.getAttribute('data-state') !== this.state) this.root.setAttribute('data-state', this.state)
    } else {
      const useRig = this.rigEl !== undefined && (this.state === 'idle' || this.state === 'full')
      if (this.rigEl !== undefined) this.rigEl.style.display = useRig ? 'block' : 'none'
      this.face.style.display = useRig ? 'none' : ''
    }
    const face = FACES[this.state]
    if (this.face.textContent !== face) this.face.textContent = face
    const anim = WORKING.has(this.state) ? 'work' : this.state === 'happy' ? 'happy' : this.state === 'waiting' ? 'waiting' : ''
    if (this.root.getAttribute('data-anim') !== anim) this.root.setAttribute('data-anim', anim)
    this.root.title = LABELS[this.state]
  }

  /** Restore the saved position (clamped into the viewport) or use the default corner. */
  private restorePosition(): void {
    let pos: { x: number; y: number } | undefined
    try {
      const raw = localStorage.getItem(POS_KEY)
      if (raw !== null) pos = JSON.parse(raw) as { x: number; y: number }
    } catch { /* corrupted position resets to the default corner */ }
    this.positioned = pos !== undefined && Number.isFinite(pos.x) && Number.isFinite(pos.y)
    if (this.positioned && pos !== undefined) {
      this.root.style.left = `${String(Math.min(Math.max(0, pos.x), window.innerWidth - 80))}px`
      this.root.style.top = `${String(Math.min(Math.max(this.chromeTop(), pos.y), window.innerHeight - 80))}px`
    } else {
      this.root.style.right = '24px'
      this.root.style.bottom = '110px'
    }
  }

  /** Pointer drag with click-vs-drag discrimination (4px threshold). */
  private installDrag(): void {
    let startX = 0
    let startY = 0
    let bounds: DOMRect
    let minTop = 0
    let x = 0
    let y = 0
    let frame = 0
    let moved = false
    const paint = (): void => {
      frame = 0
      this.root.style.transform = `translate3d(${x - bounds.left}px, ${y - bounds.top}px, 0)`
    }
    const onMove = (e: PointerEvent): void => {
      if (!this.dragging) return
      const dx = e.clientX - startX
      const dy = e.clientY - startY
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true
      if (!moved) return
      x = Math.min(Math.max(-20, bounds.left + dx), window.innerWidth - Math.max(60, bounds.width * 0.4))
      y = Math.min(Math.max(minTop, bounds.top + dy), window.innerHeight - Math.max(60, bounds.height * 0.4))
      if (frame === 0) frame = requestAnimationFrame(paint)
    }
    const endDrag = (): void => {
      cancelAnimationFrame(frame)
      frame = 0
      this.dragging = false
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerup', onUp)
      document.removeEventListener('pointercancel', onUp)
    }
    const onUp = (): void => {
      endDrag()
      if (moved) {
        // Commit the last move even when release beats the next paint.
        this.positioned = true
        this.root.style.transform = ''
        this.root.style.left = `${x}px`
        this.root.style.top = `${y}px`
      }
      this.keepClearOfComposer()
      if (moved) {
        const rect = this.root.getBoundingClientRect()
        try { localStorage.setItem(POS_KEY, JSON.stringify({ x: Math.round(rect.left), y: Math.round(rect.top) })) } catch { /* private mode: position just not saved */ }
      } else {
        if (this.seq?.has('touch') === true && this.transientSeq === undefined) this.transientSeq = 'touch'
      }
    }
    const onDown = (e: PointerEvent): void => {
      if (this.dragging) return
      this.dragging = true
      moved = false
      startX = e.clientX
      startY = e.clientY
      bounds = this.root.getBoundingClientRect()
      minTop = this.chromeTop()
      document.addEventListener('pointermove', onMove)
      document.addEventListener('pointerup', onUp)
      document.addEventListener('pointercancel', onUp)
    }
    this.root.addEventListener('pointerdown', onDown)
    this.unsubs.push(() => {
      endDrag()
      this.root.removeEventListener('pointerdown', onDown)
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    window.clearInterval(this.tick)
    window.clearTimeout(this.blinkTimer)
    window.clearTimeout(this.seqTimer)
    this.upcoming.clear()
    document.removeEventListener('mousemove', this.onMouse)
    if (this.onReset !== undefined) window.removeEventListener(PET_RESET_EVENT, this.onReset)
    if (this.gazeRaf !== 0) cancelAnimationFrame(this.gazeRaf)
    if (this.layoutRaf !== 0) cancelAnimationFrame(this.layoutRaf)
    for (const un of this.unsubs) un()
    this.faceUnsub?.()
    this.ctxUnsub?.()
    this.root.remove()
  }
}

/**
 * Install the pet: mounted while `petEnabled` is on; removed when it turns off.
 * @param store - the toolbox settings store (petEnabled gate).
 * @param sources - client services the pet observes.
 * @returns the effect disposer.
 */
export function installPet(store: RemoteAccessStore, sources: PetSources): () => void {
  const removeStyles = ensurePetStyles()
  let pet: PetWidget | undefined
  const sync = (): void => {
    const on = store.getSnapshot().value?.petEnabled === true
    if (on && pet === undefined) pet = new PetWidget(store, sources)
    else if (!on && pet !== undefined) { pet.dispose(); pet = undefined }
  }
  const unsubscribe = store.subscribe(sync)
  sync()
  return () => {
    unsubscribe()
    pet?.dispose()
    pet = undefined
    removeStyles()
  }
}
