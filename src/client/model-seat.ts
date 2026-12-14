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
 * 档位比 DSH 的 7 键多的模型(本地 Solstice 版 Qwen3.8 报 11 档):弹层打开时向
 * `/ypuddin/effort-ladder` 要模型自己报的完整梯子和当前键→wire 映射,停靠点按梯子
 * 生成。有原生键的档直接选择；额外档位使用独立供应商路由，不改写基础模型映射。
 * 会话仅保存自己选择的路由，因此不同会话的思考强度互不影响。
 * 梯子模式每档一色(见 TIER_LADDER);梯子拿不到就退回目录给的 pi-ai 档。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/model-seat
 */

import { createElement as h, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { parseEffortRoute } from '../effort-route.ts'
import { useStore } from './store.ts'
import type { Props } from './store.ts'

/** 原生 ui-model-selection 会话目录的结构面(按需最小声明)。 */
type EffortInfo = { id: string; name: string; description?: string }
type ReasoningInfo = { efforts: readonly EffortInfo[]; defaultEffort?: string }
type DirectoryModel = { id: string; name?: string; reasoning?: ReasoningInfo }
type DirectoryGroup = { id: string; name?: string; models: readonly DirectoryModel[] }
type Selection = { provider: string; model: string; reasoningEffort?: string }
/** `/ypuddin/effort-ladder` 的回答:模型自己报的梯子 + 当前 pi-ai 键 → wire 映射。 */
type Ladder = { ladder: string[]; toggle: boolean; mapping: Record<string, string | null>; refreshable?: boolean }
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
  select(selection: Selection): Promise<void | { ok: boolean; error?: { message?: string; code?: string } }>
}
/** `ctx.modelDirectories`(原生 ModelDirectoryResolver)的最小面。 */
export type ModelDirectoriesService = { directoryFor(sessionId: string): SessionModelDirectory }
/** `ctx.sessions` 里本组件用到的一角。 */
export type SessionsForSeat = { subagentAddress?(sessionId: string): unknown }
/** 0.2.2+ 智能体团队协作开关写回接口(null=成功,string=错误文案)。 */
export type SelectTeamMode = (sessionId: string, enabled: boolean) => Promise<string | null>
/** `remote.agentTeams` 可用态的订阅源。 */
export type TeamModeStore = {
  getSnapshot(): SelectTeamMode | undefined
  subscribe(callback: () => void): () => void
}

/** slot inject 注入的业务面(index.ts 组装)。 */
export type ModelSeatInjected = {
  store: Props['store']
  sessionId: string
  directories: () => ModelDirectoriesService | undefined
  sessions: () => SessionsForSeat | undefined
  teamMode?: TeamModeStore
}

type AgentTeamProjection = { enabled: boolean }
type ModelSelectionProjection = { lastUsed: unknown }
type ModelSeatRuntimeProps = {
  locked?: boolean
  useProjection?: (key: string) => unknown
  useSession?: <T>(selector: (snapshot: { subagent?: unknown }) => T) => T
  useSessions?: <T>(selector: (state: { byId: Record<string, { origin?: string } | undefined> }) => T) => T
}

const TEAM_MODE_DESC = '通过共享任务板协调多个智能体的分工与进度，复杂任务表现更佳，token 开销也相应更高。'

const EMPTY_STATE: DirectoryState = { current: null, routable: null, groups: [], failures: [], status: 'idle', error: null }
const EMPTY_STORE = { getSnapshot: (): DirectoryState => EMPTY_STATE, subscribe: (): (() => void) => () => {} }

/** pi-ai 档位的既知梯度;未知 id 排在已知之后、保持目录给出的顺序。 */
const LEVEL_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
/**
 * 档位文案走星巴克杯型梗(罗永浩:"我要中杯""这是中杯""这是大杯""这是超大杯"——
 * 菜单上最小的叫"中杯")。用户默认档正是 medium,于是默认=中杯,梗落得严丝合缝。
 * max 是 Trenta 那档,叫「特大杯」(超大杯之上);off 留「关闭」,
 * 不喝就是不喝,别为了梗牺牲可读性。hover 提示里附原始档位名兜底。
 */
const LEVEL_LABEL: Record<string, string> = {
  off: '关闭', minimal: '超小杯', low: '小杯', medium: '中杯', high: '大杯', xhigh: '超大杯', max: '特大杯',
}
/**
 * 梯子模式里那些 pi-ai 没有对应键的档位名 → 中文(接着杯型梗往上下补格)。
 * 这些名字是模型自己报的,不同后端拼写不同;没收录的原样显示,不硬编码兜底。
 * 刻意不与上面六个杯名重名,免得同一条梯子上出现两个"特大杯"。
 */
const WIRE_LABEL: Record<string, string> = {
  lmed: '小中杯', mhigh: '中大杯', uhigh: '巨大杯', amax: '巨无霸杯',
  swarm: '协同思考', 'deep-swarm': '深度协同思考',
}

/** 已知档位 → 星露谷材料等级(皮肤用)。 */
const LEVEL_TIER: Record<string, string> = {
  minimal: 'copper', low: 'silver', medium: 'gold', high: 'iridium', xhigh: 'radioactive', max: 'prismatic',
}

/** 一个滑轨停靠点;`effort` 为 undefined 表示"交还 provider 默认";`wire` 只在梯子模式有(发给模型的档位字串)。 */
type Stop = { effort: string | undefined; label: string; wire?: string }

/** pi-ai 的六个非关闭键,由弱到强;借格时只在这六个里挑。 */
const ON_KEYS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
/**
 * 梯子模式的色阶:一档一色,11 档各不相同(星露谷皮把它们渲染成对应颜色的品质星)。
 * 金属链(铜/银/金/铱/放射/棱彩)不够长,中间用游戏宝石本体色补:祖母绿、海蓝宝、
 * 紫水晶、红宝石;蓝宝石那一档游戏里没有(冰晶泪太浅、与海蓝宝撞色),按同一套
 * 三色结构自配了一档纯蓝。排序按色相铺开而非材料贵贱——目的就是相邻两档不撞色。
 */
const TIER_LADDER = [
  'copper', 'silver', 'gold', 'emerald', 'aquamarine', 'sapphire',
  'amethyst', 'ruby', 'iridium', 'radioactive', 'prismatic',
]

/**
 * 梯子模式的停靠点:模型报的每一档一个点。有键的档(映射里某个键的 wire 正是它)
 * 直接用那个键;没键的档借用**梯子上最近的有键档**的键(距离相同取更强的那个)。
 * 只有梯子确实比键多时才启用;梯子上一个有键档都没有(映射全对不上)也不启用。
 */
