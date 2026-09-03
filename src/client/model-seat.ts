/**
 * 模型 + 思考强度座 (`optThinkEffort`) — 以 priority -100 顶替原生
 * `conversation.input.model` 单占位:触发钮显示"模型 · 档位",弹层上半是
 * 粗轨滑块(拖动跟手、松手吸附、canvas 像素辐射动效、蓝→紫渐变随档位揭开),
 * 下半一行当前模型 › 进 provider 分组模型列表。所有读写走原生会话目录
 * (`ctx.modelDirectories.directoryFor(sessionId)` / `session.selectModel`),
 * 与官方 /model 弹窗共 store 实时互通;开关关闭即注销注册,原生座自动回来。
 *
 * 会话存的模型 id 可能已不在目录(换过 llm-deck 实例、改过 id):该 provider
 * 目录里若只剩一个模型,滑块借其档位元数据工作,提交时顺手把会话切到它。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/model-seat
 */

import { createElement as h, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { useStore } from './store.ts'
import type { Props } from './store.ts'

/** 原生 ui-model-selection 会话目录的结构面(按需最小声明)。 */
type EffortInfo = { id: string; name: string; description?: string }
type ReasoningInfo = { efforts: readonly EffortInfo[]; defaultEffort?: string }
type DirectoryModel = { id: string; name?: string; reasoning?: ReasoningInfo }
type DirectoryGroup = { id: string; name?: string; models: readonly DirectoryModel[] }
type Selection = { provider: string; model: string; reasoningEffort?: string }
type DirectoryState = {
  current: Selection | null
  routable: boolean | null
  groups: readonly DirectoryGroup[]
  failures: readonly { id: string; name?: string; message: string }[]
  status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error'
  error: string | null
}
type SessionModelDirectory = {
  store: { getSnapshot(): DirectoryState; subscribe(callback: () => void): () => void }
  load(): Promise<unknown>
  select(selection: Selection): Promise<void>
}
/** `ctx.modelDirectories`(原生 ModelDirectoryResolver)的最小面。 */
export type ModelDirectoriesService = { directoryFor(sessionId: string): SessionModelDirectory }
/** `ctx.sessions` 里本组件用到的一角。 */
export type SessionsForSeat = { subagentAddress?(sessionId: string): unknown }

/** slot inject 注入的业务面(index.ts 组装)。 */
export type ModelSeatInjected = {
  store: Props['store']
  sessionId: string
  directories: () => ModelDirectoriesService | undefined
  sessions: () => SessionsForSeat | undefined
}

const EMPTY_STATE: DirectoryState = { current: null, routable: null, groups: [], failures: [], status: 'idle', error: null }
const EMPTY_STORE = { getSnapshot: (): DirectoryState => EMPTY_STATE, subscribe: (): (() => void) => () => {} }

/** pi-ai 档位的既知梯度;未知 id 排在已知之后、保持目录给出的顺序。 */
const LEVEL_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const LEVEL_LABEL: Record<string, string> = {
  off: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '拉满',
}
/** 已知档位 → 星露谷材料等级(皮肤用)。 */
const LEVEL_TIER: Record<string, string> = {
  minimal: 'copper', low: 'silver', medium: 'gold', high: 'iridium', xhigh: 'radioactive', max: 'prismatic',
}

/** 一个滑轨停靠点;`effort` 为 undefined 表示"交还 provider 默认"。 */
type Stop = { effort: string | undefined; label: string }

/** 档位 → 滑轨停靠点序列:已知档按梯度排,无适配层默认时补一个"默认"档。 */
function stopsOf(reasoning: ReasoningInfo): Stop[] {
  const ordered = [...reasoning.efforts].sort((a, b) => {
    const ia = LEVEL_ORDER.indexOf(a.id)
    const ib = LEVEL_ORDER.indexOf(b.id)
    if (ia === -1 && ib === -1) return 0
    if (ia === -1) return 1
    if (ib === -1) return -1
    return ia - ib
  })
  return [
    ...(reasoning.defaultEffort === undefined ? [{ effort: undefined, label: '默认' }] : []),
    ...ordered.map(effort => ({ effort: effort.id, label: LEVEL_LABEL[effort.id] ?? effort.name })),
  ]
}

/** 蓝(左)→紫(右)的发光色,按位置插值;与轨道渐变同一对端点。 */
const GLOW_FROM = [65, 118, 230]
const GLOW_TO = [168, 85, 247]
function glowAt(position: number): string {
  return GLOW_FROM.map((from, index) => Math.round(from + ((GLOW_TO[index] ?? from) - from) * position)).join(',')
}

/** canvas 动效状态(由 React 状态同步进 ref,渲染循环只读它)。 */
type FxState = { position: number; dragging: boolean; top: boolean }

/**
 * 像素辐射:多频能量波沿轨道绝对坐标向左传播(相位只依赖 x 与时间,knob 移动
 * 时图案原地不动),强度由到 knob 的距离衰减;近场光晕、向左流光、原点白光
 * 全部裁在 knob 左侧。配色沿轨道蓝→紫按 x 插值,再由能量提亮。
 */
function paintFx(context: CanvasRenderingContext2D, width: number, height: number, time: number, fx: FxState, dark: boolean): void {
  const r = 14
  const origin = r + fx.position * (width - 2 * r)
  context.clearRect(0, 0, width, height)
  if (width < 40 || origin <= r) return
  const speed = fx.top ? 1.25 : 1
  const cell = 3
  context.save()
  context.beginPath()
  context.rect(0, 0, origin, height)
  context.clip()
  const gain = dark ? 1 : 0.8
  for (let x = 0; x < origin; x += cell) {
    const cx = x + cell / 2
    const distance = origin - cx
    const a = Math.max(0, Math.sin(cx / 9 + time * 0.0072 * speed))
    const b = Math.max(0, Math.sin(cx / 21 + time * 0.0041 * speed + 1.7))
    const c = Math.max(0, Math.sin(cx / 38 + time * 0.0023 * speed + 3.4))
    const wave = Math.min(1, a ** 2.6 * 0.76 + b ** 3.2 * 0.58 + c ** 4 * 0.32)
    const crest = a ** 15 + b ** 18 * 0.78
    const trail = 0.32 + 0.68 * Math.exp(-distance / Math.max(50, width * 0.7))
    const pillar = Math.max(0, Math.sin(cx / 19 + time * 0.0016)) ** 3 * 0.25
    const energy = trail * (wave + pillar + crest * 0.3)
    const mix = cx / Math.max(1, width)
    const red = Math.round(120 + 80 * mix + 60 * wave)
    const green = Math.round(150 - 40 * mix + 70 * crest)
    if (energy > 0.012) {
      context.fillStyle = `rgba(${String(red)},${String(green)},255,${String(Math.min(0.7, energy * 0.55 * gain))})`
      context.fillRect(x, 0, cell - 1, height)
    }
    for (let y = 0; y < height; y += cell) {
      const dy = y + cell / 2 - height / 2
      const radial = Math.hypot(distance / 34, dy / 10)
      const halo = Math.exp(-radial * 0.95) * 1.05
      const shape = 0.58 + 0.42 * Math.cos((dy / height) * Math.PI)
      const grain = 0.72 + 0.28 * Math.sin(cx * 0.73 + y * 1.31 + time * 0.006)
      const alpha = Math.min(0.95, (energy * 0.85 + halo + crest * 0.18) * shape * grain) * gain
      if (alpha < 0.04) continue
      const hot = Math.max(0, 1 - radial / 2.4)
      context.fillStyle = `rgba(${String(Math.round(red + 100 * hot))},${String(Math.round(green + 80 * hot))},255,${String(alpha)})`
      context.fillRect(x, y, cell - 1, cell - 1)
    }
  }
  // 流光从轨道右端出发向左飘(绝对坐标),只在 knob 左侧可见。
  for (let index = 0; index < 14; index += 1) {
    const travel = (time * 0.065 * (0.78 + (index % 5) * 0.09) + index * 23) % Math.max(30, width + 64)
    const px = width - travel
    if (px < -24 || px > origin + 16) continue
    const py = 3 + ((index * 13 + Math.sin(time * 0.003 + index) * 5) % Math.max(7, height - 6))
    const length = 4 + (index % 4) * 4
    const alpha = (0.28 + (index % 5) * 0.1) * gain
    const streak = context.createLinearGradient(px, 0, px + length, 0)
    streak.addColorStop(0, 'rgba(120,150,255,0)')
    streak.addColorStop(0.68, `rgba(150,140,255,${String(alpha)})`)
    streak.addColorStop(1, `rgba(240,230,255,${String(Math.min(1, alpha + 0.26))})`)
    context.fillStyle = streak
    context.fillRect(px, py, length, index % 3 === 0 ? 2 : 1)
  }
  const glow = context.createRadialGradient(origin, height / 2, 0, origin, height / 2, 26)
  glow.addColorStop(0, `rgba(255,255,255,${String(fx.dragging ? 0.92 : 0.85)})`)
  glow.addColorStop(0.16, 'rgba(200,190,255,.55)')
  glow.addColorStop(0.46, 'rgba(140,90,255,.28)')
  glow.addColorStop(1, 'rgba(120,60,220,0)')
  context.fillStyle = glow
  context.fillRect(origin - 28, 0, 56, height)
  context.restore()
}

/** canvas 动效层:弹层打开期间 rAF 循环,关闭即停;reduced-motion 只画一帧。 */
function FxCanvas(props: { fx: FxState }): ReactNode {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const fxRef = useRef<FxState>(props.fx)
  fxRef.current = props.fx
  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) return undefined
    const context = canvas.getContext('2d')
    if (context === null) return undefined
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let width = 1
    let height = 1
    let frame = 0
    const resize = (): void => {
      const bounds = canvas.getBoundingClientRect()
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      width = Math.max(1, bounds.width)
      height = Math.max(1, bounds.height)
      canvas.width = Math.max(1, Math.round(width * ratio))
      canvas.height = Math.max(1, Math.round(height * ratio))
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
    }
    const draw = (time: number): void => {
      paintFx(context, width, height, time, fxRef.current, document.body.hasAttribute('data-ds-dark-theme'))
    }
    const loop = (time: number): void => {
      draw(time)
      frame = window.requestAnimationFrame(loop)
    }
    const observer = new ResizeObserver(() => { resize(); draw(performance.now()) })
    observer.observe(canvas)
    resize()
    draw(performance.now())
    if (!reduced.matches) frame = window.requestAnimationFrame(loop)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [])
  return h('canvas', { ref: canvasRef, className: 'yp-seat-fx', 'aria-hidden': true })
}

