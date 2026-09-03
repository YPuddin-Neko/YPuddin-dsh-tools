/**
 * 思考强度滑轨 (`optThinkEffort`) — ChatGPT 式推理档位直调:输入栏模型座旁
 * 常驻当前档位药丸,点开带刻度滑轨,拖到哪档即刻经原生 `session.selectModel`
 * 提交(与官方 /model 弹窗共用同一份会话目录 store,两边实时互通)。只在
 * 当前模型声明了可选档位(`reasoning.efforts`)时出现,别的模型零占位。
 *
 * 服务获取全部惰性:0.1.2 起 `sessions`/`modelDirectories` 在插件客户端
 * apply 之后才注册,install 时捕获会永远 undefined(见 0.1.2 审计)。
 * `directoryFor` 对被寻址子代理会话抛错——原生模型座在那里同样不可用,
 * 捕获后保持隐藏即为对齐。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/think-effort
 */

import { createElement as h, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useStore } from './store.ts'
import type { Props } from './store.ts'

/** 原生 ui-model-selection 会话目录的结构面(按需最小声明)。 */
type EffortInfo = { id: string; name: string; description?: string }
type ReasoningInfo = { efforts: readonly EffortInfo[]; defaultEffort?: string }
type DirectoryModel = { id: string; name?: string; reasoning?: ReasoningInfo }
type DirectoryState = {
  current: { provider: string; model: string; reasoningEffort?: string } | null
  groups: readonly { id: string; models: readonly DirectoryModel[] }[]
  status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error'
  error: string | null
}
type SessionModelDirectory = {
  store: { getSnapshot(): DirectoryState; subscribe(callback: () => void): () => void }
  select(selection: { provider: string; model: string; reasoningEffort?: string }): Promise<void>
}
/** `ctx.modelDirectories`(原生 ModelDirectoryResolver)的最小面。 */
export type ModelDirectoriesService = { directoryFor(sessionId: string): SessionModelDirectory }

/** 组件外源:全部惰性 getter + index.ts 的 boot-order 安全订阅。 */
export type ThinkEffortSources = {
  sessions: () => { list?: { getSnapshot(): { current?: string } } } | undefined
  directories: () => ModelDirectoriesService | undefined
  lazySubscribe: (callback: () => void) => () => void
}

/** pi-ai 档位的既知梯度;未知 id 排在已知之后、保持目录给出的顺序。 */
const LEVEL_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const LEVEL_LABEL: Record<string, string> = {
  off: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '拉满',
}
const LEVEL_GLYPH: Record<string, string> = {
  off: '关', minimal: '微', low: '低', medium: '中', high: '高', xhigh: '超', max: '满',
}

/** 一个滑轨停靠点;`effort` 为 undefined 表示"交还 provider 默认"。 */
type Stop = { effort: string | undefined; label: string; glyph: string }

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
    ...(reasoning.defaultEffort === undefined ? [{ effort: undefined, label: '默认', glyph: '默' }] : []),
    ...ordered.map(effort => ({
      effort: effort.id,
      label: LEVEL_LABEL[effort.id] ?? effort.name,
      glyph: LEVEL_GLYPH[effort.id] ?? (effort.name || effort.id).slice(0, 1),
    })),
  ]
}

