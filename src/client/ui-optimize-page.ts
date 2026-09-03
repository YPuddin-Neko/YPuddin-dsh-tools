/**
 * 原生功能优化 settings page: per-item switches for the tweaks bundled under
 * the `uiOptimize` feature — 状态行加宽 / 官方导航栏优化 / 状态栏动态化
 * (browser-side, apply live) — plus the single-image send cap (`imageMaxMb`,
 * a cordis patch-layer edit that needs a DSH restart). The directory-picker
 * swap has no row here: it simply rides the feature's master switch.
 * Registered only while the feature is on (the card chip is the way in).
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/ui-optimize-page
 */

import { createElement as h, useEffect, useState } from 'react'
import { useStore } from './store.ts'
import type { Props, ToolsSettings } from './store.ts'
import { Toggle } from './ui.ts'

/** One live-apply switch row (label + hint + right-aligned switch). */
function SwitchRow(props: {
  store: Props['store']
  field: 'optStatsWide' | 'optRailAnim' | 'optStatsLive' | 'optNoAutoOpen' | 'optThinkEffort' | 'deckSyncEnabled'
  label: string
  hint: string
  /** Fields that default OFF check on explicit true (the live tweaks default on). */
  defaultOff?: boolean
  onError: (message: string) => void
}): ReturnType<typeof h> {
  const snapshot = useStore(props.store)
  // An old host that predates the field behaves as "on" (the pre-split bundle);
  // default-off fields (new behavior overrides) require an explicit true.
  const checked = props.defaultOff === true
    ? snapshot.value?.[props.field] === true
    : snapshot.value?.[props.field] !== false
  const [saving, setSaving] = useState(false)
  const flip = async (next: boolean): Promise<void> => {
    setSaving(true)
    try {
      const failure = await props.store.save({ [props.field]: next } as Partial<ToolsSettings>)
      props.onError(failure ?? '')
    } finally {
      setSaving(false)
    }
  }
  return h('div', { className: 'yp-field', style: { flexDirection: 'row', alignItems: 'center', gap: '12px' } },
    h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' } },
      h('span', { className: 'yp-label' }, props.label),
      h('p', { className: 'yp-hint', style: { margin: 0 } }, props.hint)),
    h(Toggle, { checked, disabled: !snapshot.writable || saving, onChange: (value: boolean) => { void flip(value) } }))
}

/** One instant-save dropdown row (label + hint + right-aligned select). */
function SelectRow(props: {
  store: Props['store']
  label: string
  hint: string
  value: string
  options: readonly { value: string; label: string }[]
  patchOf: (value: string) => Partial<ToolsSettings>
  onError: (message: string) => void
}): ReturnType<typeof h> {
  const snapshot = useStore(props.store)
  const [saving, setSaving] = useState(false)
  const pick = async (value: string): Promise<void> => {
    setSaving(true)
    try {
      const failure = await props.store.save(props.patchOf(value))
      props.onError(failure ?? '')
    } finally {
      setSaving(false)
    }
  }
  return h('div', { className: 'yp-field', style: { flexDirection: 'row', alignItems: 'center', gap: '12px' } },
    h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' } },
      h('span', { className: 'yp-label' }, props.label),
      h('p', { className: 'yp-hint', style: { margin: 0 } }, props.hint)),
    h('select', {
      className: 'yp-input',
      style: { maxWidth: '220px' },
      value: props.value,
      disabled: !snapshot.writable || saving,
      onChange: (event: { currentTarget: { value: string } }) => { void pick(event.currentTarget.value) },
    }, ...props.options.map(option => h('option', { key: option.value, value: option.value }, option.label))))
}

/** 子代理档位下拉的选项(空=不干预)。 */
const SUB_EFFORT_OPTIONS = [
  { value: '', label: '不干预' },
  { value: 'off', label: '关闭' },
  { value: 'minimal', label: '极低' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'xhigh', label: '超高' },
  { value: 'max', label: '拉满' },
] as const