function ladderStopsOf(reasoning: ReasoningInfo, ladder: Ladder): Stop[] | undefined {
  const keys = new Set(reasoning.efforts.map(effort => effort.id))
  const onKeys = ON_KEYS.filter(key => keys.has(key))
  if (ladder.ladder.length <= onKeys.length) return undefined
  const anchors = new Map<string, string>()
  for (const key of onKeys) {
    const wire = ladder.mapping[key]
    if (typeof wire === 'string' && ladder.ladder.includes(wire) && !anchors.has(wire)) anchors.set(wire, key)
  }
  if (anchors.size === 0) return undefined
  const keyFor = (index: number): string => {
    const own = anchors.get(ladder.ladder[index] ?? '')
    if (own !== undefined) return own
    let best: { key: string; distance: number; rank: number } | undefined
    ladder.ladder.forEach((wire, rank) => {
      const key = anchors.get(wire)
      if (key === undefined) return
      const distance = Math.abs(rank - index)
      if (best === undefined || distance < best.distance || (distance === best.distance && rank > best.rank)) best = { key, distance, rank }
    })
    return best?.key ?? onKeys[onKeys.length - 1] ?? 'max'
  }
  return [
    ...(keys.has('off') ? [{ effort: 'off', label: LEVEL_LABEL.off ?? '关闭' }] : []),
    ...ladder.ladder.map((wire, index) => ({ effort: keyFor(index), label: WIRE_LABEL[wire] ?? LEVEL_LABEL[wire] ?? wire, wire })),
  ]
}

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
 * 夜空用的状态:`edge` 是填充右缘的位置(拖动时贴着指针,松手/点档位时随时间缓动,
 * 与 CSS 那层填充的过渡对齐),`intensity` 是驱动天色/星密度/极光的强度(总是缓动,
 * 时间常数比 edge 长一点,把手到位后天空再"沉"下来)。两者都由 FxCanvas 逐帧平滑。
 */
type SkyState = FxState & { edge: number; intensity: number }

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

/** 确定性伪随机(星露谷皮的星星位置/相位由格子坐标决定,帧间稳定)。 */
function hash2(a: number, b: number): number {
  let x = (a * 374761393 + b * 668265263) | 0
  x = ((x ^ (x >>> 13)) * 1274126177) | 0
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296
}

/**
 * 星露谷皮的滑轨填充:夜空。**整片天随档位换样子**,不是只换露出多少——
 *   底色:深海蓝黑 → 靛蓝 → 紫罗兰 → 品红紫,一路暖过去(这一项最容易一眼看出来);
 *   月相:一牙月牙盈到满月,顶档加日冕环;
 *   星星:密度、亮度、闪烁速度一起涨,顶档星色走棱彩轮转;
 *   极光:低档几乎没有,高档三条错相带子来回扫;
 *   星云:过四成浮出,越往上越浓;
 *   银河:过七成才有的斜向尘带,顶档带亮核并随呼吸脉动;
 *   流星:一条 → 四条;顶档另有星尘从右向左飘。
 * 全部按 2px 像素格画保持颗粒感;相位只依赖轨道绝对坐标和时间,knob 移动时图案
 * 原地不动(拖动时天不会跟着平移)。
 *
 * **一切都是连续函数,拖动时没有任何东西"凭空出没"**:第一版让星星密度、极光条数、
 * 流星周期直接吃拖动位置,把手每挪 1px 就换一套阈值,整片天重掷骰子——录屏逐帧
 * 差分显示拖动时每帧有上千像素在整条夜空里翻,就是用户说的"一直在闪"。现在:
 *   - 星星固定存在、各有一个点亮门槛,强度越过门槛时按 smoothstep 渐显;
 *   - 流星四条固定周期(不随档位变,否则相位跳变=瞬移),按强度调亮度;
 *   - 极光第三条、日冕、星尘、棱彩星色都按连续权重淡入;
 *   - 强度本身由 FxCanvas 随时间平滑逼近目标(点档位时天空是"缓缓变过去")。
 */