/** 12px 仪表盘图标,匹配输入栏图标字号。 */
function gaugeIcon(): ReactNode {
  return h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', 'aria-hidden': true },
    h('path', { d: 'M2.5 11.5a6 6 0 1 1 11 0', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
    h('path', { d: 'M8 9.5L11 5.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
    h('circle', { cx: 8, cy: 9.5, r: 1.1, fill: 'currentColor' }))
}

/** 输入栏思考强度座(注册进 `conversation.input.right`,紧贴模型座)。 */
export function ThinkEffortSeat(props: { store: Props['store']; sources: ThinkEffortSources }): ReactNode {
  const snapshot = useStore(props.store)
  const enabled = snapshot.value?.uiOptimize === true && snapshot.value?.optThinkEffort !== false
  const [sessionId, setSessionId] = useState<string | undefined>(undefined)
  const [tick, setTick] = useState(0)
  const directoryRef = useRef<SessionModelDirectory | undefined>(undefined)
  const [open, setOpen] = useState(false)
  /** 拖动中的预览停靠点;null = 没在拖。 */
  const [drag, setDrag] = useState<number | null>(null)
  /** 已提交、等待 host 回执的停靠点;RPC 往返期间钉住滑块不回跳。 */
  const [pending, setPending] = useState<number | null>(null)
  const rootRef = useRef<HTMLSpanElement | null>(null)

  // 跟随当前会话。
  useEffect(() => {
    if (!enabled) return undefined
    return props.sources.lazySubscribe(() => {
      setSessionId(props.sources.sessions()?.list?.getSnapshot().current)
    })
  }, [enabled])

  // 绑定该会话的共享模型目录;服务未起时限次补试(同 lazySubscribe 节奏)。
  useEffect(() => {
    directoryRef.current = undefined
    setOpen(false)
    setDrag(null)
    setPending(null)
    setTick(t => (t + 1) & 0xffff)
    if (!enabled || sessionId === undefined) return undefined
    let unsubscribe: (() => void) | undefined
    let timer: ReturnType<typeof setInterval> | undefined
    const attach = (): boolean => {
      const service = props.sources.directories()
      if (service === undefined) return false
      try {
        const directory = service.directoryFor(sessionId)
        directoryRef.current = directory
        unsubscribe = directory.store.subscribe(() => { setTick(t => (t + 1) & 0xffff) })
      } catch { /* 子代理等不可选会话:保持隐藏 */ }
      setTick(t => (t + 1) & 0xffff)
      return true
    }
    if (!attach()) {
      let tries = 0
      timer = setInterval(() => {
        tries += 1
        if (attach() || tries > 240) {
          clearInterval(timer)
          timer = undefined
        }
      }, 500)
    }
    return () => {
      unsubscribe?.()
      if (timer !== undefined) clearInterval(timer)
    }
  }, [enabled, sessionId])

  // 弹层外点 / Esc 关闭。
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

  const state = directoryRef.current?.store.getSnapshot()
  const current = state?.current ?? null
  const model = current === null
    ? undefined
    : state?.groups.find(group => group.id === current.provider)?.models.find(m => m.id === current.model)
  const reasoning = model?.reasoning
  const stops = reasoning === undefined ? [] : stopsOf(reasoning)
  const effective = current?.reasoningEffort ?? reasoning?.defaultEffort
  const storeIndex = stops.findIndex(stop => stop.effort === effective)
  const busy = state?.status === 'selecting'

  // host 回执(或失败)后解除钉住,滑块交还 store 真值。
  useEffect(() => {
    if (pending === null || state === undefined) return
    if (state.status === 'selecting') return
    if (storeIndex === pending || state.status === 'error') setPending(null)
  }, [tick, pending])

  if (!enabled || state === undefined || current === null || reasoning === undefined || stops.length === 0) return null

  const shownIndex = drag ?? pending ?? (storeIndex === -1 ? 0 : storeIndex)
  const shown = stops[shownIndex] ?? stops[0]

  const commit = (index: number): void => {
    const stop = stops[index]
    setDrag(null)
    if (stop === undefined || busy || stop.effort === effective) return
    setPending(index)
    void directoryRef.current?.select({
      provider: current.provider,
      model: current.model,
      ...(stop.effort === undefined ? {} : { reasoningEffort: stop.effort }),
    }).catch(() => { /* 失败已落在目录 store 的 error 上,弹层直接显示 */ })
  }

  return h('span', { className: 'yp-think', ref: rootRef },
    h('button', {
      type: 'button',
      className: 'yp-think-pill',
      title: '思考强度',
      'aria-label': `思考强度:${shown?.label ?? '未知'}`,
      'aria-expanded': open,
      onClick: () => { setOpen(value => !value) },
    }, gaugeIcon(), h('span', { className: 'yp-think-glyph' }, shown?.glyph ?? '?')),
    open
      ? h('div', { className: 'yp-think-pop', role: 'group', 'aria-label': '思考强度' },
          h('div', { className: 'yp-think-head' },
            h('span', { className: 'yp-think-title' }, '思考强度'),
            h('span', { className: 'yp-think-cur' }, shown?.label ?? '未知')),
          h('div', { className: 'yp-think-slide' },
            h('div', { className: 'yp-think-rail' },
              h('div', { className: 'yp-think-fill', style: { width: `${(shownIndex / Math.max(stops.length - 1, 1)) * 100}%` } }),
              ...stops.map((stop, index) => h('span', {
                key: `dot:${stop.effort ?? 'default'}`,
                className: `yp-think-dot${index <= shownIndex ? ' is-passed' : ''}${index === shownIndex ? ' is-under' : ''}`,
                style: { left: `${(index / Math.max(stops.length - 1, 1)) * 100}%` },
              })),
              h('span', {
                className: 'yp-think-knob',
                style: { left: `${(shownIndex / Math.max(stops.length - 1, 1)) * 100}%` },
              })),
            h('input', {
              type: 'range',
              className: 'yp-think-slider',
              min: 0,
              max: stops.length - 1,
              step: 1,
              value: shownIndex,
              disabled: busy,
              'aria-valuetext': shown?.label,
              onChange: (event: { target: { value: string } }) => { setDrag(Number(event.target.value)) },
              onPointerUp: (event: { currentTarget: { value: string } }) => { commit(Number(event.currentTarget.value)) },
              onKeyUp: (event: { currentTarget: { value: string } }) => { commit(Number(event.currentTarget.value)) },
            })),
          h('div', { className: 'yp-think-stops' }, ...stops.map((stop, index) => h('button', {
            key: stop.effort ?? 'default',
            type: 'button',
            className: `yp-think-stop${index === shownIndex ? ' is-active' : ''}`,
            disabled: busy,
            onClick: () => { commit(index) },
          }, stop.label))),
          state.status === 'error' && state.error !== null
            ? h('p', { className: 'yp-think-err' }, state.error)
            : null)
      : null)
}
