/**
 * The plugin card (设置 → 内置插件) — the way in to every toolbox feature. It carries
 * one compact chip per feature (远程访问 / 沙盒升级修复 / 原生功能优化 /
 * 插件管理 / MCP 管理 / Skills 管理 / Git 工具 / 文件工作台 / 记忆 / 主题 / 宠物)
 * plus an inline version & one-click GitHub Release update bar.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/card
 */

import { createElement, useEffect, useRef, useState } from 'react'
import pkg from '../../package.json' with { type: 'json' }
import { useStore } from './store.ts'
import type { Props } from './store.ts'
import { Chevron, FeatureChip } from './ui.ts'

const SELF_UPDATE_ROUTE = '/ypuddin/self-update'
const CLIENT_VERSION: string = pkg.version
const ACTIVE_PHASES = new Set(['checking', 'downloading', 'removing', 'installing', 'restoring'])
const SWAP_PHASES = new Set(['removing', 'installing', 'restoring'])

interface SelfUpdateStatus {
  currentVersion: string
  installKind: 'managed' | 'local-link' | 'unmanaged'
  canAutoUpdate: boolean
  desktop?: boolean
  active?: boolean
  reason?: string
  phase: 'idle' | 'checking' | 'downloading' | 'removing' | 'installing' | 'restoring' | 'done' | 'error'
  latestVersion?: string
  hasUpdate?: boolean
  releaseUrl?: string
  downloadedBytes?: number
  totalBytes?: number
  message?: string
  needsRestart?: boolean
  needsRefresh?: boolean
  error?: string
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Inline version & GitHub Release self-update bar inside the toolbox card. */
function UpdateBar(props: { store: Props['store'] }) {
  const [status, setStatus] = useState<SelfUpdateStatus | null>(null)
  const [reloading, setReloading] = useState(false)
  const [busyAction, setBusyAction] = useState(false)
  const mounted = useRef(true)
  const swapSince = useRef<number | null>(null)

  const readStatus = async (): Promise<SelfUpdateStatus | null> => {
    const res = await fetch(SELF_UPDATE_ROUTE)
    const ct = res.headers.get('content-type') ?? ''
    if (!res.ok || !ct.includes('application/json')) return null
    return await res.json() as SelfUpdateStatus
  }

  useEffect(() => {
    mounted.current = true
    void readStatus().then((next) => {
      if (mounted.current && next !== null) setStatus(next)
    }).catch(() => undefined)
    return () => { mounted.current = false }
  }, [])

  const phase = status?.phase ?? 'idle'
  const isDesktopApp = status?.desktop === true || window.location.protocol === 'dsh-app:'
  const polling = (ACTIVE_PHASES.has(phase) && status?.active !== false) || reloading

  useEffect(() => {
    if (!polling) return undefined
    const timer = setInterval(() => {
      void readStatus().then((next) => {
        if (!mounted.current) return
        if (next === null) {
          // During HMR remove+install, the route briefly returns 404/HTML while swapping fibers.
          if (SWAP_PHASES.has(phase) || reloading) {
            if (swapSince.current === null) swapSince.current = Date.now()
            if (Date.now() - swapSince.current > 90_000) {
              setReloading(false)
              setStatus(prev => prev === null ? null : {
                ...prev,
                phase: 'error',
                error: isDesktopApp
                  ? '等待新版本插件重载超时，请从系统托盘或菜单完全退出并重启 DSH 确认版本'
                  : '等待新版本插件重载超时，请手动刷新页面或重启 DSH 确认版本',
              })
            } else {
              setReloading(true)
            }
          }
          return
        }
        swapSince.current = null
        setReloading(false)
        setStatus(next)
        if (next.phase === 'done' || next.currentVersion !== CLIENT_VERSION) {
          void props.store.load()
        }
      }).catch(() => {
        if (mounted.current && (SWAP_PHASES.has(phase) || reloading)) setReloading(true)
      })
    }, 600)
    return () => { clearInterval(timer) }
  }, [polling, phase, reloading, isDesktopApp, props.store])

  const sendAction = async (action: 'check' | 'update' | 'cancel') => {
    setBusyAction(true)
    try {
      const res = await fetch(SELF_UPDATE_ROUTE, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      })
      const ct = res.headers.get('content-type') ?? ''
      if (ct.includes('application/json')) {
        const next = await res.json() as SelfUpdateStatus & { error?: string }
        if (mounted.current && typeof next.phase === 'string') {
          if (action === 'update') swapSince.current = null
          setStatus(next)
        } else if (mounted.current && typeof next.error === 'string') {
          setStatus(prev => ({
            currentVersion: prev?.currentVersion ?? CLIENT_VERSION,
            installKind: prev?.installKind ?? 'unmanaged',
            canAutoUpdate: prev?.canAutoUpdate ?? false,
            phase: 'error',
            error: next.error,
          }))
        }
      } else if (mounted.current) {
        setStatus(prev => ({
          currentVersion: prev?.currentVersion ?? CLIENT_VERSION,
          installKind: prev?.installKind ?? 'unmanaged',
          canAutoUpdate: prev?.canAutoUpdate ?? false,
          phase: 'error',
          error: `更新服务暂不可用（HTTP ${String(res.status)}），请重启 DSH 后重试`,
        }))
      }
    } catch (error) {
      if (mounted.current) {
        setStatus(prev => ({
          currentVersion: prev?.currentVersion ?? CLIENT_VERSION,
          installKind: prev?.installKind ?? 'unmanaged',
          canAutoUpdate: prev?.canAutoUpdate ?? false,
          phase: 'error',
          error: `请求失败：${error instanceof Error ? error.message : String(error)}`,
        }))
      }
    } finally {
      if (mounted.current) setBusyAction(false)
    }
  }