function paintSky(context: CanvasRenderingContext2D, width: number, height: number, time: number, fx: SkyState): void {
  const inset = 4
  const r = 18
  const origin = r + fx.edge * (width + 2 * inset - 2 * r) - inset
  context.clearRect(0, 0, width, height)
  if (width < 40 || origin <= 4) return
  const cell = 2
  const cols = Math.ceil(width / cell)
  const rows = Math.ceil(height / cell)
  const px = (cx: number, cy: number, color: string): void => { context.fillStyle = color; context.fillRect(cx * cell, cy * cell, cell, cell) }
  const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))
  // 透明度只做 24 级细量化(颗粒感来自 2px 格子,不靠粗量化):3 档量化会让星云/极光的
  // 权重连续上升时成片像素同时跨过阈值整块亮起,星星的每次呼吸也变成硬切——那都是闪。
  const soft = (v: number): number => Math.round(clamp01(v) * 24) / 24
  const smoothstep = (edge0: number, edge1: number, v: number): number => {
    const t = clamp01((v - edge0) / (edge1 - edge0))
    return t * t * (3 - 2 * t)
  }
  const lift = clamp01(fx.intensity)
  const warm = Math.pow(lift, 0.72)
  // 顶档程度:0.86→0.97 之间渐入,拖到顶格附近来回不会翻。
  const topness = smoothstep(0.86, 0.97, lift)
  context.save()
  context.beginPath()
  context.rect(0, 0, origin, height)
  context.clip()

  // 底色:四个锚点按档位插值,半透明压在 CSS 渐变之上——换一档整条天的色温就变一次。
  const anchors: [number, number, number][] = [[10, 14, 34], [26, 24, 74], [52, 26, 94], [86, 30, 112]]
  const span = (anchors.length - 1) * warm
  const lowIndex = Math.min(anchors.length - 2, Math.floor(span))
  const mix = span - lowIndex
  const a0 = anchors[lowIndex] ?? anchors[0]
  const a1 = anchors[lowIndex + 1] ?? a0
  const wash = a0.map((v, i) => Math.round(v + ((a1[i] ?? v) - v) * mix))
  context.fillStyle = `rgba(${String(wash[0])},${String(wash[1])},${String(wash[2])},0.62)`
  context.fillRect(0, 0, origin, height)

  // 银河:过六成渐显的斜向尘带,顶档亮核随呼吸脉动。
  const galaxy = smoothstep(0.62, 0.96, warm)
  if (galaxy > 0) {
    const pulse = 1 - topness * 0.25 * (0.5 - 0.5 * Math.sin(time * 0.0026))
    for (let cx = 0; cx < cols; cx += 1) {
      const center = rows / 2 + Math.sin(cx / 22 + 0.6) * 1.4 - (cx / cols - 0.5) * 2.2
      for (let cy = 0; cy < rows; cy += 1) {
        const d = Math.abs(cy - center)
        if (d > 3.4) continue
        const grain = hash2(cx * 3 + 11, cy * 7 + 3)
        if (grain < 0.58) continue
        const a = soft((1 - d / 3.4) * 0.55 * galaxy * pulse * grain)
        if (a <= 0) continue
        px(cx, cy, grain > 0.88 ? `rgba(255,246,220,${String(a)})` : `rgba(178,158,232,${String(a * 0.7)})`)
      }
    }
  }

  // 星云:过三成渐显的紫红尘带,低频噪声堆出来。
  const nebula = smoothstep(0.34, 0.96, warm)
  if (nebula > 0) {
    for (let cx = 0; cx < cols; cx += 1) {
      for (let cy = 0; cy < rows; cy += 1) {
        const n = Math.sin(cx / 13 + cy / 5 + time * 0.00018) * 0.5 + Math.sin(cx / 6.5 - cy / 8 - time * 0.00011) * 0.5
        const a = soft((n - 0.45) * 0.9 * nebula)
        if (a <= 0) continue
        px(cx, cy, ((cx + cy) & 3) === 0 ? `rgba(226,130,255,${String(a * 0.42)})` : `rgba(150,80,214,${String(a * 0.36)})`)
      }
    }
  }

  // 极光:两条错相正弦带 + 第三条按权重渐入,青/紫交替(交替相位只随位置慢慢漂,
  // 不再每 0.7 秒整条翻色);宽度与亮度随档位连续涨。
  const auroraWidth = 0.5 + 3.4 * warm
  const auroraGain = 0.03 + 0.38 * warm
  const bandWeights = [1, 1, smoothstep(0.6, 0.86, warm)]
  for (let band = 0; band < 3; band += 1) {
    const weight = bandWeights[band] ?? 0
    if (weight <= 0) continue
    const drift = 0.00035 + band * 0.00022
    for (let cx = 0; cx < cols; cx += 1) {
      const wave = Math.sin(cx / (9 - band) + time * drift + band * 2) * (1 + warm * 1.6)
        + Math.sin(cx / 4.2 - time * 0.0006) * 0.7
      const center = rows / 2 + wave + (band - 1) * 1.2
      for (let cy = 0; cy < rows; cy += 1) {
        const d = Math.abs(cy - center)
        if (d > auroraWidth) continue
        const a = soft((1 - d / auroraWidth) * auroraGain * weight)
        if (a <= 0) continue
        const teal = ((cx + band * 2 + Math.floor(time / 1400)) & 3) < 2
        px(cx, cy, teal ? `rgba(70,220,205,${String(a)})` : `rgba(165,105,245,${String(a)})`)
      }
    }
  }

  // 星星:远层(1 格暗)/ 近层(带十字光芒、亮)。候选集固定(格子哈希),每颗有自己的
  // 点亮门槛 birth∈[0,1];density 越过门槛就渐显——拖动时星星是"亮起来",不是"冒出来"。
  const FAR_MAX = 0.095
  const NEAR_MAX = 0.036
  const density = 0.1 + 0.9 * warm
  const twinkle = 0.7 + 0.6 * warm
  const prism = ['255,90,90', '255,170,60', '255,235,110', '110,230,110', '90,175,255', '210,110,255']
  for (let cx = 0; cx < cols; cx += 1) {
    for (let cy = 0; cy < rows; cy += 1) {
      const h1 = hash2(cx, cy)
      if (h1 < FAR_MAX) {
        const vis = smoothstep(h1 / FAR_MAX - 0.14, h1 / FAR_MAX + 0.04, density)
        if (vis <= 0) continue
        const tw = soft((0.55 + 0.45 * Math.sin(time * 0.0009 * twinkle + h1 * 40)) * vis)
        if (tw > 0.04) px(cx, cy, `rgba(210,220,255,${String(tw * (0.4 + 0.45 * warm))})`)
      } else if (h1 > 1 - NEAR_MAX) {
        const birth = (1 - h1) / NEAR_MAX
        const vis = smoothstep(birth - 0.14, birth + 0.04, density)
        if (vis <= 0) continue
        const tw = soft((0.6 + 0.4 * Math.sin(time * 0.0014 * twinkle + h1 * 90)) * vis)
        if (tw <= 0.04) continue
        const hue = topness > 0.5 ? Math.floor((time / 420 + h1 * 30) % 6) : -1
        const core = hue >= 0 ? `rgba(${prism[hue] ?? '255,248,220'},${String(tw)})` : (hash2(cy, cx) > 0.5 ? `rgba(255,222,120,${String(tw)})` : `rgba(255,248,220,${String(tw)})`)
        px(cx, cy, core)
        if (tw >= 0.7) {
          const arm = hue >= 0 ? `rgba(${prism[hue] ?? '255,248,220'},${String(tw * 0.5)})` : `rgba(255,240,190,${String(tw * 0.45)})`
          px(cx + 1, cy, arm); px(cx - 1, cy, arm); px(cx, cy + 1, arm); px(cx, cy - 1, arm)
        }
      }
    }
  }

  // 像素月:阴影球离月心越远月亮越圆——低档 -1.4(只剩左缘一牙)→ 顶档 7.2(满月)。
  // 圆心按轨道中线算(写死行号会随轨道高度偏上/偏下——24px 轨道上实测偏上 2px)。
  const moonCx = 7
  const moonCy = Math.round(rows / 2)
  const moonR = 3.6
  const shadow = 8.6 * warm - 1.4
  for (let cy = -4; cy <= 4; cy += 1) {
    for (let cx = -4; cx <= 4; cx += 1) {
      const d = Math.sqrt(cx * cx + cy * cy)
      if (d > moonR) continue
      const litMoon = Math.sqrt((cx - shadow) * (cx - shadow) + cy * cy) > moonR
      if (!litMoon) continue
      const edge = d > moonR - 1
      px(moonCx + cx, moonCy + cy, edge ? 'rgba(255,240,180,.7)' : 'rgba(255,246,205,.95)')
    }
  }
  // 满月日冕:顶档渐入,一圈随呼吸胀缩的光晕。
  if (topness > 0) {
    const corona = moonR + 1.2 + 0.9 * (0.5 + 0.5 * Math.sin(time * 0.0022))
    for (let cy = -6; cy <= 6; cy += 1) {
      for (let cx = -6; cx <= 6; cx += 1) {
        const d = Math.sqrt(cx * cx + cy * cy)
        if (d <= moonR || d > corona) continue
        const a = soft((1 - (d - moonR) / 2.2) * 0.4 * topness)
        if (a <= 0.02) continue
        px(moonCx + cx, moonCy + cy, `rgba(255,240,180,${String(a)})`)
      }
    }
  }

  // 流星:四条固定周期(周期若随档位变,相位跳变=流星瞬移),按档位权重渐亮;6 格渐隐尾。
  for (let k = 0; k < 4; k += 1) {
    const weight = k === 0 ? 1 : smoothstep(k * 0.27 - 0.06, k * 0.27 + 0.18, warm)
    if (weight <= 0) continue
    const period = 5200 + k * 900
    const t = ((time + k * 1300) % period) / period
    if (t > 0.42) continue
    const head = (1 - t / 0.42) * (cols + 10) - 4
    const hy = 1 + t * 14 + k * 2
    for (let tail = 0; tail < 6; tail += 1) {
      const a = soft((1 - tail / 6) * 0.9 * weight)
      if (a <= 0) continue
      px(Math.round(head + tail * 1.4), Math.round(hy - tail * 0.35), `rgba(255,250,230,${String(a)})`)
    }
  }

  // 顶档星尘:一层从右向左飘的细碎金点,按顶档程度渐入。
  if (topness > 0) {
    for (let i = 0; i < 26; i += 1) {
      const seed = hash2(i * 31 + 7, 13)
      const x = (cols + 6) - ((time * (0.014 + seed * 0.02) + seed * cols) % (cols + 12))
      const y = 1 + Math.floor(seed * (rows - 2))
      const a = soft((0.35 + 0.4 * seed) * topness)
      if (a <= 0) continue
      px(Math.round(x), y, `rgba(255,235,170,${String(a)})`)
    }
  }

  // 右缘渐隐:硬裁会在把手前留一条笔直竖线——星形把手有缺口遮不住,那条线在
  // 非拉满档特别扎眼。用 destination-out 的横向渐变把最后 14px 擦成渐隐。
  context.globalCompositeOperation = 'destination-out'
  const fade = context.createLinearGradient(Math.max(0, origin - 14), 0, origin, 0)
  fade.addColorStop(0, 'rgba(0,0,0,0)')
  fade.addColorStop(1, 'rgba(0,0,0,1)')
  context.fillStyle = fade
  context.fillRect(Math.max(0, origin - 14), 0, 14, height)
  context.globalCompositeOperation = 'source-over'

  // 把手后的星尘/彗尾:拖动时拉长且亮,拉满时常驻淡金(长度随顶档程度渐入)。
  const trailLen = fx.dragging ? 14 : Math.round(9 * topness)
  if (trailLen > 0) {
    const oc = Math.floor(origin / cell)
    for (let i = 1; i <= trailLen; i += 1) {
      const a = soft((1 - i / trailLen) * (fx.dragging ? 0.9 : 0.55))
      if (a <= 0) continue
      const jitter = Math.round(Math.sin(time * 0.02 + i * 1.7) * (i > 3 ? 1 : 0))
      px(oc - i, Math.floor(rows / 2) + jitter, fx.top ? `rgba(255,225,140,${String(a)})` : `rgba(255,250,230,${String(a)})`)
    }
  }
  context.restore()
}

