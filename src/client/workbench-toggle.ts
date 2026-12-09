/**
 * 工作台的顶栏入口。0.1.5 起挂在 DSH 的 `conversation.session.header.corner`
 * 槽——就是原生右侧栏「展开侧栏」钮的位置(single 槽,priority 升序、最低者
 * 渲染;原生为 0,我们以 -100 顶替,注销即恢复原生钮,机制同模型座)。用户原话:
 * "官方的这个侧边栏功能太少了,当我们的侧边工作台启动后我想直接顶替掉官方这个,
 * 关闭就恢复官方的"。
 *
 * 外观照抄原生 ExpandButton:32×32 图标钮、官方 PanelLeft 图标水平镜像(分隔线
 * 在右),这样顶替前后同一个位置同一副面孔,只是点开的东西换成了工作台。打开态
 * 从工作台面板的 `data-open` 读(它是状态本体,这里不另存一份),按钮只 dispatch
 * {@link WB_TOGGLE_EVENT}。
 *
 * 0.1.3 及更早没有 corner 槽(slots.inject 静默等待、永不执行),那时仍走
 * utilities 行的带字按钮;后者在有 corner 槽的宿主上自己渲染 null。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-toggle
 */

import { createElement as h, Fragment, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useStore } from './store.ts'
import type { Props } from './store.ts'
import { WB_TOGGLE_EVENT } from './workbench.ts'
import { ActivityCorner, type ActivityNativeSidebar } from './activity-panel.ts'
import type { ActivityFeed } from './activity.ts'

/** corner 槽是 single:一个注册只渲染一个组件,所以活动钮和工作台钮由同一组件
 *  并排渲染——活动钮在左(用户指定),工作台钮在右。各自读自己的开关,关了的渲 null。 */
export interface CornerProps extends Props {
  feed?: ActivityFeed
  nativeSidebar?: () => ActivityNativeSidebar | undefined
}
export function CornerPair(props: CornerProps): ReactNode {
  const snapshot = useStore(props.store)
  return h(Fragment, null, h(ActivityCorner, props), snapshot.value?.workbenchEnabled === true
    ? h(WorkbenchCorner, props) : h(NativeSidebarCorner, props))
}

/** An activity-only corner retains access to the native right sidebar while collapsed,
 *  and hides while expanded on desktop — matching DSH's own ExpandButton. */
function NativeSidebarCorner(props: CornerProps): ReactNode {
  const read = (): boolean => {
    if (props.nativeSidebar?.()?.isExpanded() === true) return true
    return Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar-right-panel][data-sidebar-right-open]'))
      .some(el => el.closest('[hidden]') === null)
  }
  const [open, setOpen] = useState(read)
  useEffect(() => {
    const sync = (): void => { setOpen(read()) }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'data-sidebar-right-open', 'data-sidebar-right-session', 'data-rightbar-fullscreen'],
    })
    const offFeed = props.feed?.subscribe(sync)
    return () => { observer.disconnect(); offFeed?.() }
  }, [props.nativeSidebar, props.feed])
  if (open) return null
  return h('button', {
    type: 'button', className: 'yp-wbcorner',
    'aria-label': '打开右侧边栏',
    'aria-pressed': false,
    onClick: () => {
      try { props.nativeSidebar?.()?.toggleExpanded() } catch { /* session not mounted yet */ }
      setOpen(read())
    },
  }, panelIcon(16))
}