  const hostVersion = status?.currentVersion
  const versionMismatch = hostVersion !== undefined && hostVersion !== CLIENT_VERSION
  const isDownloading = phase === 'downloading'
  const isUpdating = isDownloading || SWAP_PHASES.has(phase) || reloading
  const hmrApplied = status?.phase === 'done'
    && status.needsRestart !== true
    && !versionMismatch
    && status.latestVersion === CLIENT_VERSION
  const pct = isDownloading && status?.totalBytes && status.totalBytes > 0 && status.downloadedBytes !== undefined
    ? Math.min(100, Math.round((status.downloadedBytes / status.totalBytes) * 100))
    : undefined

  let detailText: string | undefined
  let msgKind: 'err' | 'warn' | 'ok' | undefined
  if (reloading) detailText = '正在重载新版本插件…'
  else if (isDownloading) {
    detailText = status?.totalBytes && status.downloadedBytes !== undefined
      ? `正在下载 ${formatMb(status.downloadedBytes)} / ${formatMb(status.totalBytes)} (${String(pct ?? 0)}%)`
      : status?.downloadedBytes !== undefined
        ? `正在下载 ${formatMb(status.downloadedBytes)}…`
        : '正在连接下载…'
  } else if (SWAP_PHASES.has(phase)) {
    detailText = status?.message ?? '正在更新插件…'
  } else if (status?.phase === 'error') {
    detailText = status.error
    msgKind = 'err'
  } else if (versionMismatch) {
    detailText = isDesktopApp
      ? `后台已加载 v${hostVersion}，当前桌面窗口仍运行旧版 v${CLIENT_VERSION}，请从系统托盘或菜单完全退出并重启 DSH`
      : `后台已更新到 v${hostVersion}，当前页面仍运行 v${CLIENT_VERSION}，刷新页面即可生效`
    msgKind = 'warn'
  } else if (hmrApplied) {
    detailText = `已更新到 v${CLIENT_VERSION} 并生效`
    msgKind = 'ok'
  } else if (status?.phase === 'done') {
    detailText = status.message ?? (isDesktopApp
      ? '已更新，请从系统托盘或菜单完全退出并重启 DSH 后生效'
      : '已更新，刷新页面即可生效')
    msgKind = 'ok'
  } else if (status?.message) {
    detailText = status.message
  } else if (status !== null && !status.canAutoUpdate && status.reason) {
    detailText = status.reason
  }

