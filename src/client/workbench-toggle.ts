/**
 * Header 工作台 button — registered into DSH's
 * `conversation.session.header.utilities` slot (the top-right row the
 * Session-log button lives in), styled like its neighbors. Clicking it
 * dispatches {@link WB_TOGGLE_EVENT}; the workbench panel owns the actual
 * open/close state and slides on the sidebar curve. Renders nothing while the
 * 文件工作台 feature is off, so the row stays clean.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-toggle
 */

import { createElement as h } from 'react'
import type { ReactNode } from 'react'
import { useStore } from './store.ts'
import type { Props } from './store.ts'
import { WB_TOGGLE_EVENT } from './workbench.ts'

/** 16px panel-with-right-column glyph, matching the header's 12px icon scale. */
function panelIcon(): ReactNode {
  return h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', 'aria-hidden': true },
    h('rect', { x: 2, y: 3, width: 12, height: 10, rx: 1.5, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 }),
    h('path', { d: 'M9.8 3v10', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 }))
}

/** The header 工作台 toggle. */
export function WorkbenchToggle(props: Props): ReactNode {
  const snapshot = useStore(props.store)
  if (snapshot.value?.workbenchEnabled !== true) return null
  return h('button', {
    type: 'button',
    className: 'yp-wbtoggle',
    title: '打开 / 收起工作台(文件 / Git / 浏览器 / 终端 / 产物)',
    onClick: () => { window.dispatchEvent(new Event(WB_TOGGLE_EVENT)) },
  }, h('span', null, '工作台'), panelIcon())
}