/** canvas 动效层:弹层打开期间 rAF 循环,关闭即停;reduced-motion 只画一帧。 */
function FxCanvas(props: { fx: FxState }): ReactNode {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const fxRef = useRef<FxState>(props.fx)
  fxRef.current = props.fx
  const drawRef = useRef<((time: number) => void) | null>(null)
  // reduced-motion 下没有 rAF 循环,位置变了也要补画一帧(否则天空停在打开时的那一档)。
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) drawRef.current?.(performance.now())
  }, [props.fx.position, props.fx.top])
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
    // 夜空的两个缓动量。edge:拖动时贴指针,否则按 τ≈70ms 指数逼近(和 CSS 那层填充
    // 的 .22s cubic-bezier(.22,1,.36,1) 大致同步,两层边缘不再错位);intensity:总是按
    // τ=160ms 逼近,点档位时天色/星密度是"缓缓变过去",拖动时也不会每帧重掷骰子。
    let edge = -1
    let intensity = -1
    let lastTime = 0
    const smoothed = (time: number): SkyState => {
      const fx = fxRef.current
      const target = Math.max(0, Math.min(1, fx.position))
      if (edge < 0 || reduced.matches) { edge = target; intensity = target }
      const dt = lastTime === 0 ? 16 : Math.min(100, Math.max(0, time - lastTime))
      lastTime = time
      edge = fx.dragging ? target : edge + (target - edge) * (1 - Math.exp(-dt / 70))
      intensity += (target - intensity) * (1 - Math.exp(-dt / 160))
      if (Math.abs(target - edge) < 0.0005) edge = target
      if (Math.abs(target - intensity) < 0.0005) intensity = target
      return { ...fx, edge, intensity }
    }
    const draw = (time: number): void => {
      if (document.body.hasAttribute('data-yp-stardew')) paintSky(context, width, height, time, smoothed(time))
      else paintFx(context, width, height, time, fxRef.current, document.body.hasAttribute('data-ds-dark-theme'))
    }
    drawRef.current = draw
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

type TeamSlotRender = (parts: { button: ReactNode; footer: ReactNode }) => ReactNode

