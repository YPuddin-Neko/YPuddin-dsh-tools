/**
 * 子代理调优(`subProvider`/`subModel`/`subEffort`)— 给 `tool-subagent`
 * (spawn/continuable,通用委派工具)配置子代理专属的模型路由与思考档位:
 * 补丁层覆盖该行的 `config.agentOptions`,loader 热重载,新委派即生效。
 * fork 版(`tool-subagent-fork`)刻意继承父路由以复用 KV 缓存,不碰。
 *
 * 补丁语义是整键替换(include 的 `target[key]=value`),所以覆盖行必须带全量
 * config——基座三元组(provider/toolName/backgroundMode)从 dsh-base 包内的
 * cordis.patch.yml 现读现抄,上游改默认时跟着走;读不到才退回本地常量。
 *
 * 三个字段全空 = 移除覆盖行,子代理回到完全继承父会话。档位与父路由的
 * 兼容性由原生 preflight 在委派时校验(路由不支持的档位会拒绝该次委派)。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/sub-tune
 */

import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { parse as parseYaml, isSeq } from 'yaml'
import type { SettingsScope } from '@deepseek-ai/dsh-settings'
import type { ToolsSettings } from './settings.ts'
import { patchPath, readPatch } from './manage-shared.ts'

/** 通用委派工具在 dsh-base 组合里的行 id。 */
const SUB_ID = 'tool-subagent'
/** 该行的包名(name 校验,防呆)。 */
const SUB_PKG = '@deepseek-ai/dsh-tool-subagent'
/** dsh-base 读不到时的基座 config 兜底(与 2026-09 dsh-base 一致)。 */
const FALLBACK_BASE = { provider: 'spawn', toolName: 'subagent', backgroundMode: 'continuable' }

/** 是否为本功能写的覆盖行:同 id、无 name、无 insert 的纯 config 覆盖。 */
function isSubTuneRow(row: unknown): boolean {
  if (typeof row !== 'object' || row === null) return false
  const r = row as Record<string, unknown>
  return r.id === SUB_ID && !('name' in r) && !('insert' in r)
}

/** 深走 dsh-base 补丁数据,找 tool-subagent 行的基座 config。 */
function findBaseConfig(node: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findBaseConfig(item)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (typeof node !== 'object' || node === null) return undefined
  const record = node as Record<string, unknown>
  if (record.id === SUB_ID && record.name === SUB_PKG
    && typeof record.config === 'object' && record.config !== null) {
    return { ...record.config as Record<string, unknown> }
  }
  for (const value of Object.values(record)) {
    const found = findBaseConfig(value)
    if (found !== undefined) return found
  }
  return undefined
}

/** 从安装的 dsh-base 包里读基座 config;失败退回常量。 */
async function baseSubagentConfig(): Promise<Record<string, unknown>> {
  try {
    const require = createRequire(import.meta.url)
    // exports 未列 package.json 子路径时退回主入口再上溯包根。
    let root: string
    try {
      root = dirname(require.resolve('@deepseek-ai/dsh-base/package.json'))
    } catch {
      let dir = dirname(require.resolve('@deepseek-ai/dsh-base'))
      for (let hops = 0; hops < 5; hops += 1) {
        try {
          const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { name?: string }
          if (pkg.name === '@deepseek-ai/dsh-base') break
        } catch { /* 继续上溯 */ }
        dir = dirname(dir)
      }
      root = dir
    }
    // dsh-base 的补丁文件带 !!js 表达式;当纯字符串收下,免得解析告警刷屏
    // (我们只取 tool-subagent 行,那里没有 js 值)。
    const jsAsString = { tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }
    const doc = parseYaml(
      await readFile(join(root, 'cordis.patch.yml'), 'utf8'),
      { customTags: [jsAsString as never] },
    ) as unknown
    return findBaseConfig(doc) ?? FALLBACK_BASE
  } catch {
    return FALLBACK_BASE
  }
}

/** 期望的调优值;全空表示撤销覆盖。 */
export interface SubTune { provider: string; model: string; effort: string }

/** 是否声明了任何调优(路由成对性由设置页保证,这里再兜一道)。 */
function tuneActive(tune: SubTune): boolean {
  return (tune.provider.length > 0 && tune.model.length > 0) || tune.effort.length > 0
}

/** 把补丁文件带到期望状态(幂等;只增删本功能的行,写后 loader 热重载)。 */
async function applySubTune(tune: SubTune): Promise<void> {
  const doc = await readPatch()
  const seq = doc.contents
  if (!isSeq(seq)) throw new Error('cordis.patch.yml 的根不是列表,无法自动编辑')
  const rows = doc.toJS() as unknown
  if (!Array.isArray(rows)) throw new Error('cordis.patch.yml 解析结果不是列表')

  const active = tuneActive(tune)
  let wantedRow: Record<string, unknown> | undefined
  if (active) {
    const base = await baseSubagentConfig()
    const route = tune.provider.length > 0 && tune.model.length > 0
      ? { provider: tune.provider, model: tune.model }
      : {}
    const effort = tune.effort.length > 0 ? { reasoningEffort: tune.effort } : {}
    wantedRow = { id: SUB_ID, config: { ...base, agentOptions: { ...route, ...effort } } }
  }

  const mine = rows.filter(isSubTuneRow)
  if (!active && mine.length === 0) return
  if (active && mine.length === 1 && JSON.stringify(mine[0]) === JSON.stringify(wantedRow)) return

  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (isSubTuneRow(rows[i])) doc.deleteIn([i])
  }
  if (wantedRow !== undefined) seq.add(doc.createNode(wantedRow))
  await writeFile(patchPath(), doc.toString(), 'utf8')
}

/** 安装设置监听:值变化才动笔,uiOptimize 总开关关闭时撤销覆盖。 */
export function installSubTune(scope: SettingsScope<ToolsSettings>): () => void {
  let last: string | undefined
  let chain: Promise<void> = Promise.resolve()
  const sync = (): void => {
    const value = scope.get()
    const master = value.uiOptimize === true
    const tune: SubTune = master
      ? {
          provider: value.subProvider.trim(),
          model: value.subModel.trim(),
          effort: value.subEffort.trim(),
        }
      : { provider: '', model: '', effort: '' }
    const key = JSON.stringify(tune)
    if (key === last) return
    last = key
    chain = chain
      .then(() => applySubTune(tune))
      .catch((error: unknown) => { console.warn('[ypuddin-dsh-tools] 子代理调优写入失败:', error) })
  }
  sync()
  const unwatch = scope.watch(() => { sync() })
  return unwatch
}
