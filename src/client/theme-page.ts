/**
 * 「主题设置」settings page — the theme picker (fed by the client theme
 * registry) plus the active pack's own options. For 星露谷物语 that is the
 * two sub-toggles (pixel font / pixel cursor) and an asset probe: the game
 * art is generated locally by `scripts/stardew-theme-assets.py` (never
 * shipped), so a missing `theme-assets/stardew/` is the one setup step worth
 * surfacing.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/theme-page
 */

import { createElement as h, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useStore } from './store.ts'
import type { Props } from './store.ts'
import type { ToolsSettings } from '../settings.ts'
import { Toggle } from './ui.ts'
import { YP_THEMES } from './themes.ts'

/** One label + hint + switch row. */
function ToggleRow(props: {
  store: Props['store']
  label: string
  hint: string
  field: 'themePixelFont' | 'themeCursor'
  onError: (message: string) => void
}): ReactNode {
  const snapshot = useStore(props.store)
  const [busy, setBusy] = useState(false)
  const checked = snapshot.value?.[props.field] !== false
  const flip = async (next: boolean): Promise<void> => {
    setBusy(true)
    try {
      const failure = await props.store.save({ [props.field]: next } as Partial<ToolsSettings>)
      props.onError(failure ?? '')
    } finally {
      setBusy(false)
    }
  }
  return h('div', { className: 'yp-field', style: { flexDirection: 'row', alignItems: 'center', gap: '12px' } },
    h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' } },
      h('span', { className: 'yp-label' }, props.label),
      h('p', { className: 'yp-hint', style: { margin: 0 } }, props.hint)),
    h(Toggle, { checked, disabled: !snapshot.writable || busy, onChange: (next: boolean) => { void flip(next) } }))
}

/** The 星露谷物语 pack's own rows (sub-toggles + asset probe). */
function StardewOptions(props: { store: Props['store']; onError: (message: string) => void }): ReactNode {
  const [assets, setAssets] = useState<'ok' | 'missing' | undefined>(undefined)
  useEffect(() => {
    let alive = true
    void fetch('/ypuddin/theme-asset/stardew/frame-menu.png', { method: 'HEAD' })
      .then(res => { if (alive) setAssets(res.ok ? 'ok' : 'missing') })
      .catch(() => { if (alive) setAssets('missing') })
    return () => { alive = false }
  }, [])
  return h('div', { style: { display: 'contents' } },
    assets === 'missing' ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status' },
      '未找到主题素材:在 DSH 这台机器上运行插件仓库的 scripts/stardew-theme-assets.py 生成到 profile 的 theme-assets/stardew/,配色仍生效,但木框、字体等素材不显示。') : null,
    h(ToggleRow, { store: props.store, label: '像素字体', hint: '全界面换用缝合像素字体(含中文;代码区保持等宽)。', field: 'themePixelFont', onError: props.onError }),
    h(ToggleRow, { store: props.store, label: '像素光标', hint: '鼠标指针换成游戏里的箭头和手型。', field: 'themeCursor', onError: props.onError }))
}

/** The 主题设置 settings section. */
export function ThemePage(props: Props): ReactNode {
  const snapshot = useStore(props.store)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const active = snapshot.value?.themeActive ?? 'stardew'
  const pick = async (id: string): Promise<void> => {
    setBusy(true)
    try {
      const failure = await props.store.save({ themeActive: id })
      setErr(failure ?? '')
    } finally {
      setBusy(false)
    }
  }
  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, '主题设置'),
    h('p', { className: 'yp-intro' }, '整套面板换装;亮/暗观感跟随原生「外观」设置切换。'),
    snapshot.hint === 'restart' ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status' }, '运行中的 DSH 还是旧版插件,重启 DSH 后这些设置才能保存。') : null,
    err.length > 0 ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status' }, `保存失败:${err}`) : null,
    h('div', { className: 'yp-field', style: { flexDirection: 'row', alignItems: 'center', gap: '12px' } },
      h('span', { className: 'yp-label', style: { flex: 1 } }, '当前主题'),
      h('select', {
        className: 'yp-input',
        value: active,
        disabled: !snapshot.writable || busy,
        style: { flex: '0 0 180px' },
        onChange: (event: { currentTarget: { value: string } }) => { void pick(event.currentTarget.value) },
      }, YP_THEMES.map(theme => h('option', { key: theme.id, value: theme.id }, theme.label)))),
    active === 'stardew' ? h(StardewOptions, { store: props.store, onError: setErr }) : null)
}