/** 0.2.2+ 根会话的「智能体团队协作」左置图标按钮与内联停用确认。 */
function RootTeamModeSlot(props: {
  sessionId: string
  locked: boolean
  selectTeamMode: SelectTeamMode
  useProjection: (key: string) => unknown
  render: TeamSlotRender
}): ReactNode {
  const mode = props.useProjection('agentTeam') as AgentTeamProjection | undefined
  const modelSelection = props.useProjection('modelSelection') as ModelSelectionProjection | undefined
  const [pending, setPending] = useState(false)
  const [confirmDisable, setConfirmDisable] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setConfirmDisable(false)
    setError(null)
  }, [props.sessionId])
  useEffect(() => {
    if (mode?.enabled !== true) setConfirmDisable(false)
  }, [mode?.enabled])
  if (mode === undefined) {
    return props.render({
      button: h('span', { className: 'yp-seat-head-gap', 'aria-hidden': true }),
      footer: null,
    })
  }
  const apply = (enabled: boolean): void => {
    setPending(true)
    setError(null)
    void props.selectTeamMode(props.sessionId, enabled).then((failure) => {
      if (failure === null) setConfirmDisable(false)
      else setError(`无法确认智能体团队协作设置已保存，请重试：${failure}`)
    }, (err: unknown) => {
      setError(`无法确认智能体团队协作设置已保存，请重试：${err instanceof Error ? err.message : String(err)}`)
    }).finally(() => { setPending(false) })
  }
  const toggleDisabled = props.locked || pending || modelSelection === undefined
  const onToggle = (): void => {
    if (toggleDisabled) return
    if (mode.enabled) {
      if (modelSelection.lastUsed !== null) {
        setConfirmDisable(value => !value)
        return
      }
      apply(false)
      return
    }
    apply(true)
  }
  const stateLabel = mode.enabled ? '已开启（点击停用）' : '未开启（点击启用）'
  const button = h('button', {
    type: 'button',
    className: `yp-seat-team-toggle${mode.enabled ? ' is-on' : ''}${pending ? ' is-busy' : ''}`,
    'aria-pressed': mode.enabled,
    'aria-label': '启用智能体团队协作',
    title: `智能体团队协作：${stateLabel}\n${TEAM_MODE_DESC}`,
    disabled: toggleDisabled,
    onClick: onToggle,
  }, h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true },
    h('path', {
      d: 'M9.2 1.25 3.1 9.05h4.35L6.7 14.75l6.2-7.8H8.55l.65-5.7Z',
      fill: mode.enabled ? 'currentColor' : 'none',
      stroke: 'currentColor',
      strokeWidth: mode.enabled ? 0.9 : 1.5,
      strokeLinejoin: 'round',
      strokeLinecap: 'round',
    })))
  const footer = (confirmDisable && mode.enabled) || error !== null
    ? h('div', { className: 'yp-seat-team-panel' },
        confirmDisable && mode.enabled
          ? h('div', { className: 'yp-seat-team-confirm', role: 'alertdialog', 'aria-label': '确认停用智能体团队协作？' },
              h('p', { className: 'yp-seat-team-confirm-title' }, '确认停用智能体团队协作？'),
              h('p', { className: 'yp-seat-team-confirm-desc' }, '对话过程中停用智能体团队协作，将停止共享任务工具和团队协调指令。停用后可能影响缓存复用、增加后续 token 用量与开销，并影响当前任务的协作效果。'),
              h('div', { className: 'yp-seat-team-confirm-actions' },
                h('button', {
                  type: 'button',
                  className: 'yp-seat-team-btn',
                  disabled: pending,
                  onClick: () => { setConfirmDisable(false) },
                }, '取消'),
                h('button', {
                  type: 'button',
                  className: 'yp-seat-team-btn yp-seat-team-btn-danger',
                  disabled: pending,
                  onClick: () => { apply(false) },
                }, '确认停用')))
          : null,
        error !== null ? h('p', { className: 'yp-seat-err', role: 'alert' }, error) : null)
    : null
  return props.render({ button, footer })
}

/** 子代理会话隐藏团队协作按钮,保留头部左占位以维持居中。 */
function TeamModeSlot(props: {
  sessionId: string
  locked: boolean
  teamMode: TeamModeStore
  useProjection: (key: string) => unknown
  useSession: <T>(selector: (snapshot: { subagent?: unknown }) => T) => T
  useSessions: <T>(selector: (state: { byId: Record<string, { origin?: string } | undefined> }) => T) => T
  render: TeamSlotRender
}): ReactNode {
  const addressedChild = props.useSession(snapshot => snapshot.subagent !== null)
  const listedChild = props.useSessions(state => state.byId[props.sessionId]?.origin === 'subagent')
  const selectTeamMode = useSyncExternalStore(
    props.teamMode.subscribe,
    props.teamMode.getSnapshot,
    props.teamMode.getSnapshot,
  )
  if (addressedChild || listedChild || selectTeamMode === undefined) {
    return props.render({
      button: h('span', { className: 'yp-seat-head-gap', 'aria-hidden': true }),
      footer: null,
    })
  }
  return h(RootTeamModeSlot, {
    sessionId: props.sessionId,
    locked: props.locked,
    selectTeamMode,
    useProjection: props.useProjection,
    render: props.render,
  })
}