/** 原生 IconPanelLeftOutline16 的轮廓路径(镜像后=右栏)。 */
const PANEL_PATH = 'M9.67272 0.522841C10.8339 0.522841 11.76 0.522714 12.4963 0.602493C13.2453 0.683657 13.8789 0.854248 14.4264 1.25197C14.7504 1.48739 15.0355 1.77247 15.2709 2.0965C15.6686 2.64394 15.8392 3.27758 15.9204 4.02655C16.0002 4.7629 16 5.68895 16 6.85014V9.14986C16 10.3111 16.0002 11.2371 15.9204 11.9735C15.8392 12.7224 15.6686 13.3561 15.2709 13.9035C15.0355 14.2275 14.7504 14.5126 14.4264 14.748C13.8789 15.1458 13.2453 15.3163 12.4963 15.3975C11.76 15.4773 10.8339 15.4772 9.67272 15.4772H6.3273C5.16611 15.4772 4.24006 15.4773 3.50371 15.3975C2.75474 15.3163 2.1211 15.1458 1.57366 14.748C1.24963 14.5126 0.964549 14.2275 0.729131 13.9035C0.331407 13.3561 0.160817 12.7224 0.0796529 11.9735C-0.000126137 11.2371 1.25338e-09 10.3111 1.25338e-09 9.14986V6.85014C1.25329e-09 5.68895 -0.000126137 4.7629 0.0796529 4.02655C0.160817 3.27758 0.331407 2.64394 0.729131 2.0965C0.964549 1.77247 1.24963 1.48739 1.57366 1.25197C2.1211 0.854248 2.75474 0.683657 3.50371 0.602493C4.24006 0.522714 5.16611 0.522841 6.3273 0.522841H9.67272ZM5.54303 1.88715V14.1118C5.78636 14.1128 6.04709 14.1169 6.3273 14.1169H9.67272C10.8639 14.1169 11.7032 14.1164 12.3493 14.0465C12.9824 13.9779 13.3497 13.8494 13.6268 13.6482C13.8354 13.4966 14.0195 13.3125 14.1711 13.1039C14.3723 12.8268 14.5007 12.4595 14.5693 11.8264C14.6393 11.1803 14.6398 10.341 14.6398 9.14986V6.85014C14.6398 5.65896 14.6393 4.81967 14.5693 4.1736C14.5007 3.54048 14.3723 3.17318 14.1711 2.89609C14.0195 2.68747 13.8354 2.50337 13.6268 2.35179C13.3497 2.1506 12.9824 2.02212 12.3493 1.95353C11.7032 1.88358 10.8639 1.88307 9.67272 1.88307H6.3273C6.04709 1.88307 5.78636 1.8862 5.54303 1.88715ZM4.1828 1.91166C3.99125 1.9216 3.8148 1.93577 3.65076 1.95353C3.01764 2.02212 2.65034 2.1506 2.37325 2.35179C2.16463 2.50337 1.98052 2.68747 1.82895 2.89609C1.62776 3.17318 1.49928 3.54048 1.43069 4.1736C1.36074 4.81967 1.36023 5.65896 1.36023 6.85014V9.14986C1.36023 10.341 1.36074 11.1803 1.43069 11.8264C1.49928 12.4595 1.62776 12.8268 1.82895 13.1039C1.98052 13.3125 2.16463 13.4966 2.37325 13.6482C2.65034 13.8494 3.01764 13.9779 3.65076 14.0465C3.81478 14.0642 3.99127 14.0774 4.1828 14.0873V1.91166Z'

/** 工作台面板是否打开:读面板的 data-open(状态本体在 workbench.ts)。 */
function useWorkbenchOpen(): boolean {
  const read = (): boolean => document.querySelector('.yp-wb')?.getAttribute('data-open') === 'true'
  const [open, setOpen] = useState(read)
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(() => { setOpen(read()) })
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-open'], subtree: true, childList: true })
    setOpen(read())
    return () => { observer.disconnect() }
  }, [])
  return open
}

/** 16px 面板图标,水平镜像=分隔线在右(原生 ExpandButton 的做法)。 */
function panelIcon(size: number): ReactNode {
  return h('svg', { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true, style: { transform: 'scaleX(-1)' } },
    h('path', { d: PANEL_PATH, fill: 'currentColor' }))
}

/** 顶替原生「展开侧栏」的角钮(0.1.5+)。功能关着时渲染 null——但那时 index.ts 根本不会注册它。 */
export function WorkbenchCorner(props: Props): ReactNode {
  const snapshot = useStore(props.store)
  const open = useWorkbenchOpen()
  if (snapshot.value?.workbenchEnabled !== true) return null
  return h('button', {
    type: 'button',
    className: `yp-wbcorner${open ? ' is-open' : ''}`,
    'aria-label': open ? '收起工作台' : '打开工作台',
    'aria-pressed': open,
    title: open ? '收起工作台' : '打开工作台(文件 / Git / 浏览器 / 终端 / 产物)',
    'data-yp-workbench-corner': '',
    onClick: () => { window.dispatchEvent(new Event(WB_TOGGLE_EVENT)) },
  }, panelIcon(16))
}

/** 角钮是否已在页面上(=宿主有 corner 槽且顶替成功)。插件拿到的 slots 门面没有
 * 查槽是否声明的接口(specDynamic 在 _core 里、snapshot 只认根槽),所以用角钮的
 * DOM 存在性当信号——它渲染出来就是铁证。 */
function useCornerMounted(): boolean {
  const read = (): boolean => document.querySelector('[data-yp-workbench-corner]') !== null
  const [mounted, setMounted] = useState(read)
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(() => { setMounted(read()) })
    observer.observe(document.body, { childList: true, subtree: true })
    setMounted(read())
    return () => { observer.disconnect() }
  }, [])
  return mounted
}

/** utilities 行里的带字按钮(0.1.3 及更早的入口;角钮在场时让位)。 */
export function WorkbenchToggle(props: Props): ReactNode {
  const snapshot = useStore(props.store)
  const cornerMounted = useCornerMounted()
  if (snapshot.value?.workbenchEnabled !== true || cornerMounted) return null
  return h('button', {
    type: 'button',
    className: 'yp-wbtoggle',
    title: '打开 / 收起工作台(文件 / Git / 浏览器 / 终端 / 产物)',
    onClick: () => { window.dispatchEvent(new Event(WB_TOGGLE_EVENT)) },
  }, h('span', null, '工作台'), panelIcon(12))
}
