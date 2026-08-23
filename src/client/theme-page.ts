/**
 * 「星露谷主题」settings page — the two sub-toggles (pixel font / pixel
 * cursor) plus an asset probe: the game art is generated locally by
 * `scripts/stardew-theme-assets.py` (never shipped), so a missing
 * `theme-assets/` directory is the one setup step worth surfacing.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/theme-page
 */

import { createElement as h, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useStore } from './store.ts'
import type { Props } from './store.ts'
import type { ToolsSettings } from '../settings.ts'
import { Toggle } from './ui.ts'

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

/** The 星露谷主题 settings section. */
export function ThemePage(props: Props): ReactNode {
  const snapshot = useStore(props.store)
  const [err, setErr] = useState('')
  const [assets, setAssets] = useState<'ok' | 'missing' | undefined>(undefined)
  useEffect(() => {
    let alive = true
    void fetch('/ypuddin/theme-asset/frame-menu.png', { method: 'HEAD' })
      .then(res => { if (alive) setAssets(res.ok ? 'ok' : 'missing') })
      .catch(() => { if (alive) setAssets('missing') })
    return () => { alive = false }
  }, [])
  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, '星露谷主题'),
    h('p', { className: 'yp-intro' }, '亮色是白天的农场,暗色是夜里的谷——跟随原生「外观」设置切换。'),
    snapshot.hint === 'restart' ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status' }, '运行中的 DSH 还是旧版插件,重启 DSH 后这些设置才能保存。') : null,
    err.length > 0 ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status' }, `保存失败:${err}`) : null,
    assets === 'missing' ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status' },
      '未找到主题素材:在 DSH 这台机器上运行插件仓库的 scripts/stardew-theme-assets.py 生成到 profile 的 theme-assets/,配色仍生效,但木框、字体等素材不显示。') : null,
    h(ToggleRow, { store: props.store, label: '像素字体', hint: '全界面换用缝合像素字体(含中文;代码区保持等宽)。', field: 'themePixelFont', onError: setErr }),
    h(ToggleRow, { store: props.store, label: '像素光标', hint: '鼠标指针换成游戏里的箭头和手型。', field: 'themeCursor', onError: setErr }))
}
