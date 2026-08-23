/**
 * The plugin card (设置 → 插件) — the way in to every toolbox feature. It carries
 * one compact chip per feature (远程访问 / 沙盒升级修复 / 视觉功能 / 原生功能优化 /
 * 插件管理 / MCP 管理 / Skills 管理 / Git 工具 / 会话归档 / 文件工作台 / 宠物);
 * turning a feature on is what makes its settings section appear in the nav.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/card
 */

import { createElement, useState } from 'react'
import { useStore } from './store.ts'
import type { Props } from './store.ts'
import { Chevron, FeatureChip } from './ui.ts'

/** The collapsible toolbox card with its per-feature chips and the restart hint. */
export function FeatureCard(props: Props) {
  const snapshot = useStore(props.store)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState<string | undefined>(undefined)
  const enabled = snapshot.value?.enabled === true
  const escalationFix = snapshot.value?.sandboxEscalationFix === true
  const visionOn = snapshot.value?.visionEnabled === true
  const uiOptimizeOn = snapshot.value?.uiOptimize === true
  const pluginsOn = snapshot.value?.pluginsEnabled === true
  const mcpOn = snapshot.value?.mcpEnabled === true
  const skillsOn = snapshot.value?.skillsEnabled === true
  const gitOn = snapshot.value?.gitEnabled === true
  const archivedOn = snapshot.value?.archivedEnabled === true
  const workbenchOn = snapshot.value?.workbenchEnabled === true
  const petOn = snapshot.value?.petEnabled === true
  const memoryOn = snapshot.value?.memoryEnabled === true
  const themeOn = snapshot.value?.themeStardew === true
  const toggle = async (field: 'enabled' | 'sandboxEscalationFix' | 'visionEnabled' | 'uiOptimize' | 'pluginsEnabled' | 'mcpEnabled' | 'skillsEnabled' | 'gitEnabled' | 'archivedEnabled' | 'workbenchEnabled' | 'petEnabled' | 'memoryEnabled' | 'themeStardew', next: boolean) => {
    setSaving(field)
    try { await props.store.save({ [field]: next }) } finally { setSaving(undefined) }
  }
  const busy = (field: string) => !snapshot.writable || saving === field
  // The remote-access controls (who may connect) stay a physical-machine
  // decision; every other feature is editable from an allowlisted remote too.
  const remoteAccessLocked = snapshot.tier !== 'local'
  return createElement('li', { className: 'yp-card', 'data-open': open },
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
        createElement(FeatureChip, { label: '视觉功能', checked: visionOn, disabled: busy('visionEnabled'), onChange: (value) => { void toggle('visionEnabled', value) } }),
        createElement(FeatureChip, { label: '原生功能优化', checked: uiOptimizeOn, disabled: busy('uiOptimize'), onChange: (value) => { void toggle('uiOptimize', value) } }),
        createElement(FeatureChip, { label: '插件管理', checked: pluginsOn, disabled: busy('pluginsEnabled'), onChange: (value) => { void toggle('pluginsEnabled', value) } }),
        createElement(FeatureChip, { label: 'MCP 管理', checked: mcpOn, disabled: busy('mcpEnabled'), onChange: (value) => { void toggle('mcpEnabled', value) } }),
        createElement(FeatureChip, { label: 'Skills 管理', checked: skillsOn, disabled: busy('skillsEnabled'), onChange: (value) => { void toggle('skillsEnabled', value) } }),
        createElement(FeatureChip, { label: 'Git 工具', checked: gitOn, disabled: busy('gitEnabled'), onChange: (value) => { void toggle('gitEnabled', value) } }),
        createElement(FeatureChip, { label: '会话归档', checked: archivedOn, disabled: busy('archivedEnabled'), onChange: (value) => { void toggle('archivedEnabled', value) } }),
        createElement(FeatureChip, { label: '文件工作台', checked: workbenchOn, disabled: busy('workbenchEnabled'), onChange: (value) => { void toggle('workbenchEnabled', value) } }),
        createElement(FeatureChip, { label: '记忆', checked: memoryOn, disabled: busy('memoryEnabled'), onChange: (value) => { void toggle('memoryEnabled', value) } }),
        createElement(FeatureChip, { label: '星露谷主题', checked: themeOn, disabled: busy('themeStardew'), onChange: (value) => { void toggle('themeStardew', value) } }),
        createElement(FeatureChip, { label: '宠物', checked: petOn, disabled: busy('petEnabled'), onChange: (value) => { void toggle('petEnabled', value) } }),
      ),
      snapshot.hint === 'restart' ? createElement('p', { className: 'yp-hint', style: { padding: '0 0 10px' }, role: 'status' }, '插件已更新,重启 DSH 后生效。') : null,
    ) : null,
  )
}