/** 顶替原生模型座的组件;`locked` 与 session hooks 由 slot 宿主传入,其余由 inject 注入。 */
export function ModelEffortSeat(props: ModelSeatInjected & ModelSeatRuntimeProps): ReactNode {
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
  /** 每个 provider/model 的梯子;null = 问过了没有(非 llm-deck 或档位不比键多)。 */
  const [ladders, setLadders] = useState<Record<string, Ladder | null>>({})
  const [borrowError, setBorrowError] = useState<string | null>(null)
  const [preparing, setPreparing] = useState<number | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  /** 模型名的外框;名字比框宽就开左右往返滚动(定宽上限见 CSS)。 */
  const nameRef = useRef<HTMLSpanElement | null>(null)
  /** 上一份非空档位表:切模型的空窗期顶着用,避免滑轨闪没。 */
  const lastStopsRef = useRef<Stop[]>([])
  /**
   * 窄列紧凑标记。DSH 0.1.5 的原生右侧栏一展开,对话列可能只剩 ~400px,而这个
   * 座位比它顶替掉的原生模型座宽,会把 composer 的控件行挤到第二排。用 composer
   * 卡片自身的宽度打 `data-narrow`,主题据此收紧(名字截断 + 座位变矮)。
   * 不用 CSS 容器查询:`container-type: inline-size` 会让卡片变成绝对定位的
   * containing block,把这个组件的弹层(absolute 锚在座位上)一起拽歪。
   */
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    if (!open) return
    const align = (): void => {
      const popover = rootRef.current?.querySelector<HTMLElement>('.yp-seat-pop')
      if (popover === undefined || popover === null) return
      const card = rootRef.current?.closest('[data-composer-card]')?.getBoundingClientRect()
      const left = Math.max(8, card?.left ?? 8)
      const right = Math.min(window.innerWidth - 8, card?.right ?? window.innerWidth - 8)
      popover.style.width = `${String(Math.min(360, Math.max(0, right - left)))}px`
      popover.style.setProperty('--yp-seat-shift', '0px')
      const bounds = popover.getBoundingClientRect()
      const shift = bounds.left < left ? left - bounds.left : Math.min(0, right - bounds.right)
      popover.style.setProperty('--yp-seat-shift', `${String(shift)}px`)
    }
    align()
    const card = rootRef.current?.closest('[data-composer-card]')
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(align)
    if (card !== null && card !== undefined) observer?.observe(card)
    if (rootRef.current !== null) observer?.observe(rootRef.current)
    window.addEventListener('resize', align)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', align)
    }
  }, [open, pane, narrow])
  useEffect(() => {
    const card = rootRef.current?.closest('[data-composer-card]')
    if (card === null || card === undefined || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0
      setNarrow(width > 0 && width < 460)
    })
    observer.observe(card)
    return () => { observer.disconnect() }
  }, [])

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

  const routeChoice = state.current === null ? undefined : parseEffortRoute(state.current.provider)
  const current = routeChoice === undefined || state.current === null ? state.current : { ...state.current, provider: routeChoice.provider }
  const intent = useRef(0)
  const borrowing = useRef<AbortController | undefined>(undefined)
  const contextRef = useRef({ sessionId: props.sessionId, directory, enabled })
  contextRef.current = { sessionId: props.sessionId, directory, enabled }
  useEffect(() => () => { intent.current++; borrowing.current?.abort() }, [props.sessionId, directory, enabled])
  const group = current === null ? undefined : state.groups.find(g => g.id === current.provider)
  const exact = current === null ? undefined : group?.models.find(m => m.id === current.model)
  // 会话模型已不在目录:provider 只剩一个模型就拿它顶上(提交时自愈)。
  const target = exact ?? (group !== undefined && group.models.length === 1 ? group.models[0] : undefined)
  // 梯子按**自愈后的模型**取,不能用会话里存的 id:用户换掉端点上的模型后,老会话仍
  // 记着旧 id,座位已顶到新模型(档位表也是新的),而梯子若还按旧 id 去问,端点查无此
  // 模型 → 梯子为空 → 整条滑轨回落成七键 + 「默认」,看着就是"档位少了几个"。
  const ladderModel = target?.id ?? current?.model
  const ladderKey = current === null || ladderModel === undefined ? '' : `${current.provider}/${ladderModel}`
  // ModelDirectory 的对象身份不会因为配置热更新而变;用模型/思考元数据做
  // 轻量版本号,让同一个模型新增或替换 reasoning 档位时重新探测能力。
  const catalogFingerprint = state.groups.map(group => `${group.id}:${group.models.map(model => {
    const efforts = model.reasoning?.efforts.map(effort => `${effort.id}:${effort.name}`).join(',') ?? ''
    return `${model.id}:${model.reasoning?.defaultEffort ?? ''}:${efforts}`
  }).join('|')}`).join('||')
  // Read on catalog changes and popup transitions. The Host modelProbe owns
  // automatic capability writes; opening this UI must not bypass its switch.
  // Failed reads remain retryable rather than caching null for the page lifetime.
  useEffect(() => {
    if (current === null || ladderModel === undefined) return
    const controller = new AbortController()
    const key = ladderKey
    void fetch(`/ypuddin/effort-ladder?provider=${encodeURIComponent(current.provider)}&model=${encodeURIComponent(ladderModel)}`, { signal: controller.signal })
      .then(async res => {
        if (!res.ok) throw new Error(`HTTP ${String(res.status)}`)
        return await res.json() as Ladder
      })
      .then(value => { if (!controller.signal.aborted) setLadders(prev => ({ ...prev, [key]: value })) })
      .catch(() => { /* keep last good data; reopening or manual refresh retries */ })
    return () => { controller.abort() }
  }, [ladderKey, catalogFingerprint, open])
  useEffect(() => {
    intent.current++
    borrowing.current?.abort()
    setPending(null); setPreparing(null); setDrag(null); setBorrowError(null)
  }, [props.sessionId, state.current?.provider, state.current?.model, state.current?.reasoningEffort])
  const stale = current !== null && exact === undefined && state.status !== 'loading'
  const reasoning = target?.reasoning
  const ladder = ladders[ladderKey] ?? undefined
  const ladderStops = reasoning === undefined || ladder === undefined ? undefined : ladderStopsOf(reasoning, ladder)
  const freshStops = ladderStops ?? (reasoning === undefined ? [] : stopsOf(reasoning))
  // 换模型 / 提交档位这一瞬,目录可能还没给出新模型的档位元数据(stops 空),
  // 直接渲染就会让整条滑轨被"未提供档位"那行顶掉再回来——看着就是闪一下。
  // 忙碌期间沿用上一份非空档位表顶着,等目录就位再换。
  if (freshStops.length > 1) lastStopsRef.current = freshStops
  const stops = freshStops.length > 1
    ? freshStops
    : (state.status === 'selecting' || state.status === 'loading') && lastStopsRef.current.length > 1
        ? lastStopsRef.current
        : freshStops
  const effective = current !== null && stops.some(stop => stop.effort === current.reasoningEffort)
    ? current.reasoningEffort
    : reasoning?.defaultEffort
  // 梯子模式下同一个键可能挂着多个档,当前档看键现在指向的 wire。
  const storeIndex = ladderStops !== undefined && ladder !== undefined && effective !== undefined
    ? (() => {
        const wire = routeChoice?.wire ?? ladder.mapping[effective]
        const byWire = stops.findIndex(stop => stop.wire !== undefined && stop.wire === wire)
        return byWire !== -1 ? byWire : stops.findIndex(stop => stop.effort === effective)
      })()
    : stops.findIndex(stop => stop.effort === effective)
  const busy = state.status === 'selecting' || preparing !== null
  const last = stops.length - 1

  useEffect(() => {
    if (pending === null) return
    if (state.status === 'selecting') return
    if (storeIndex === pending || state.status === 'error') setPending(null)
  }, [state, pending])

  const restIndex = pending ?? (storeIndex === -1 ? 0 : storeIndex)
  const position = stops.length > 1 ? (drag ?? restIndex / last) : 0
  const shownIndex = drag === null ? restIndex : Math.round(drag * last)
  const shown = stops[shownIndex]
  const atTop = last > 0 && shownIndex === last
  // 把手换档时弹一下(星露谷皮的 .is-pop 动画),像游戏里物品升品质的反馈;200ms 后
  // 摘掉类名,下次换档再加即重放。**只在非拖动时弹**:拖动中档位随指针连跳,连弹在
  // 屏幕上就是闪烁——拖动中的档位反馈交给把手星色,弹留给点格/松手吸附那一下。
  const shownKey = shown?.wire ?? shown?.effort ?? ''
  const [pop, setPop] = useState(false)
  const lastShownRef = useRef(shownKey)
  const dragRef = useRef(drag)
  useEffect(() => { dragRef.current = drag }, [drag])
  useEffect(() => {
    if (lastShownRef.current === shownKey) return
    lastShownRef.current = shownKey
    if (dragRef.current !== null) return
    setPop(true)
    const timer = setTimeout(() => { setPop(false) }, 200)
    return () => { clearTimeout(timer) }
  }, [shownKey])

  const modelLabel = current === null
    ? (state.status === 'loading' ? '加载中…' : '选择模型')
    : (exact?.name ?? exact?.id ?? current.model)
  const effortLabel = shown?.label

  // 名字超出定宽上限就开滚动:量 scrollWidth - clientWidth,把距离和时长写成
  // 元素上的 CSS 变量(每 30px 约 1 秒,最少 3 秒),CSS 据此往返平移内层 span。
  // 弹层每次打开、模型换名都要重量一次 —— 关着时框宽是 0,量不出东西。
  useEffect(() => {
    const box = nameRef.current
    if (box === null) return
    const inner = box.firstElementChild
    const overflow = inner === null ? 0 : Math.round(inner.scrollWidth - box.clientWidth)
    if (overflow > 2) {
      box.setAttribute('data-scroll', '')
      box.style.setProperty('--yp-scroll', `${String(-overflow)}px`)
      box.style.setProperty('--yp-scroll-dur', `${String(Math.max(3, Math.round(overflow / 30)))}s`)
      return
    }
    box.removeAttribute('data-scroll')
    box.style.removeProperty('--yp-scroll')
    box.style.removeProperty('--yp-scroll-dur')
  }, [open, pane, modelLabel])

  if (!enabled) return null

  const select = async (selection: Selection, expected?: number): Promise<void> => {
    if (expected !== undefined && intent.current !== expected) return
    const mine = ++intent.current
    borrowing.current?.abort()
    setPreparing(null)
    try {
      if (directory === undefined) throw new Error('模型目录未就绪')
      const result = await directory.select(selection)
      if (result !== undefined && !result.ok) throw new Error(result.error?.message ?? '模型选择失败')
      if (intent.current !== mine) return
      setBorrowError(null)
    } catch (error) {
      if (intent.current !== mine) return
      setPending(null)
      setBorrowError(error instanceof Error ? error.message : String(error))
    }
  }
  const commitEffort = (index: number): void => {
    const stop = stops[Math.max(0, Math.min(last, index))]
    setDrag(null)
    if (stop === undefined || busy || current === null || target === undefined) return
    const selection: Selection = { provider: current.provider, model: target.id, ...(stop.effort === undefined ? {} : { reasoningEffort: stop.effort }) }
    // Extra levels select an isolated route; the shared model mapping stays intact.
    const borrow = stop.wire !== undefined && stop.effort !== undefined && ladder !== undefined && ladder.mapping[stop.effort] !== stop.wire
    if (!borrow && routeChoice === undefined && stop.effort === effective && !stale) return
    setPending(index)
    if (!borrow) { select(selection); return }
    const mine = ++intent.current
    setPreparing(mine)
    borrowing.current?.abort()
    const controller = new AbortController()
    borrowing.current = controller
    const sourceDirectory = directory
    const sourceSession = props.sessionId
    const sourceSelection = JSON.stringify(directory?.store.getSnapshot().current)
    const active = (): boolean => intent.current === mine && !controller.signal.aborted
      && contextRef.current.enabled && contextRef.current.sessionId === sourceSession
      && contextRef.current.directory === sourceDirectory
      && JSON.stringify(sourceDirectory?.store.getSnapshot().current) === sourceSelection
    void fetch('/ypuddin/effort-ladder', {
      signal: controller.signal,
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: current.provider, model: target.id, key: stop.effort, wire: stop.wire }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${String(res.status)}`)
        const next = await res.json() as { selection: Selection }
        if (!active()) return
        await sourceDirectory?.load()
        if (!active()) return
        await select(next.selection, mine)
      })
      .catch((error: unknown) => {
        if (!active()) return
        setPending(null)
        setBorrowError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => { setPreparing(value => value === mine ? null : value) })
  }
  /**
   * 主动重取档位:让宿主重新探一次这个模型的能力(端点上换了模型 / 改了档位时,
   * 不必重启 DSH),然后丢掉本地缓存的梯子重拉,并让模型目录重新加载——滑轨的
   * 档位表来自目录,只换梯子它不会变。
   */
  const refreshLadder = (): void => {
    if (current === null || ladderModel === undefined || refreshing || ladder?.refreshable === false) return
    const key = ladderKey
    setRefreshing(true)
    setRefreshError(null)
    void fetch('/ypuddin/effort-ladder', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'refresh', provider: current.provider, model: ladderModel }),
    })
      .then(async (res) => {
        const body = await res.json().catch(() => ({})) as { error?: string; ladder?: string[]; toggle?: boolean; mapping?: Record<string, string | null> }
        if (!res.ok) throw new Error(body.error ?? `HTTP ${String(res.status)}`)
        setLadders(prev => ({
          ...prev,
          [key]: body.ladder !== undefined && body.ladder.length > 0
            ? { ladder: body.ladder, toggle: body.toggle === true, mapping: body.mapping ?? {}, refreshable: true }
            : { ladder: [], toggle: body.toggle === true, mapping: body.mapping ?? {}, refreshable: true },
        }))
        await directory?.load().catch(() => undefined)
      })
      .catch((error: unknown) => { setRefreshError(error instanceof Error ? error.message : String(error)) })
      .finally(() => { setRefreshing(false) })
  }
  const snap = (raw: string): void => { commitEffort(Math.round(Number(raw) * last)) }
  const chooseModel = (providerId: string, model: DirectoryModel): void => {
    if (routeChoice === undefined && current?.provider === providerId && current.model === model.id) { setPane('root'); return }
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
    // 梯子模式:按名次直接取色阶,一档一色;档数超过色阶长度才按比例压缩(会有重色)。
    if (stop.wire !== undefined) {
      const rank = onStops.indexOf(stop)
      if (onStops.length <= TIER_LADDER.length) return TIER_LADDER[rank] ?? 'gold'
      const span = Math.max(1, onStops.length - 1)
      return TIER_LADDER[Math.round(rank * (TIER_LADDER.length - 1) / span)] ?? 'gold'
    }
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
            // key 必须唯一:梯子模式下多个档共用同一个 pi-ai 键,用 effort 当 key 会重复,
            // React 对不上账 → 换模型后旧刻度残留在轨道里(12 档切 4 档留下 5 个孤儿点)。
            key: `dot:${String(index)}:${stop.wire ?? stop.effort ?? 'default'}`,
            className: `yp-seat-dot${index <= shownIndex ? ' is-passed' : ''}${index === shownIndex ? ' is-under' : ''}`,
            style: { left: centerOf(index) },
            'data-tier': tierOf(index),
            width: 8,
            height: 8,
            viewBox: '0 0 8 8',
            'aria-hidden': true,
          }, h('circle', { cx: 4, cy: 4, r: 3 }))),
          // knob 也带 data-tier:星露谷皮把它换成对应品质的星,拖到哪档星就是哪档的色
          // (每档一张图,皮肤那边预加载全部星图,换图才不会空一帧)。
          h('svg', { className: `yp-seat-knob${pop ? ' is-pop' : ''}`, 'data-tier': tierOf(shownIndex), width: 24, height: 24, viewBox: '0 0 24 24', 'aria-hidden': true },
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
        // 滑轨下面不再铺一排档位名:头部那行已经在显示当前档(拖动时实时跟随),
        // 再铺一遍是重复信息 —— Codex 的滑块底下也是干净的。想知道某一格是什么,
        // 拖过去看头部即可;点轨道任意位置照样吸附到最近的档。
        // 借格的来龙去脉只放在每格的 hover 提示里:滑块下面挂一段常驻说明太吵。
        preparing !== null ? h('p', { className: 'yp-seat-note' }, '正在切换思考强度…') : null,
        borrowError !== null ? h('p', { className: 'yp-seat-note yp-seat-error' }, `切换档位失败:${borrowError}`) : null)
    : h('p', { className: 'yp-seat-note' }, current === null ? '尚未选择模型。' : '当前模型未提供思考强度档位。')

  // Codex 式排布:左端智能体团队开关钮(星露谷=星之果实,默认主题=小闪电)、
  // 头部居中一摞(当前档位 + 模型名,整块可点进模型列表)、右端刷新钮,滑轨在下。
  const renderRootPane = (teamButton: ReactNode, teamFooter: ReactNode): ReactNode => h('div', { className: 'yp-seat-pane' },
    h('div', { className: 'yp-seat-head' },
      teamButton,
      h('button', {
        type: 'button',
        className: 'yp-seat-model',
        'aria-label': `模型 ${modelLabel},点击切换`,
        onClick: () => { setPane('models') },
      },
        h('span', { className: 'yp-seat-model-effort' },
          effortLabel ?? '默认',
          h('span', { className: 'yp-seat-chev', 'aria-hidden': true }, '›')),
        h('span', { className: 'yp-seat-model-name', ref: nameRef },
          h('span', { className: 'yp-seat-model-name-in' }, modelLabel))),
      h('button', {
        type: 'button',
        className: `yp-seat-refresh${refreshing ? ' is-busy' : ''}`,
        // 端点上新增 / 换掉档位后不必重启:这里主动让宿主重新探一次这个模型的能力。
        title: refreshError ?? '重新获取该模型的思考强度档位',
        'aria-label': '刷新思考强度档位',
        disabled: refreshing || current === null || ladder?.refreshable === false,
        onClick: () => { refreshLadder() },
      }, h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true },
        h('path', {
          d: 'M8 3.2a4.8 4.8 0 1 0 4.62 6.1',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': 1.6,
          'stroke-linecap': 'round',
        }),
        h('path', { d: 'M8 .9l2.6 2.3L8 5.5z', fill: 'currentColor' })))),
    slider,
    teamFooter,
    stale && target !== undefined && current !== null
      ? h('p', { className: 'yp-seat-note' }, `会话原模型 ${current.model} 已不在目录,调档时将切到 ${target.id}。`)
      : null,
    stale && target === undefined && current !== null
      ? h('p', { className: 'yp-seat-note' }, `会话原模型 ${current.model} 已不在目录,请重选模型。`)
      : null,
    refreshError !== null ? h('p', { className: 'yp-seat-err' }, `刷新失败:${refreshError}`) : null,
    state.error !== null ? h('p', { className: 'yp-seat-err' }, state.error) : null)

  const rootPane = props.teamMode !== undefined && props.useProjection !== undefined
    && props.useSession !== undefined && props.useSessions !== undefined
    ? h(TeamModeSlot, {
        sessionId: props.sessionId,
        locked: props.locked === true || busy,
        teamMode: props.teamMode,
        useProjection: props.useProjection,
        useSession: props.useSession,
        useSessions: props.useSessions,
        render: ({ button, footer }) => renderRootPane(button, footer),
      })
    : renderRootPane(h('span', { className: 'yp-seat-head-gap', 'aria-hidden': true }), null)

  const modelsPane = h('div', { className: 'yp-seat-pane' },
    h('button', { type: 'button', className: 'yp-seat-back', onClick: () => { setPane('root') } },
      h('span', { className: 'yp-seat-chev', 'aria-hidden': true }, '‹'), '模型'),
    state.status === 'loading' ? h('p', { className: 'yp-seat-note' }, '加载中…') : null,
    ...state.failures.map(failure => h('p', { key: failure.id, className: 'yp-seat-err' },
      `${failure.name ?? failure.id}:${failure.message} `,
      h('button', { type: 'button', className: 'yp-seat-retry', onClick: () => { void directory?.load().catch(() => undefined) } }, '重试'))),
    h('div', { className: 'yp-seat-groups' }, ...state.groups.filter(g => parseEffortRoute(g.id) === undefined).map(g => h('section', { key: g.id, className: 'yp-seat-group' },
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
          disabled: state.status === 'selecting',
          onClick: () => { chooseModel(g.id, model) },
        }, h('span', { className: 'yp-seat-option-name' }, model.name ?? model.id), selected ? h('span', { className: 'yp-seat-check' }, '✓') : null)
      })))),
    state.status === 'ready' && state.groups.every(g => g.models.length === 0)
      ? h('p', { className: 'yp-seat-note' }, '没有可选模型。')
      : null)

  return h('div', { className: 'yp-seat', ref: rootRef, 'data-narrow': narrow ? '' : undefined },
    h('button', {
      type: 'button',
      className: `yp-seat-trigger${open ? ' is-open' : ''}`,
      'data-tier': stops.length > 1 ? tierOf(restIndex) : undefined,
      disabled,
      // 只在"点了没反应"时解释原因;正常态不挂 title——钮面上已经写着模型和档位,
      // 再弹个 tip 纯属噪音,梯子模式下它显示的还是借用的键名(与实际 wire 不符)。
      ...!available
        ? { title: '子代理会话不可选模型' }
        : resolveError !== undefined && directory === undefined
          ? { title: `模型目录未就绪:${resolveError}` }
          : {},
      'aria-label': effortLabel === undefined ? '模型与思考强度' : `模型与思考强度:${modelLabel} ${effortLabel}`,
      'aria-haspopup': 'true',
      'aria-expanded': open,
      onClick: () => { setOpen(value => !value) },
    },
      h('span', { className: 'yp-seat-trigger-model' }, modelLabel),
      effortLabel !== undefined && current !== null ? h('span', { className: 'yp-seat-trigger-effort' }, effortLabel) : null,
      h('svg', { className: 'yp-seat-trigger-chev', width: 12, height: 12, viewBox: '0 0 16 16', 'aria-hidden': true },
        h('path', { d: 'M4 6.5l4 4 4-4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }))),
    open ? h('div', {
      className: 'yp-seat-pop',
      role: 'group',
      'aria-label': '模型与思考强度',
    }, pane === 'root' ? rootPane : modelsPane) : null)
}
