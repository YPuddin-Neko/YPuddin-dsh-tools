/**
 * 视觉功能 settings page: a global vision-model selector plus a per-model vision
 * toggle for every configured model. Registered only while the vision feature
 * is on (the card chip is the way in). The catalog rides the config-route
 * snapshot; each change saves immediately.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/vision
 */

import { createElement, useState } from 'react'
import { useStore } from './store.ts'
import type { Props } from './store.ts'
import { Toggle } from './ui.ts'

/** The 视觉功能 page: global vision model + per-model toggles. */
export function VisionPage(props: Props) {
  const snapshot = useStore(props.store)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | undefined>(undefined)
  const writable = snapshot.writable && snapshot.status === 'ready'
  const value = snapshot.value
  const catalog = snapshot.visionCatalog
  const marked = new Set(value?.visionModels ?? [])
  const globalModel = value?.visionGlobalModel ?? ''
  const setGlobal = async (key: string) => {
    const failure = await props.store.save({ visionGlobalModel: key })
    setNotice(failure ? { kind: 'error', text: failure } : { kind: 'ok', text: '已保存。' })
  }
  const toggleModel = async (key: string, on: boolean) => {
    const next = new Set(marked)
    if (on) next.add(key); else next.delete(key)
    const failure = await props.store.save({ visionModels: [...next] })
    setNotice(failure ? { kind: 'error', text: failure } : { kind: 'ok', text: '已保存。' })
  }
  if (snapshot.status === 'loading') {
    return createElement('section', { className: 'yp-section' }, createElement('h2', { className: 'yp-heading' }, '视觉功能'), createElement('p', { className: 'yp-intro', role: 'status' }, '正在读取……'))
  }
  const fieldStyle = { display: 'grid', gap: '6px', marginTop: '4px' }
  return createElement('section', { className: 'yp-section' },
    createElement('h2', { className: 'yp-heading' }, '视觉功能'),
    createElement('p', { className: 'yp-intro' }, '为已添加的模型单独开启视觉;当不支持视觉的模型收到图片时,自动改用下面选定的全局视觉模型作答。'),
    createElement('label', { style: fieldStyle },
      createElement('span', { className: 'yp-label' }, '全局视觉模型'),
      createElement('select', {
        className: 'yp-input', value: globalModel, disabled: !writable,
        onChange: (event: { currentTarget: { value: string } }) => { void setGlobal(event.currentTarget.value) },
      },
        createElement('option', { value: '' }, '（未选择 · 关闭自动改道）'),
        ...catalog.map(entry => createElement('option', { key: entry.key, value: entry.key }, entry.label)),
      ),
    ),
    catalog.length === 0
      ? createElement('p', { className: 'yp-hint', style: { marginTop: '14px' } }, '尚未添加任何自定义模型。请先在「设置 → 模型」里添加提供方和模型。')
      : createElement('div', { style: { marginTop: '14px' } },
        createElement('span', { className: 'yp-label' }, '各模型视觉开关'),
        createElement('div', { style: { marginTop: '4px' } },
          ...catalog.map(entry => createElement('div', { key: entry.key, className: 'yp-vmrow' },
            createElement('span', { className: 'yp-vmlabel', title: entry.key }, entry.label),
            createElement(Toggle, { checked: marked.has(entry.key), disabled: !writable, onChange: (on) => { void toggleModel(entry.key, on) } }),
          )),
        ),
      ),
    createElement('p', { className: 'yp-hint', style: { marginTop: '12px' }, role: 'status' },
      snapshot.hint === 'restart' ? '插件已更新,重启 DSH 后生效。' : (notice?.text ?? '')),
  )
}