/** 顶替原生模型座的组件;`locked` 由 slot 宿主传入,其余由 inject 注入。 */
export function ModelEffortSeat(props: ModelSeatInjected & { locked?: boolean }): ReactNode {
  const snapshot = useStore(props.store)
  const enabled = snapshot.value?.uiOptimize === true && snapshot.value?.optThinkEffort !== false
  // 目录服务 0.1.2 后才注册,composer 首帧常常抢在它前面:拿不到就限次补试
  // (每 500ms,最多 2 分钟),拿到即止;换会话重来。
  const [directory, setDirectory] = useState<SessionModelDirectory | undefined>(undefined)
  const [resolveError, setResolveError] = useState<string | undefined>(undefined)
  useEffect(() => {
    setDirectory(undefined)
    setResolveError(undefined)
    // 抛错也继续试:原生 directoryFor 在 sessions 尚未就绪时同样抛"resolved no
    // scope",是瞬态;真正不可选的会话(子代理)由 available 判定,不靠抛错。
    const attempt = (): boolean => {
      try {
        const found = props.directories()?.directoryFor(props.sessionId)
        if (found === undefined) { setResolveError('modelDirectories 服务未就绪'); return false }
        setDirectory(found)
        setResolveError(undefined)
        return true
      } catch (error: unknown) {
        setResolveError(error instanceof Error ? error.message : String(error))
        return false
      }
    }
    if (attempt()) return undefined
    let tries = 0
    const timer = setInterval(() => {
      tries += 1
      if (attempt() || tries > 240) clearInterval(timer)
    }, 500)
    return () => { clearInterval(timer) }
  }, [props.sessionId])
  const available = props.sessions()?.subagentAddress?.(props.sessionId) === undefined
  const store = directory?.store ?? EMPTY_STORE
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [open, setOpen] = useState(false)
  const [pane, setPane] = useState<'root' | 'models'>('root')
  /** 拖动中的连续位置 0..1;null = 没在拖。 */
  const [drag, setDrag] = useState<number | null>(null)
  /** 已提交、等待 host 回执的停靠点;RPC 往返期间钉住滑块不回跳。 */
  const [pending, setPending] = useState<number | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => { void directory?.load().catch(() => undefined) }, [directory])

  useEffect(() => {
    if (!open) return undefined
    const outside = (event: MouseEvent): void => {
      if (!(event.target instanceof Node) || rootRef.current?.contains(event.target) !== true) setOpen(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  useEffect(() => { if (!open) { setPane('root'); setDrag(null) } }, [open])

  const current = state.current
  const group = current === null ? undefined : state.groups.find(g => g.id === current.provider)
  const exact = current === null ? undefined : group?.models.find(m => m.id === current.model)
  // 会话模型已不在目录:provider 只剩一个模型就拿它顶上(提交时自愈)。
  const target = exact ?? (group !== undefined && group.models.length === 1 ? group.models[0] : undefined)
  const stale = current !== null && exact === undefined && state.status !== 'loading'
  const reasoning = target?.reasoning
  const stops = reasoning === undefined ? [] : stopsOf(reasoning)
  const effective = current !== null && stops.some(stop => stop.effort === current.reasoningEffort)
    ? current.reasoningEffort
    : reasoning?.defaultEffort
  const storeIndex = stops.findIndex(stop => stop.effort === effective)
  const busy = state.status === 'selecting'
  const last = stops.length - 1

  useEffect(() => {
    if (pending === null) return
    if (state.status === 'selecting') return
    if (storeIndex === pending || state.status === 'error') setPending(null)
  }, [state, pending])

  if (!enabled) return null

  const restIndex = pending ?? (storeIndex === -1 ? 0 : storeIndex)
  const position = stops.length > 1 ? (drag ?? restIndex / last) : 0
  const shownIndex = drag === null ? restIndex : Math.round(drag * last)
  const shown = stops[shownIndex]
  const atTop = last > 0 && shownIndex === last

  const modelLabel = current === null
    ? (state.status === 'loading' ? '加载中…' : '选择模型')
    : (exact?.name ?? exact?.id ?? current.model)
  const effortLabel = shown?.label

  const select = (selection: Selection): void => {
    void directory?.select(selection).catch(() => { /* 失败落在目录 store 的 error 上 */ })
  }
  const commitEffort = (index: number): void => {
    const stop = stops[Math.max(0, Math.min(last, index))]
    setDrag(null)
    if (stop === undefined || busy || current === null || target === undefined) return
    if (stop.effort === effective && !stale) return
    setPending(index)
    select({ provider: current.provider, model: target.id, ...(stop.effort === undefined ? {} : { reasoningEffort: stop.effort }) })
  }
  const snap = (raw: string): void => { commitEffort(Math.round(Number(raw) * last)) }
  const chooseModel = (providerId: string, model: DirectoryModel): void => {
    if (current?.provider === providerId && current.model === model.id) { setPane('root'); return }
    select({
      provider: providerId,
      model: model.id,
      ...(model.reasoning?.defaultEffort === undefined ? {} : { reasoningEffort: model.reasoning.defaultEffort }),
    })
    setPane('root')
  }
  const centerOf = (index: number): string => `calc(var(--yp-r) + ${String(last <= 0 ? 0 : index / last)} * (100% - 2 * var(--yp-r)))`
  // 档位 → 皮肤等级(星露谷皮的品质星):pi-ai 六个已知档位按名固定对到游戏材料
  // 等级链 铜→银→金→铱→放射→棱彩,跨模型一致(xhigh 永远是绿);目录给出的
  // 未知档位名按在非关闭档里的名次退回 银/金/铱。默认皮忽略这个属性。
  const onStops = stops.filter(stop => stop.effort !== undefined && stop.effort !== 'off')
  const tierOf = (index: number): string => {
    const stop = stops[index]
    if (stop === undefined || stop.effort === undefined || stop.effort === 'off') return 'off'
    const named = LEVEL_TIER[stop.effort]
    if (named !== undefined) return named
    const rank = onStops.indexOf(stop)
    if (rank === onStops.length - 1) return 'iridium'
    return rank === 0 && onStops.length > 2 ? 'silver' : 'gold'
  }
  const disabled = props.locked === true || !available || directory === undefined

  const slider = stops.length > 1
    ? h('div', { className: 'yp-seat-slide' },
        h('div', {
          className: `yp-seat-slider${drag !== null ? ' is-dragging' : ''}${busy ? ' is-busy' : ''}`,
          style: { '--yp-p': String(position), '--yp-glow': glowAt(position) },
          'data-top': atTop ? '' : undefined,
        },
          h('div', { className: 'yp-seat-track' },
            h('div', { className: 'yp-seat-fill' }),
            h(FxCanvas, { fx: { position, dragging: drag !== null, top: atTop } })),
          // 圆点与 knob 用 SVG circle:形状由几何决定,任何主题的圆角/尺寸规则都改不了。
          // data-tier 给皮肤用:off=关闭档,1/2/3=非关闭档里的最低/中间/最高(星露谷皮
          // 据此挑银/金/紫铱品质星当刻度);默认皮忽略。
          ...stops.map((stop, index) => h('svg', {
            key: `dot:${stop.effort ?? 'default'}`,
            className: `yp-seat-dot${index <= shownIndex ? ' is-passed' : ''}${index === shownIndex ? ' is-under' : ''}`,
            style: { left: centerOf(index) },
            'data-tier': tierOf(index),
            width: 8,
            height: 8,
            viewBox: '0 0 8 8',
            'aria-hidden': true,
          }, h('circle', { cx: 4, cy: 4, r: 3 }))),
          // knob 也带 data-tier:星露谷皮把它换成对应品质的星(滑到哪档星升到哪个品质)。
          h('svg', { className: 'yp-seat-knob', 'data-tier': tierOf(shownIndex), width: 24, height: 24, viewBox: '0 0 24 24', 'aria-hidden': true },
            h('circle', { cx: 12, cy: 12, r: 11 })),
          // 伴生层:默认皮 display:none;星露谷皮在拉满档绕着星眨小闪光。
          h('span', { className: 'yp-seat-rider', 'aria-hidden': true }),
          h('input', {
            type: 'range',
            className: 'yp-seat-input',
            min: 0,
            max: 1,
            step: 0.001,
            value: position,
            disabled: busy,
            'aria-label': '思考强度',
            'aria-valuetext': effortLabel,
            onChange: (event: { target: { value: string } }) => { setDrag(Number(event.target.value)) },
            onPointerDown: () => { setDrag(position) },
            onPointerUp: (event: { currentTarget: { value: string } }) => { snap(event.currentTarget.value) },
            onPointerCancel: (event: { currentTarget: { value: string } }) => { snap(event.currentTarget.value) },
            onBlur: (event: { currentTarget: { value: string } }) => { if (drag !== null) snap(event.currentTarget.value) },
            onKeyDown: (event: { key: string; preventDefault(): void }) => {
              const step = event.key === 'ArrowRight' || event.key === 'ArrowUp'
                ? 1
                : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 0
              if (step !== 0) { event.preventDefault(); commitEffort(shownIndex + step); return }
              if (event.key === 'Home') { event.preventDefault(); commitEffort(0) }
              if (event.key === 'End') { event.preventDefault(); commitEffort(last) }
            },
          })),
        h('div', { className: 'yp-seat-stops' }, ...stops.map((stop, index) => h('button', {
          key: stop.effort ?? 'default',
          type: 'button',
          className: `yp-seat-stop${index === shownIndex ? ' is-active' : ''}`,
          style: { left: centerOf(index) },
          disabled: busy,
          onClick: () => { commitEffort(index) },
        }, stop.label))))
    : h('p', { className: 'yp-seat-note' }, current === null ? '尚未选择模型。' : '当前模型未提供思考强度档位。')

  const rootPane = h('div', { className: 'yp-seat-pane' },
    slider,
    h('button', {
      type: 'button',
      className: 'yp-seat-model',
      onClick: () => { setPane('models') },
    },
      h('span', { className: 'yp-seat-model-label' }, '模型'),
      h('span', { className: 'yp-seat-model-name' }, modelLabel),
      h('span', { className: 'yp-seat-chev', 'aria-hidden': true }, '›')),
    stale && target !== undefined && current !== null
      ? h('p', { className: 'yp-seat-note' }, `会话原模型 ${current.model} 已不在目录,调档时将切到 ${target.id}。`)
      : null,
    stale && target === undefined && current !== null
      ? h('p', { className: 'yp-seat-note' }, `会话原模型 ${current.model} 已不在目录,请重选模型。`)
      : null,
    state.error !== null ? h('p', { className: 'yp-seat-err' }, state.error) : null)

  const modelsPane = h('div', { className: 'yp-seat-pane' },
    h('button', { type: 'button', className: 'yp-seat-back', onClick: () => { setPane('root') } },
      h('span', { className: 'yp-seat-chev', 'aria-hidden': true }, '‹'), '模型'),
    state.status === 'loading' ? h('p', { className: 'yp-seat-note' }, '加载中…') : null,
    ...state.failures.map(failure => h('p', { key: failure.id, className: 'yp-seat-err' },
      `${failure.name ?? failure.id}:${failure.message} `,
      h('button', { type: 'button', className: 'yp-seat-retry', onClick: () => { void directory?.load().catch(() => undefined) } }, '重试'))),
    h('div', { className: 'yp-seat-groups' }, ...state.groups.map(g => h('section', { key: g.id, className: 'yp-seat-group' },
      h('div', { className: 'yp-seat-group-title' }, g.name ?? g.id),
      ...g.models.map(model => {
        const selected = current?.provider === g.id && current.model === model.id
        return h('button', {
          key: model.id,
          type: 'button',
          role: 'menuitemradio',
          'aria-checked': selected,
          className: `yp-seat-option${selected ? ' is-selected' : ''}`,
          title: model.name ?? model.id,
          disabled: busy,
          onClick: () => { chooseModel(g.id, model) },
        }, h('span', { className: 'yp-seat-option-name' }, model.name ?? model.id), selected ? h('span', { className: 'yp-seat-check' }, '✓') : null)
      })))),
    state.status === 'ready' && state.groups.every(g => g.models.length === 0)
      ? h('p', { className: 'yp-seat-note' }, '没有可选模型。')
      : null)

  return h('div', { className: 'yp-seat', ref: rootRef },
    h('button', {
      type: 'button',
      className: `yp-seat-trigger${open ? ' is-open' : ''}`,
      'data-tier': stops.length > 1 ? tierOf(restIndex) : undefined,
      disabled,
      title: !available ? '子代理会话不可选模型' : (resolveError !== undefined && directory === undefined ? `模型目录未就绪:${resolveError}` : '模型与思考强度'),
      'aria-haspopup': 'true',
      'aria-expanded': open,
      onClick: () => { setOpen(value => !value) },
    },
      h('span', { className: 'yp-seat-trigger-model' }, modelLabel),
      effortLabel !== undefined && current !== null ? h('span', { className: 'yp-seat-trigger-effort' }, effortLabel) : null,
      h('svg', { className: 'yp-seat-trigger-chev', width: 12, height: 12, viewBox: '0 0 16 16', 'aria-hidden': true },
        h('path', { d: 'M4 6.5l4 4 4-4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }))),
    open ? h('div', { className: 'yp-seat-pop', role: 'group', 'aria-label': '模型与思考强度' }, pane === 'root' ? rootPane : modelsPane) : null)
}