  const hasUpdate = status?.hasUpdate === true && typeof status.latestVersion === 'string'
  const showWebRefresh = !isDesktopApp
    && !isUpdating
    && (versionMismatch || (status?.phase === 'done' && status.needsRefresh === true && status.needsRestart !== true && !hmrApplied))

  return createElement('div', {
    className: 'yp-upd',
    'data-phase': reloading ? 'reloading' : phase,
    'data-client-version': CLIENT_VERSION,
    'data-host-version': hostVersion,
    'data-version-mismatch': versionMismatch ? 'true' : undefined,
  },
    createElement('div', { className: 'yp-upd-row' },
      createElement('div', { className: 'yp-upd-info' },
        createElement('span', { className: 'yp-upd-ver' },
          versionMismatch ? `页面 v${CLIENT_VERSION}` : `v${CLIENT_VERSION}`,
          versionMismatch
            ? createElement('span', { className: 'yp-upd-badge is-warn' }, `后台 v${hostVersion}`)
            : hasUpdate
              ? createElement('span', { className: 'yp-upd-badge' }, `→ v${status.latestVersion}`)
              : null,
        ),
        detailText
          ? createElement('span', {
              className: `yp-upd-msg${msgKind === 'err' ? ' is-err' : msgKind === 'warn' ? ' is-warn' : msgKind === 'ok' ? ' is-ok' : ''}`,
              role: msgKind === 'err' || (msgKind === 'warn' && isDesktopApp) ? 'alert' : 'status',
            }, detailText)
          : null,
      ),
      createElement('div', { className: 'yp-upd-actions' },
        isDownloading
          ? createElement('button', {
              type: 'button',
              className: 'yp-upd-btn',
              disabled: busyAction,
              onClick: () => { void sendAction('cancel') },
            }, '取消')
          : null,
        showWebRefresh
          ? createElement('button', {
              type: 'button',
              className: 'yp-upd-btn yp-upd-btn-primary',
              onClick: () => { window.location.reload() },
            }, '刷新页面')
          : null,
        hasUpdate && status?.canAutoUpdate && !isUpdating && !versionMismatch && status.phase !== 'done'
          ? createElement('button', {
              type: 'button',
              className: 'yp-upd-btn yp-upd-btn-primary',
              disabled: busyAction,
              onClick: () => { void sendAction('update') },
            }, `更新到 v${status.latestVersion}`)
          : null,
        !isUpdating
          ? createElement('button', {
              type: 'button',
              className: 'yp-upd-btn',
              disabled: busyAction || phase === 'checking',
              onClick: () => { void sendAction('check') },
            }, phase === 'checking' ? '检查中…' : '检查更新')
          : !isDownloading
            ? createElement('span', { className: 'yp-upd-busy' }, '更新中…')
            : null,
      ),
    ),
    isDownloading
      ? createElement('div', { className: 'yp-upd-bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct ?? 0 },
          createElement('div', { className: 'yp-upd-fill', style: { width: `${String(pct ?? 8)}%` } }),
        )
      : null,
    status?.phase === 'error' && status.releaseUrl
      ? createElement('a', {
          className: 'yp-upd-link',
          href: status.releaseUrl,
          target: '_blank',
          rel: 'noreferrer',
        }, '打开发布页手动下载 .tgz ↗')
      : null,
  )
}

/** The collapsible toolbox card with its per-feature chips, self-update bar, and restart hint. */
export function FeatureCard(props: Props & { view?: 'summary' | 'page' }) {
  const snapshot = useStore(props.store)
  const [open, setOpen] = useState(true)
  const [saving, setSaving] = useState<string | undefined>(undefined)
  if (props.view === 'summary') return 'DSH 扩展功能总控与版本更新'
  const enabled = snapshot.value?.enabled === true
  const escalationFix = snapshot.value?.sandboxEscalationFix === true
  const uiOptimizeOn = snapshot.value?.uiOptimize === true
  const pluginsOn = snapshot.value?.pluginsEnabled === true
  const mcpOn = snapshot.value?.mcpEnabled === true
  const skillsOn = snapshot.value?.skillsEnabled === true
  const gitOn = snapshot.value?.gitEnabled === true
  const workbenchOn = snapshot.value?.workbenchEnabled === true
  const petOn = snapshot.value?.petEnabled === true
  const memoryOn = snapshot.value?.memoryEnabled === true
  const themeOn = snapshot.value?.themeEnabled === true
  const toggle = async (field: 'enabled' | 'sandboxEscalationFix' | 'uiOptimize' | 'pluginsEnabled' | 'mcpEnabled' | 'skillsEnabled' | 'gitEnabled' | 'workbenchEnabled' | 'petEnabled' | 'memoryEnabled' | 'themeEnabled', next: boolean) => {
    setSaving(field)
    try { await props.store.save({ [field]: next }) } finally { setSaving(undefined) }
  }
  const busy = (field: string) => !snapshot.writable || saving === field
  // The remote-access controls (who may connect) stay a physical-machine
  // decision; every other feature is editable from an allowlisted remote too.
  const remoteAccessLocked = snapshot.tier !== 'local'
  return createElement('div', { className: 'yp-card', 'data-open': open },
    createElement('button', { type: 'button', className: 'yp-card-header', 'aria-expanded': open, onClick: () => setOpen(!open) },
      createElement('span', { className: 'yp-card-text' },
        createElement('span', { className: 'yp-card-name' }, 'YPuddin DSH Tools'),
        createElement('span', { className: 'yp-card-desc' }, 'DSH 扩展功能管理')),
      createElement(Chevron),
    ),
    open ? createElement('div', { className: 'yp-card-body' },
      createElement('div', { className: 'yp-chips' },
        createElement(FeatureChip, { label: '远程访问', checked: enabled, disabled: busy('enabled') || remoteAccessLocked, onChange: (value) => { void toggle('enabled', value) } }),
        createElement(FeatureChip, { label: '沙盒升级修复', checked: escalationFix, disabled: busy('sandboxEscalationFix'), onChange: (value) => { void toggle('sandboxEscalationFix', value) } }),
        createElement(FeatureChip, { label: '原生功能优化', checked: uiOptimizeOn, disabled: busy('uiOptimize'), onChange: (value) => { void toggle('uiOptimize', value) } }),
        createElement(FeatureChip, { label: '插件管理', checked: pluginsOn, disabled: busy('pluginsEnabled'), onChange: (value) => { void toggle('pluginsEnabled', value) } }),
        createElement(FeatureChip, { label: 'MCP 管理', checked: mcpOn, disabled: busy('mcpEnabled'), onChange: (value) => { void toggle('mcpEnabled', value) } }),
        createElement(FeatureChip, { label: 'Skills 管理', checked: skillsOn, disabled: busy('skillsEnabled'), onChange: (value) => { void toggle('skillsEnabled', value) } }),
        createElement(FeatureChip, { label: 'Git 工具', checked: gitOn, disabled: busy('gitEnabled'), onChange: (value) => { void toggle('gitEnabled', value) } }),
        createElement(FeatureChip, { label: '文件工作台', checked: workbenchOn, disabled: busy('workbenchEnabled'), onChange: (value) => { void toggle('workbenchEnabled', value) } }),
        createElement(FeatureChip, { label: '记忆', checked: memoryOn, disabled: busy('memoryEnabled'), onChange: (value) => { void toggle('memoryEnabled', value) } }),
        createElement(FeatureChip, { label: '主题', checked: themeOn, disabled: busy('themeEnabled'), onChange: (value) => { void toggle('themeEnabled', value) } }),
        createElement(FeatureChip, { label: '宠物', checked: petOn, disabled: busy('petEnabled'), onChange: (value) => { void toggle('petEnabled', value) } }),
      ),
      createElement(UpdateBar, { store: props.store }),
      snapshot.hint === 'restart' ? createElement('p', { className: 'yp-hint', style: { padding: '0 0 10px' }, role: 'status' }, '插件已更新，刷新页面或重启 DSH 后生效。') : null,
    ) : null,
  )
}
