/**
 * 原生功能优化 settings page: per-item switches for the tweaks bundled under
 * the `uiOptimize` feature — 状态行加宽 / 对话导航栏 (browser-side, apply
 * live) — plus the single-image send cap (`imageMaxMb`, a cordis patch-layer
 * edit that needs a DSH restart). The directory-picker swap has no row here:
 * it simply rides the feature's master switch. Registered only while the
 * feature is on (the card chip is the way in).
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
  field: 'optStatsWide' | 'optChatNav' | 'optRailAnim' | 'optRailTime' | 'optStatsLive' | 'optNoAutoOpen'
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
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | undefined>(undefined)
  // Follow the stored value until the user starts editing (another surface may
  // change it); once dirty, leave their in-progress text alone.
  useEffect(() => { if (!dirty) setDraft(String(saved)) }, [saved, dirty])
  useEffect(() => { if (!timeoutDirty) setTimeoutDraft(String(savedTimeout)) }, [savedTimeout, timeoutDirty])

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
    const failure = await props.store.save({ imageMaxMb: mb, llmIdleTimeoutSec: sec })
    if (failure !== undefined) {
      setNotice({ kind: 'error', text: failure })
      return
    }
    setDirty(false)
    setTimeoutDirty(false)
    setNotice({ kind: 'ok', text: '已保存;超时即时生效,图片上限重启 DSH 后生效。' })
  }

  if (snapshot.status === 'loading') {
    return h('section', { className: 'yp-section' },
      h('h2', { className: 'yp-heading' }, '原生功能优化'),
      h('p', { className: 'yp-intro', role: 'status' }, '正在读取……'))
  }

  const setErr = (text: string): void => { setNotice(text.length > 0 ? { kind: 'error', text } : undefined) }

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
        store: props.store, field: 'optRailAnim', label: '官方导航栏动画增强',
        hint: '给 DSH 内置的轮次导航栏(对话区右缘)加上插件版的 dock 涟漪:悬停刻度放大变色、相邻刻度按距离跟随、回弹曲线;关闭即恢复官方原生观感。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optRailTime', label: '官方导航栏预览时间',
        hint: '悬停预览卡片底部补一行该轮的日期时间(插件版导航栏同款),未加载的轮次也有;关闭恢复官方卡片。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optChatNav', label: '对话导航栏(插件版)', defaultOff: true,
        hint: 'DSH 已内置官方轮次导航栏(在对话区右缘)。本项在左缘额外显示插件版:每条用户消息一个刻度,悬浮看内容,点击跳转。默认关闭、用官方那条;想对比或偏好插件版就打开(两条一左一右不冲突)。',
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
    ),
    h('div', { className: 'yp-footer' },
      h('p', { className: 'yp-notice', 'data-kind': notice?.kind === 'error' ? 'error' : undefined, role: 'status' },
        snapshot.hint === 'restart'
          ? '插件已更新,重启 DSH 后生效。'
          : (writable ? (notice?.text ?? '') : '连接不可用,暂时无法修改。')),
      h('button', { type: 'button', className: 'yp-save', disabled: !writable, onClick: () => { void save() } }, '保存')),
  )
}
