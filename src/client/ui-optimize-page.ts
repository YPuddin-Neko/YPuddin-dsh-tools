/**
 * 原生功能优化 settings page: the assembly-level tweaks that back the
 * `uiOptimize` feature. Registered only while the feature is on (the card chip
 * is the way in). Today it explains the directory-picker swap and lets the user
 * raise DSH's 3.5MB single-image send cap (`imageMaxMb`). Both are cordis
 * patch-layer edits, so a change here takes effect after the next DSH restart.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/ui-optimize-page
 */

import { createElement, useEffect, useState } from 'react'
import { useStore } from './store.ts'
import type { Props } from './store.ts'

/** The 原生功能优化 page: directory-picker note + image-cap input. */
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
      setNotice({ kind: 'error', text: '请输入 0–200 之间的整数(MB);0 表示恢复 DSH 默认 3.5MB。' })
      return
    }
    const failure = await props.store.save({ imageMaxMb: mb })
    if (failure !== undefined) {
      setNotice({ kind: 'error', text: failure })
      return
    }
    setDirty(false)
    setNotice({ kind: 'ok', text: mb === 0 ? '已恢复默认(3.5MB),重启 DSH 后生效。' : `已保存(单张上限 ${String(mb)}MB),重启 DSH 后生效。` })
  }

  if (snapshot.status === 'loading') {
    return createElement('section', { className: 'yp-section' },
      createElement('h2', { className: 'yp-heading' }, '原生功能优化'),
      createElement('p', { className: 'yp-intro', role: 'status' }, '正在读取……'))
  }

  return createElement('section', { className: 'yp-section' },
    createElement('h2', { className: 'yp-heading' }, '原生功能优化'),
    createElement('p', { className: 'yp-intro' }, '对 DSH 原生行为的装配级替代与放宽。改动写入 profile 补丁层,重启 DSH 后生效。'),
    createElement('div', { className: 'yp-fields' },
      createElement('div', { className: 'yp-field' },
        createElement('span', { className: 'yp-label' }, '工作区目录选择网页化'),
        createElement('p', { className: 'yp-hint' }, '已随本功能开启:把宿主机原生目录弹窗换成页内浏览对话框,远端浏览器也能选目录、新建文件夹。')),
      createElement('label', { className: 'yp-field' },
        createElement('span', { className: 'yp-label' }, '解锁发送图片大小上限'),
        createElement('input', {
          className: 'yp-input', type: 'number', min: 0, max: 200, step: 1,
          style: { maxWidth: '160px' }, value: draft, disabled: !writable,
          placeholder: '0',
          onChange: (event: { currentTarget: { value: string } }) => { setDirty(true); setDraft(event.currentTarget.value) },
        }),
        createElement('p', { className: 'yp-hint' },
          'DSH 默认单张图片上限 3.5MB。填入更大的 MB 值即可解锁(同时放宽像素/尺寸/单条消息聚合上限,避免高分辨率图被卡);填 0 恢复默认。上限 200MB。')),
    ),
    createElement('div', { className: 'yp-footer' },
      createElement('p', { className: 'yp-notice', 'data-kind': notice?.kind === 'error' ? 'error' : undefined, role: 'status' },
        snapshot.hint === 'restart'
          ? '插件已更新,重启 DSH 后生效。'
          : (writable ? (notice?.text ?? '') : '连接不可用,暂时无法修改。')),
      createElement('button', { type: 'button', className: 'yp-save', disabled: !writable, onClick: () => { void save() } }, '保存')),
  )
}