/** The 原生功能优化 page: per-item switches + image-cap input. */
export function UiOptimizePage(props: Props) {
  const snapshot = useStore(props.store)
  const writable = snapshot.writable && snapshot.status === 'ready'
  const saved = snapshot.value?.imageMaxMb ?? 0
  const savedTimeout = snapshot.value?.llmIdleTimeoutSec ?? 0
  const savedDeckProvider = snapshot.value?.deckSyncProvider ?? 'llama'
  const [draft, setDraft] = useState(String(saved))
  const [dirty, setDirty] = useState(false)
  const [timeoutDraft, setTimeoutDraft] = useState(String(savedTimeout))
  const [timeoutDirty, setTimeoutDirty] = useState(false)
  const [deckProvDraft, setDeckProvDraft] = useState(savedDeckProvider)
  const [deckProvDirty, setDeckProvDirty] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | undefined>(undefined)
  // Follow the stored value until the user starts editing (another surface may
  // change it); once dirty, leave their in-progress text alone.
  useEffect(() => { if (!dirty) setDraft(String(saved)) }, [saved, dirty])
  useEffect(() => { if (!timeoutDirty) setTimeoutDraft(String(savedTimeout)) }, [savedTimeout, timeoutDirty])
  useEffect(() => { if (!deckProvDirty) setDeckProvDraft(savedDeckProvider) }, [savedDeckProvider, deckProvDirty])

  const save = async (): Promise<void> => {
    const mb = Number(draft)
    if (!Number.isInteger(mb) || mb < 0 || mb > 200) {
      setNotice({ kind: 'error', text: '请输入 0–200 之间的整数(MB);0 表示恢复 DSH 默认上限。' })
      return
    }
    const sec = Number(timeoutDraft)
    if (!Number.isInteger(sec) || sec < 0 || sec > 86400) {
      setNotice({ kind: 'error', text: '超时请输入 0–86400 之间的整数(秒);0 表示恢复 DSH 默认 300 秒。' })
      return
    }
    const deckProvider = deckProvDraft.trim()
    if (deckProvider.length === 0) {
      setNotice({ kind: 'error', text: 'llm-deck provider 键不能为空(默认 llama)。' })
      return
    }
    const failure = await props.store.save({ imageMaxMb: mb, llmIdleTimeoutSec: sec, deckSyncProvider: deckProvider })
    if (failure !== undefined) {
      setNotice({ kind: 'error', text: failure })
      return
    }
    setDirty(false)
    setTimeoutDirty(false)
    setDeckProvDirty(false)
    setNotice({ kind: 'ok', text: '已保存;超时与 llm-deck 同步即时生效,图片上限重启 DSH 后生效。' })
  }

  if (snapshot.status === 'loading') {
    return h('section', { className: 'yp-section' },
      h('h2', { className: 'yp-heading' }, '原生功能优化'),
      h('p', { className: 'yp-intro', role: 'status' }, '正在读取……'))
  }

  const setErr = (text: string): void => { setNotice(text.length > 0 ? { kind: 'error', text } : undefined) }

  const subProvider = snapshot.value?.subProvider ?? ''
  const subModel = snapshot.value?.subModel ?? ''
  const subRouteValue = subProvider.length > 0 && subModel.length > 0 ? `${subProvider}/${subModel}` : ''
  const subRouteOptions = [
    { value: '', label: '继承父会话' },
    ...snapshot.visionCatalog.map(entry => ({ value: `${entry.provider}/${entry.model}`, label: entry.label })),
    ...subRouteValue !== '' && !snapshot.visionCatalog.some(entry => `${entry.provider}/${entry.model}` === subRouteValue)
      ? [{ value: subRouteValue, label: `${subRouteValue}(目录外)` }]
      : [],
  ]

  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, '原生功能优化'),
    h('p', { className: 'yp-intro' }, '按项启停;开关即时生效,补丁层项需重启。'),
    h('div', { className: 'yp-fields' },
      h(SwitchRow, {
        store: props.store, field: 'optStatsWide', label: '状态行加宽',
        hint: '输入框下的会话统计行不再受窄列宽限制,长行一行放下不截断。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optRailAnim', label: '官方导航栏优化',
        hint: '给 DSH 内置的轮次导航栏(对话区右缘)加上插件版增强:悬停 dock 涟漪(刻度放大变色、相邻按距离跟随、回弹曲线)、未加载刻度观感拉平、预览卡片底部补该轮日期时间;关闭恢复官方原生观感。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optStatsLive', label: '状态栏动态化',
        hint: '运行时统计行实时走字、token 按流式估算(≈);每步结束换回精确值。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optNoAutoOpen', label: '禁用启动自动打开浏览器', defaultOff: true,
        hint: '等效常驻 --no-open,下次启动生效;关闭本开关时可能当场弹一次浏览器。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optThinkEffort', label: '模型与思考强度座',
        hint: '顶替输入栏原生模型座:一个入口,上面滑轨调思考强度、下面选模型;关闭恢复原生模型座。',
        onError: setErr,
      }),
      h('label', { className: 'yp-field' },
        h('span', { className: 'yp-label' }, '解锁发送图片大小上限'),
        h('input', {
          className: 'yp-input', type: 'number', min: 0, max: 200, step: 1,
          style: { maxWidth: '160px' }, value: draft, disabled: !writable,
          placeholder: '0',
          onChange: (event: { currentTarget: { value: string } }) => { setDirty(true); setDraft(event.currentTarget.value) },
        }),
        h('p', { className: 'yp-hint' },
          'DSH 默认单张 20MB 且入库压缩;填 MB 值解锁并保留原图,填 0 恢复默认(≤200MB)。')),
      h('label', { className: 'yp-field' },
        h('span', { className: 'yp-label' }, '模型流空闲超时(秒)'),
        h('input', {
          className: 'yp-input', type: 'number', min: 0, max: 86400, step: 1,
          style: { maxWidth: '160px' }, value: timeoutDraft, disabled: !writable,
          placeholder: '0',
          onChange: (event: { currentTarget: { value: string } }) => { setTimeoutDirty(true); setTimeoutDraft(event.currentTarget.value) },
        }),
        h('p', { className: 'yp-hint' },
          '多久没有新输出才判超时重试;本地慢模型调大。0 恢复 DSH 默认 300 秒;官方与全部自定义提供方统一生效,保存即生效。')),
      h(SwitchRow, {
        store: props.store, field: 'deckSyncEnabled', label: 'llm-deck 自动兼容', defaultOff: true,
        hint: '按 llm-deck 元数据自动维护下方 provider 的模型条目(可服务 id、思考档位、模态、上下文),每 5 分钟自愈;默认模型失效时跟随改指。关闭只停同步,不回收已写条目。',
        onError: setErr,
      }),
      h('label', { className: 'yp-field' },
        h('span', { className: 'yp-label' }, 'llm-deck provider 键'),
        h('input', {
          className: 'yp-input', type: 'text',
          style: { maxWidth: '160px' }, value: deckProvDraft, disabled: !writable,
          placeholder: 'llama',
          onChange: (event: { currentTarget: { value: string } }) => { setDeckProvDirty(true); setDeckProvDraft(event.currentTarget.value) },
        }),
        h('p', { className: 'yp-hint' },
          '要同步的 llm-pi-ai provider 键名(其 baseURL 指向 llm-deck)。')),
      h(SelectRow, {
        store: props.store,
        label: '子代理模型',
        hint: '委派出去的子代理固定用这个模型;不选=继承父会话。写补丁层,热重载,新委派生效。',
        value: subRouteValue,
        options: subRouteOptions,
        patchOf: (value: string) => {
          const slash = value.indexOf('/')
          return slash === -1
            ? { subProvider: '', subModel: '' }
            : { subProvider: value.slice(0, slash), subModel: value.slice(slash + 1) }
        },
        onError: setErr,
      }),
      h(SelectRow, {
        store: props.store,
        label: '子代理思考档位',
        hint: '子代理的默认思考强度;档位需其生效模型支持,不支持时该次委派会被原生校验拒绝。',
        value: snapshot.value?.subEffort ?? '',
        options: SUB_EFFORT_OPTIONS,
        patchOf: (value: string) => ({ subEffort: value } as Partial<ToolsSettings>),
        onError: setErr,
      }),
    ),
    h('div', { className: 'yp-footer' },
      h('p', { className: 'yp-notice', 'data-kind': notice?.kind === 'error' ? 'error' : undefined, role: 'status' },
        snapshot.hint === 'restart'
          ? '插件已更新,重启 DSH 后生效。'
          : (writable ? (notice?.text ?? '') : '连接不可用,暂时无法修改。')),
      h('button', { type: 'button', className: 'yp-save', disabled: !writable, onClick: () => { void save() } }, '保存')),
  )
}
