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
  field: 'optStatsWide' | 'optChatNav' | 'optStatsLive' | 'optNoAutoOpen'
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
  const [draft, setDraft] = useState(String(saved))
  const [dirty, setDirty] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | undefined>(undefined)
  // Follow the stored value until the user starts editing (another surface may
  // change it); once dirty, leave their in-progress text alone.
  useEffect(() => { if (!dirty) setDraft(String(saved)) }, [saved, dirty])

  const save = async (): Promise<void> => {
    const mb = Number(draft)
    if (!Number.isInteger(mb) || mb < 0 || mb > 200) {
      setNotice({ kind: 'error', text: '请输入 0–200 之间的整数(MB);0 表示恢复 DSH 默认上限。' })
      return
    }
    const failure = await props.store.save({ imageMaxMb: mb })
    if (failure !== undefined) {
      setNotice({ kind: 'error', text: failure })
      return
    }
    setDirty(false)
    setNotice({ kind: 'ok', text: mb === 0 ? '已恢复 DSH 默认上限,重启 DSH 后生效。' : `已保存(单张上限 ${String(mb)}MB),重启 DSH 后生效。` })
  }

  if (snapshot.status === 'loading') {
    return h('section', { className: 'yp-section' },
      h('h2', { className: 'yp-heading' }, '原生功能优化'),
      h('p', { className: 'yp-intro', role: 'status' }, '正在读取……'))
  }

  const setErr = (text: string): void => { setNotice(text.length > 0 ? { kind: 'error', text } : undefined) }

  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, '原生功能优化'),
    h('p', { className: 'yp-intro' }, '对 DSH 原生行为的替代与放宽,按项启停。开关即时生效;图片上限写入 profile 补丁层,重启 DSH 后生效。'),
    h('div', { className: 'yp-fields' },
      h(SwitchRow, {
        store: props.store, field: 'optStatsWide', label: '状态行加宽',
        hint: '输入框下的会话统计行不再受窄列宽限制,长行一行放下不截断。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optChatNav', label: '对话导航栏',
        hint: '页面左缘的细导航条:每条用户消息一个刻度,悬浮看内容,点击跳转到该轮。',
        onError: setErr,
      }),
      h(SwitchRow, {
        store: props.store, field: 'optStatsLive', label: '状态栏动态化',
        hint: '流式思考/输出期间,统计行的 LLM 时间每秒走字,输出 token 与 tok/s 按流式文本实时估算(≈ 标记);每步结束自动换回精确值。',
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
          'DSH 默认单张图片上限:旧版 3.5MB;0.1.1 起 20MB 且入库时会压缩到 2048px/4MB。填入 MB 值即可解锁(同时放宽像素/尺寸/聚合上限,并保留原图不被压缩);填 0 恢复默认。上限 200MB。')),
    ),
    h('div', { className: 'yp-footer' },
      h('p', { className: 'yp-notice', 'data-kind': notice?.kind === 'error' ? 'error' : undefined, role: 'status' },
        snapshot.hint === 'restart'
          ? '插件已更新,重启 DSH 后生效。'
          : (writable ? (notice?.text ?? '') : '连接不可用,暂时无法修改。')),
      h('button', { type: 'button', className: 'yp-save', disabled: !writable, onClick: () => { void save() } }, '保存')),
  )
}
