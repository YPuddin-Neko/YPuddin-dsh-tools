/**
 * 原生功能优化 — host side of the `uiOptimize` feature: while it is on, pin
 * DSH's directory picker to the upstream `browse` pair (in-page dialog +
 * filesystem primitives) instead of the auto-composed native OS chooser. The
 * native dialog opens on the HOST display — a remote (远程访问) browser fires
 * `host.pickDirectory` and then waits forever in front of nothing. The browse
 * pair serves local and remote clients alike.
 *
 * Implemented as cordis.patch.yml surgery, the route upstream itself blesses
 * ("Mount -native or -browse directly in an overlay to pin the interaction"):
 * disable the base `directory-picker` row (the auto chooser, which mounts the
 * native pair) and insert the browse backend + browse UI surface as our own
 * rows. Turning the feature off removes exactly the rows this feature wrote.
 * The loader hot-reloads patch edits; the swap is applied idempotently at
 * plugin boot and on every settings change.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/native-optimize
 */

import { writeFile } from 'node:fs/promises'
import { isSeq } from 'yaml'
import type { SettingsScope } from '@deepseek-ai/dsh-settings'
import type { ToolsSettings } from './settings.ts'
import { patchPath, readPatch } from './manage-shared.ts'

/** Base row id of the auto directory-picker chooser (dsh-web-app bundle). */
const AUTO_ID = 'directory-picker'
/** Our insert row ids (yp- prefix marks them as this feature's property). */
const HOST_ID = 'yp-picker-browse'
const UI_ID = 'yp-picker-browse-ui'
/** The upstream browse pair. */
const HOST_PKG = '@deepseek-ai/dsh-host-directory-picker-browse'
const UI_PKG = '@deepseek-ai/dsh-client-ui-directory-picker-browse'

/** A plain `{id, disabled}` toggle row for `id` (same shape 插件管理 writes). */
function isToggleRow(row: unknown, id: string): boolean {
  if (typeof row !== 'object' || row === null) return false
  const r = row as Record<string, unknown>
  return r.id === id && 'disabled' in r && !('config' in r) && !('insert' in r) && !('name' in r)
}

/** Whether a row is one of our `{insert: [{id}]}` rows. */
function isOwnInsert(row: unknown, id: string): boolean {
  if (typeof row !== 'object' || row === null) return false
  const inserts = (row as { insert?: unknown }).insert
  return Array.isArray(inserts) && inserts.some((e) => (e as { id?: unknown }).id === id)
}

/**
 * Bring the patch file to the desired picker composition. Idempotent: writes
 * only when a row is actually missing/superfluous, so boot-time syncs do not
 * churn the loader's file watcher.
 * @param on - true → browse pair composed; false → stock auto/native restored.
 */
async function applyPickerSwap(on: boolean): Promise<void> {
  const doc = await readPatch()
  const seq = doc.contents
  if (!isSeq(seq)) throw new Error('cordis.patch.yml 的根不是列表,无法自动编辑')
  const rows = doc.toJS() as unknown
  if (!Array.isArray(rows)) throw new Error('cordis.patch.yml 解析结果不是列表')
  let changed = false
  if (on) {
    const disabled = rows.some((r) => isToggleRow(r, AUTO_ID) && (r as { disabled?: unknown }).disabled === true)
    if (!disabled) {
      for (let i = rows.length - 1; i >= 0; i--) {
        if (isToggleRow(rows[i], AUTO_ID)) { doc.deleteIn([i]); changed = true }
      }
      seq.add(doc.createNode({ id: AUTO_ID, disabled: true }))
      changed = true
    }
    for (const [id, name] of [[HOST_ID, HOST_PKG], [UI_ID, UI_PKG]] as const) {
      if (!rows.some((r) => isOwnInsert(r, id))) {
        seq.add(doc.createNode({ insert: [{ id, name }] }))
        changed = true
      }
    }
  } else {
    // Remove exactly what this feature writes: our two inserts and the
    // disable toggle (the base default is enabled, so no false row needed).
    const doomed: number[] = []
    rows.forEach((r, i) => {
      if ((isToggleRow(r, AUTO_ID) && (r as { disabled?: unknown }).disabled === true)
        || isOwnInsert(r, HOST_ID) || isOwnInsert(r, UI_ID)) doomed.push(i)
    })
    for (const i of doomed.reverse()) { doc.deleteIn([i]); changed = true }
  }
  if (changed) await writeFile(patchPath(), doc.toString(), 'utf8')
}

/**
 * Watch `uiOptimize` and keep the picker composition in sync. Serializes the
 * patch edits so a fast toggle cannot interleave two writers.
 * @param scope - the toolbox settings scope.
 * @returns the watcher disposer.
 */
export function installNativeOptimize(scope: SettingsScope<ToolsSettings>): () => void {
  let last: boolean | undefined
  let chain: Promise<void> = Promise.resolve()
  const sync = (): void => {
    const on = scope.get().uiOptimize === true
    if (on === last) return
    last = on
    chain = chain
      .then(() => applyPickerSwap(on))
      .catch((error: unknown) => { console.warn('[ypuddin-dsh-tools] 目录选择器组装切换失败:', error) })
  }
  const unwatch = scope.watch(() => { sync() })
  sync()
  return () => { unwatch() }
}
