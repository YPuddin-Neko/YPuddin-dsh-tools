/**
 * 宠物设置 settings page — appearance and placement only (size / opacity /
 * state badge / reset position). Blink, tail wag, and gaze are the pet's
 * character, not configuration. Sliders commit on release and SURFACE the
 * host's rejection (an old host that predates a field says so instead of
 * silently snapping back). Registered only while the pet is on.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/pet-page
 */

import { createElement as h, useState } from 'react'
import type { ReactNode } from 'react'
import { useStore, RemoteAccessStore } from './store.ts'
import type { Props } from './store.ts'
import { PET_RESET_EVENT } from './pet.ts'

/** Change handler shape for the plain inputs below. */
type ValueEvent = { currentTarget: { value: string } }

const ROW = { display: 'flex', alignItems: 'center', gap: '12px', padding: '9px 0', borderTop: '1px solid var(--dsw-alias-border-l2)' } as const
const NAME = { flex: '0 0 min(130px, 32%)', fontSize: '13px' } as const

/** One slider row: local value while dragging, saved on release, rejection shown. */
function SliderRow(props: {
  store: RemoteAccessStore
  label: string
  field: 'petSize' | 'petOpacity'
  min: number
  max: number
  step: number
  unit: string
  fallback: number
  onError: (message: string) => void
}): ReactNode {
  const snapshot = useStore(props.store)
  const saved = snapshot.value?.[props.field]
  const [local, setLocal] = useState<number | undefined>(undefined)
  const value = local ?? (typeof saved === 'number' ? saved : props.fallback)
  const commit = (): void => {
    if (local === undefined) return
    const next = local
    setLocal(undefined)
    void props.store.save({ [props.field]: next }).then((message) => { props.onError(message ?? '') })
  }
  return h('div', { style: ROW },
    h('span', { style: NAME }, props.label),
    h('input', {
      type: 'range', min: props.min, max: props.max, step: props.step, value,
      style: { flex: 1, minWidth: 0 }, disabled: !snapshot.writable,
      onChange: (e: ValueEvent) => setLocal(Number(e.currentTarget.value)),
      onMouseUp: commit, onTouchEnd: commit, onKeyUp: commit, onBlur: commit,
    }),
    h('span', { style: { flex: '0 0 64px', fontSize: '12px', opacity: 0.7, textAlign: 'right' } }, `${String(value)}${props.unit}`))
}

/** The 宠物设置 page. */
export function PetPage(props: Props): ReactNode {
  const snapshot = useStore(props.store)
  const [err, setErr] = useState('')
  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, '宠物设置'),
    h('p', { className: 'yp-intro' }, '她住在页面右下角(可拖动)。调整即时生效。'),
    snapshot.hint === 'restart' ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status' }, '运行中的 DSH 还是旧版插件,重启 DSH 后这些设置才能保存。') : null,
    err.length > 0 ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status' }, `保存失败:${err}`) : null,
    h(SliderRow, { store: props.store, label: '大小', field: 'petSize', min: 120, max: 600, step: 10, unit: 'px', fallback: 320, onError: setErr }),
    h(SliderRow, { store: props.store, label: '不透明度', field: 'petOpacity', min: 20, max: 100, step: 5, unit: '%', fallback: 100, onError: setErr }),
    h('div', { style: { ...ROW, borderBottom: '1px solid var(--dsw-alias-border-l2)' } },
      h('span', { style: NAME }, '位置'),
      h('span', { style: { flex: 1, fontSize: '12px', opacity: 0.6 } }, '拖动过的位置会被记住'),
      h('button', {
        className: 'yp-save',
        onClick: () => { window.dispatchEvent(new Event(PET_RESET_EVENT)) },
      }, '重置到右下角')),
  )
}
