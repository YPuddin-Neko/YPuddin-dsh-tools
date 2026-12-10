/**
 * 原生功能优化 settings page: per-item switches for the tweaks bundled under
 * the `uiOptimize` feature — 官方导航栏优化 / 超长粘贴转附件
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
  field: 'optRailAnim' | 'optStickBottom' | 'optPasteFile' | 'optArchiveDelete' | 'optNoAutoOpen' | 'optThinkEffort' | 'modelProbe' | 'litePresetEnabled' | 'optRenderCompare' | 'optWorkspaceGuidance'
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
  { value: 'minimal', label: '超小杯(minimal)' },
  { value: 'low', label: '小杯(low)' },
  { value: 'medium', label: '中杯(medium)' },
  { value: 'high', label: '大杯(high)' },
  { value: 'xhigh', label: '超大杯(xhigh)' },
  { value: 'max', label: '特大杯(max)' },
] as const

/** The 原生功能优化 page: per-item switches + image-cap input. */
export function UiOptimizePage(props: Props) {
  const snapshot = useStore(props.store)
  const writable = snapshot.writable && snapshot.status === 'ready'
  const saved = snapshot.value?.imageMaxMb ?? 0
  const savedTimeout = snapshot.value?.llmIdleTimeoutSec ?? 0
  const [draft, setDraft] = useState(String(saved))
  const [dirty, setDirty] = useState(false)
  const [timeoutDraft, setTimeoutDraft] = useState(String(savedTimeout))
  const [timeoutDirty, setTimeoutDirty] = useState(false)
  const savedPasteChars = snapshot.value?.pasteFileChars ?? 4000
  const [pasteDraft, setPasteDraft] = useState(String(savedPasteChars))
  const [pasteDirty, setPasteDirty] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | undefined>(undefined)
  // Follow the stored value until the user starts editing (another surface may
  // change it); once dirty, leave their in-progress text alone.
  useEffect(() => { if (!dirty) setDraft(String(saved)) }, [saved, dirty])
  useEffect(() => { if (!timeoutDirty) setTimeoutDraft(String(savedTimeout)) }, [savedTimeout, timeoutDirty])
  useEffect(() => { if (!pasteDirty) setPasteDraft(String(savedPasteChars)) }, [savedPasteChars, pasteDirty])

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
    const chars = Number(pasteDraft)
    if (!Number.isInteger(chars) || chars < 500 || chars > 200_000) {
      setNotice({ kind: 'error', text: '转附件字数阈值请输入 500–200000 之间的整数。' })
      return
    }
    const failure = await props.store.save({ imageMaxMb: mb, llmIdleTimeoutSec: sec, pasteFileChars: chars })
    if (failure !== undefined) {
      setNotice({ kind: 'error', text: failure })
      return
    }
    setDirty(false)
    setTimeoutDirty(false)
    setPasteDirty(false)
    setNotice({ kind: 'ok', text: '已保存;超时与粘贴阈值即时生效,图片上限重启 DSH 后生效。' })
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
    ...snapshot.modelCatalog.map(entry => ({ value: `${entry.provider}/${entry.model}`, label: entry.label })),
    ...subRouteValue !== '' && !snapshot.modelCatalog.some(entry => `${entry.provider}/${entry.model}` === subRouteValue)
      ? [{ value: subRouteValue, label: `${subRouteValue}(目录外)` }]
      : [],
  ]

  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, '原生功能优化'),
    h('p', { className: 'yp-intro' }, '按项启停;开关即时生效,补丁层项需重启。'),
    h('div', { className: 'yp-fields' },
      h(SwitchRow, {
        store: props.store, field: 'optThinkEffort', label: '思考强度滑块',
        hint: '顶替输入栏原生模型座:一个入口,上面滑块调思考强度、下面选模型;关闭恢复原生模型座。'
          + '模型报的档位多于 DSH 的七个键时,滑块按模型自己的梯子出格,多出来的档借用最近的键(弹层里会说明借了哪一格)。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'litePresetEnabled', label: '轻量模式预设',
        hint: '给模式下拉加一个「轻量模式」：文件、Shell及后台任务收尾、产物交付、检索、技能、目标、网页、计划和同步委派。保留较短提示和输出预算，不默认加入后台代理管理与高级工具组。'
          + '具体开销取决于模型、宿主和启用的插件。'
          + '文件在 <DSH_HOME>/.agent-presets/yp-lite,删掉文件头那行标记就归你手改。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'modelProbe', label: '模型能力自动探测',
        hint: '自定义提供方里没写思考档位的模型,按端点返回的元数据(llm-deck、llama.cpp、OpenAI 风格清单)自动补齐;只补空缺,不覆盖手写配置。添加模型时自动探测;当时端点上还没加载的模型会按 1/5/15 分钟重试三次,之后可点滑块弹层里的刷新钮再探。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optRailAnim', label: '官方导航栏优化',
        hint: '给 DSH 内置的轮次导航栏(对话区右缘)加上插件版增强:悬停 dock 涟漪(刻度放大变色、相邻按距离跟随、回弹曲线)、未加载刻度观感拉平、预览卡片底部补该轮日期时间;关闭恢复官方原生观感。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optArchiveDelete', label: '已归档会话可删除',
        hint: '侧栏「视图选项 → 显示已归档」中,已归档行会增加「删除」,从硬盘删掉该会话目录并回收磁盘(两步确认,不可恢复;正在运行的会话拒绝删除)。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optPasteFile', label: '超长粘贴转附件',
        hint: '粘贴的文字超过下面的字数就自动变成 .txt 附件:模型只收到一行文件句柄和只读路径,'
          + '需要时用文件工具自己去读,不再一次性挤占上下文。剪贴板里带文件时交给原生处理。',
        onError: setErr,
      }),
      h('label', { className: 'yp-field' },
        h('span', { className: 'yp-label' }, '转附件字数阈值'),
        h('input', {
          className: 'yp-input', type: 'number', min: 500, max: 200000, step: 100,
          style: { maxWidth: '160px' }, value: pasteDraft, disabled: !writable,
          placeholder: '4000',
          onChange: (event: { currentTarget: { value: string } }) => { setPasteDirty(true); setPasteDraft(event.currentTarget.value) },
        }),
        h('p', { className: 'yp-hint' },
          '粘贴文字达到这个字数才转附件(默认 4000,约千把个 token);下限 500,再低正常的多行粘贴也会被转走。')),
      h(SwitchRow, {
        store: props.store, field: 'optNoAutoOpen', label: '禁用启动自动打开浏览器', defaultOff: true,
        hint: '等效常驻 --no-open,下次启动生效;关闭本开关时可能当场弹一次浏览器。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optWorkspaceGuidance', label: '标准模式工作区提示',
        hint: '提醒模型默认只在会话工作区新建和修改文件，出工作区先征得同意。此项不改变沙盒权限。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optRenderCompare', label: '渲染图文字对比', defaultOff: true,
        hint: '启用本地 PNG 比对工具：检查空白、透明边界和变化区域，只把文字结果送给模型。需要时可在工作区保存变化区的前后对照图，不自动发送。',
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
        h('span', { className: 'yp-label' }, '模型超时(秒)'),
        h('input', {
          className: 'yp-input', type: 'number', min: 0, max: 86400, step: 1,
          style: { maxWidth: '160px' }, value: timeoutDraft, disabled: !writable,
          placeholder: '0',
          onChange: (event: { currentTarget: { value: string } }) => { setTimeoutDirty(true); setTimeoutDraft(event.currentTarget.value) },
        }),
        h('p', { className: 'yp-hint' },
          '等首个 token 和等后续输出最多多久才判超时重试;本地慢模型调大。同时放宽 DSH 空闲看门狗、SDK 请求超时和 Node fetch 的响应头超时(默认 300 秒,预填长上下文时最先掐断的就是它)。0 恢复各自默认;官方与全部自定义提供方统一生效,保存即生效。')),
      h(SelectRow, {
        store: props.store,
        label: '子代理模型',
        hint: '委派出去的子代理固定用这个模型;不选=继承父会话。更新 Agent 预设,新建会话后生效。',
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
