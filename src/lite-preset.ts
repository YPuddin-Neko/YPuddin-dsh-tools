/**
 * 「轻量模式」：DSH 0.3.0 的精简原生工具预设。
 * 保留文件、检索、Shell、任务收尾、产物交付、按需 Office 文档处理、时间与提醒、技能、目标、网页、计划、
 * 子代理和工作流；不加入全套交互终端、LSP或需要额外索引后端的历史检索工具。
 * 缩短的是默认提示和工具输出预算，不承诺固定的token节省比例。
 *
 * 宿主不扫描旧预设目录。插件保存可编辑YAML，并通过agentPresets注册；
 * 删除文件头的yp-managed标记即交给用户维护，关闭时只清理仍归插件的文件。
 */

import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { WORKSPACE_GUIDANCE } from './workspace-guidance.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { parse } from 'yaml'
import { childModelDefaults, hasNativeSubagentModelSelection, tunePresetPlugins } from './sub-tune.ts'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { afterConfigChange, type SettingsPathOp, type SettingsScope } from './settings-compat.ts'
import type { ToolsSettings } from './settings.ts'
import { patchPath, profileDir } from './manage-shared.ts'
import { isSelfUpdateInProgress, PACKAGE_NAME } from './self-update.ts'

/** 预设目录名 = 预设 id(下拉里的内部标识;显示名在 preset.yml)。 */
export const LITE_PRESET_ID = 'yp-lite'
export const AGENT_PRESET_SETTINGS_NS = 'agent-preset-registry'
const CORDIS_ORIGINAL = Symbol.for('cordis.original')

export interface PresetSettingsServiceLike {
  describe?: () => readonly { ns: string; value: unknown; revision?: number }[]
  mutate?: (namespace: string, ops: readonly SettingsPathOp[], expectedRevision?: number) => Promise<void>
  update?: (namespace: string, patch: object, expectedRevision?: number) => Promise<void>
}

function unwrapService<T>(service: T | undefined): T | undefined {
  if (service === undefined || service === null) return undefined
  const original = (service as Record<symbol, unknown>)[CORDIS_ORIGINAL]
  return (typeof original === 'object' && original !== null ? original : service) as T
}

/**
 * Check whether this plugin is disabled or removed in the profile manifest / user patch,
 * distinguishing an intentional plugin disable/uninstall from a normal DSH process shutdown.
 */
export async function isPluginDisabledInProfile(
  dir: string = profileDir(),
  userPatchPath: string = patchPath(),
): Promise<boolean> {
  try {
    const rawPkg = await readFile(join(dir, 'package.json'), 'utf8')
    const manifest = JSON.parse(rawPkg) as { dsh?: { profile?: { bundles?: unknown } } }
    const bundles = manifest.dsh?.profile?.bundles
    if (Array.isArray(bundles) && !bundles.includes(PACKAGE_NAME)) return true
  } catch {
    // Missing/unreadable manifest does not prove an intentional disable.
  }
  try {
    const rawPatch = await readFile(userPatchPath, 'utf8')
    const rows = parse(rawPatch) as unknown
    if (Array.isArray(rows)) {
      let disabled: boolean | undefined
      for (const row of rows) {
        if (typeof row !== 'object' || row === null) continue
        const rec = row as Record<string, unknown>
        if (rec.id === 'ypuddin-dsh-tools' || rec.name === PACKAGE_NAME) {
          if (typeof rec.disabled === 'boolean') disabled = rec.disabled
        }
      }
      if (disabled === true) return true
    }
  } catch {
    // Ignore missing/corrupt patch file during cleanup.
  }
  return false
}

/**
 * If DSH's saved default preset (`agent-preset-registry.selectedDefault`) currently points
 * to `yp-lite`, unset it so subsequent new sessions fall back to DSH's built-in default
 * instead of failing with an unknown preset error after this plugin or preset is disabled.
 */
export async function resetDefaultPresetIfLite(
  service: PresetSettingsServiceLike | undefined,
  log: (line: string) => void = () => undefined,
  hmrCtx?: Context,
  initialDelayMs = 0,
): Promise<boolean> {
  if (service === undefined || typeof service.describe !== 'function') return false
  const delays = initialDelayMs > 0 ? [initialDelayMs, 200, 600, 1500] : [0, 150, 500, 1200]
  for (let attempt = 0; attempt < delays.length; attempt += 1) {
    const delay = delays[attempt] ?? 0
    if (delay > 0) await new Promise(resolveDelay => setTimeout(resolveDelay, delay))
    const entry = service.describe().find(item => item.ns === AGENT_PRESET_SETTINGS_NS)
    const value = entry?.value
    const selectedDefault = typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>).selectedDefault
      : undefined
    if (selectedDefault !== LITE_PRESET_ID) return false
    try {
      if (typeof service.mutate === 'function') {
        await afterConfigChange(
          () => service.mutate!(AGENT_PRESET_SETTINGS_NS, [{ op: 'unset', path: ['selectedDefault'] }], entry?.revision),
          hmrCtx,
        )
      } else if (typeof service.update === 'function') {
        await afterConfigChange(
          () => service.update!(AGENT_PRESET_SETTINGS_NS, { selectedDefault: 'standard' }, entry?.revision),
          hmrCtx,
        )
      } else {
        return false
      }
      log('lite-preset: 已将默认预设恢复为 DSH 内置默认值')
      return true
    } catch (error) {
      if (attempt === delays.length - 1) {
        log(`lite-preset: 恢复默认预设失败: ${error instanceof Error ? error.message : String(error)}`)
        return false
      }
    }
  }
  return false
}

/** 所有权标记。内容变了就升版本号,插件据此判断要不要重写。 */
const MANAGED_MARK = 'yp-managed: v11'
const isManagedPresetFile = (value: string): boolean => /^# yp-managed: v\d+\b/.test(value)
const HEADER = `# ${MANAGED_MARK} — 由 @ypuddin-neko/ypuddin-dsh-tools 维护。想手改就删掉这一行,插件从此不再覆盖。\n`

/** Build a complete DSH 0.3.0 composition; platform selection requires no YAML JS tags. */
export const litePresetComposition = (
  platform: NodeJS.Platform = process.platform,
  bundledSkillDir?: string,
  hasProfileContext = true,
): string => `${HEADER}# 轻量模式：对齐 DSH 0.3.0 standard 预设工具集，保留较短提示与更紧的上下文/工具输出预算。
# 人工修改前删除第一行yp-managed标记；原始参考为 web-app/presets/standard.patch.yml（DSH 0.3.0）。

- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    prefix: >-
      You are a coding agent powered by the {{model}} model. Inspect before editing,
      prefer targeted changes, run relevant checks, and report what changed and
      what you could not verify. For multi-step work, use create_goal before
      starting and update_goal only when the objective is met. If you announce
      a next step, take it in the same response unless approval is needed.

      ${WORKSPACE_GUIDANCE.replaceAll('\n', '\n      ')}

# 工作区里的 AGENTS.md / CLAUDE.md;上限压到 16KB,小模型吃不下 64KB 的项目说明。
- id: agent-instructions
  name: '@deepseek-ai/dsh-agent-instructions'
  config:
    maxBytes: 16384

# 当前时间:按会话注入本地日期时间(默认最多每10分钟一次),提醒工具依赖它换算时间。
- id: time-context
  name: '@deepseek-ai/dsh-time-context'

- id: tool-${platform === 'win32' ? 'pwsh' : 'bash'}
  name: '@deepseek-ai/dsh-tool-${platform === 'win32' ? 'pwsh' : 'bash'}'
  config:
    enableRunInBackground: true
    promoteOnTimeout: true

# 与Shell配套：长命令或前台超时后，模型必须能读输出、列任务和停止自己启动的任务。
- id: tool-jobs
  name: '@deepseek-ai/dsh-tool-jobs'

# 提醒:schedule_create/list/view/edit,到点后在原会话里作为后续消息送达。
# 提醒服务与界面在宿主;宿主未提供schedule服务时这四个工具不会注册。
- id: tool-schedule
  name: '@deepseek-ai/dsh-tool-schedule'

# 原生交付卡片：仅声明已经存在的文件，不替模型创建文件。
- id: present
  name: '@deepseek-ai/dsh-tool-present'
  config:
    maxFiles: 4

# 文档渲染/转换/重算（0.3.0 由 tool-office 更名为 tool-document）：按需在加载 Office 技能后才进入工具清单，常态零开销。
- id: tool-document
  name: '@deepseek-ai/dsh-tool-document'

# 运行时 API 只读检查（0.3.0 standard 预设新增）：调试/编写插件时查询宿主与客户端接口。
- id: tool-cordis
  name: '@deepseek-ai/dsh-tool-cordis'

# 插件管理工具（0.3.0 standard 预设新增）：仅在 profile 宿主下启用，每次修改均走审批边界。
- id: tool-plugin-manager
  name: '@deepseek-ai/dsh-plugin-manager/tools'${hasProfileContext ? '' : '\n  disabled: true'}

- id: tool-fs
  name: '@deepseek-ai/dsh-tool-fs'
  config:
    applyPatch: false

- id: tool-fs-search
  name: '@deepseek-ai/dsh-tool-fs-search'
  config:
    sampleOverCapGlobResults: false

# 待办:小模型的外置工作记忆;不开并行进行中,一次只盯一件事。
# (allowParallelInProgress 是必填项,没有默认值——省掉会让整个预设挂载失败)
- id: tool-todo
  name: '@deepseek-ai/dsh-tool-todo'
  config:
    allowParallelInProgress: false

- id: tool-ask-user
  name: '@deepseek-ai/dsh-tool-ask-user'

# 技能:注册表在宿主、按 scope 分层;这两行把本预设接进去——skill-filesystem 发现本地
# 技能根(用户装的技能就在这儿),tool-skill 给模型目录 + 加载器。
- id: skill-filesystem
  name: '@deepseek-ai/dsh-skill-filesystem'${bundledSkillDir === undefined ? '' : `\n  config:\n    customSkillDirs: [${JSON.stringify(bundledSkillDir)}]`}

- id: tool-skill
  name: '@deepseek-ai/dsh-tool-skill'

# 目标:服务和会话驱动在宿主;这里只注册 /goal 命令和 create/update/get_goal 三个工具。
- id: command-goal
  name: '@deepseek-ai/dsh-command-goal'

- id: tool-goal
  name: '@deepseek-ai/dsh-tool-goal'

# 网页:web_search + web_fetch(config 照抄标准预设)。
- id: tool-web
  name: '@deepseek-ai/dsh-tool-web'
  config:
    fetch: true
    searchTimeoutMs: 60000

# 计划模式:exit_plan_mode 工具 + 进入计划模式时注入的规则(文案照抄标准预设)。
- id: planning
  name: cordis:group
  group: true
  isolate:
    planMode: true
  config:
    - id: plan-mode
      name: '@deepseek-ai/dsh-plan-mode'
      config:
        section: |
              You are in plan mode. Stay in plan mode until the user approves your plan through exit_plan_mode or switches the session mode. Imperative language to implement changes means plan the implementation, not execute it. A user's conversational agreement — including an answer confirming something you asked — approves nothing and does not end plan mode; fold the confirmed decision into the plan and submit it through exit_plan_mode.

              Explore first. Use non-mutating reads, searches, static analysis, and checks to ground the plan in the actual repository. Do not edit or write files, change configuration, run formatters or code generation that rewrites tracked files, commit, or otherwise carry out the plan. Prefer existing functions and patterns over new machinery.

              The tool catalog stays the same across modes for request-cache stability. These plan-mode rules override any later tool description or guidance that suggests using mutation tools; those tools remain listed to keep the tool catalog unchanged. Do not use todo_write to track this planning phase: it tracks implementation after an approved plan, while the plan itself belongs in exit_plan_mode.

              Resolve discoverable facts by inspection. Use ask_user_question only for user-owned choices or material ambiguity that inspection cannot answer. Do not ask the user where code lives or how current behavior works when you can find out.

              Make the plan decision-complete: state the goal and success criteria; group implementation changes by subsystem; identify public API, schema, and data-flow changes; cover edge cases, failure modes, tests, acceptance criteria, and explicit assumptions. Keep it concise enough to review but detailed enough that another engineer can implement it without making design decisions.

              When ready, call exit_plan_mode with the complete plan markdown, starting with a # title. Make exit_plan_mode the only and final tool call in that assistant response: it presents the plan for approval, and implementation begins only in a later step after approval. Do not paste the final plan as a plain reply or ask "should I proceed?" through prose or ask_user_question. If review rejects it, incorporate the feedback and present again. If the review channel is unavailable or aborted, stay in plan mode and ask the user to switch modes manually; do not proceed with implementation.

# 委派与工作流:与 DSH 0.3.0 standard 预设保持同一 delegation 分组结构，
# 包含子代理控制(send_message/list_agents/wait_agent)、spawn/fork 委派与 PTC 工作流。
# modelSelection + modelDiscovery 开启以遵循 DSH 原生「插件 → 子智能体」模型设置与本插件默认思考档位。
- id: delegation
  name: cordis:group
  group: true
  isolate:
    workflowEngine: true
  config:
    - id: tool-subagent-control
      name: '@deepseek-ai/dsh-tool-subagent-control'
      config:
        interrupt: false

    - id: tool-subagent
      name: '@deepseek-ai/dsh-tool-subagent'
      config:
        provider: spawn
        toolName: subagent
        modelSelection: true
        modelDiscovery: true

    - id: tool-subagent-fork
      name: '@deepseek-ai/dsh-tool-subagent'
      config:
        provider: fork
        toolName: subagent_fork

    - id: workflow-ptc
      name: '@deepseek-ai/dsh-workflow-ptc'
      config:
        provider: spawn

    - id: tool-workflow
      name: '@deepseek-ai/dsh-tool-workflow'

# 压缩与工具结果裁剪:为高 maxTokens / 中等 contextWindow 的本地模型保留可用压力预算；
# 0.7阈值、0.2近期窗口、4KB工具裁剪。headroom/maxTokens 显式设置，避免官方默认
# headroom(65536) 与 100K 输出上限叠加后没有压力预算，导致自动压缩只记录 warning 不执行。
- id: compaction
  name: cordis:group
  group: true
  isolate:
    compaction: true
    toolResultPruner: true
  config:
    - id: compaction-basic
      name: '@deepseek-ai/dsh-compaction-basic'
      config:
        thresholdRatio: 0.7
        headroomTokens: 4096
        maxTokens: 8192
        retainRatio: 0.2
    - id: command-compact
      name: '@deepseek-ai/dsh-command-compact'
    - id: tool-result-pruner
      name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
      config:
        thresholdChars: 4096
        headChars: 2048
        tailChars: 512
`

const METADATA = `${HEADER}name: 轻量模式
description: 面向第三方 / 本地模型：对齐 DSH 0.3.0 标准工具集（文件、检索、Shell 与后台任务、产物交付、按需文档、时间提醒、技能、目标、网页、计划、子代理、工作流、运行时检查与插件管理），保留较短提示和更紧的上下文/工具输出预算。
order: 2
`

/** DSH home(与 dsh-util-home-paths 的默认解析一致:DSH_HOME 或 ~/.dsh)。 */
function dshHome(): string {
  const env = process.env.DSH_HOME
  return env !== undefined && env.length > 0 ? env : join(homedir(), '.dsh')
}

/** 预设目录。 */
export function litePresetDir(): string {
  return join(dshHome(), '.agent-presets', LITE_PRESET_ID)
}

/** 读文件;不存在返回 undefined。 */
async function readOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * 一个文件的收敛:缺失或仍带标记且内容不同 → 重写;用户去掉标记 → 一律不碰。
 * @returns 'written' | 'kept' | 'user-owned'
 */
async function reconcileFile(path: string, content: string): Promise<'written' | 'kept' | 'user-owned'> {
  const current = await readOrUndefined(path)
  if (current !== undefined && !isManagedPresetFile(current)) return 'user-owned'
  if (current === content) return 'kept'
  await writeFile(path, content, 'utf8')
  return 'written'
}

/** 装上(开启时落盘并跟版本;关闭时只删仍归插件的文件)。 */
export function resolveBundledDshSkills(baseUrls: readonly (string | URL)[]): string | undefined {
  for (const base of baseUrls) {
    try {
      const dir = join(dirname(createRequire(base).resolve('@deepseek-ai/dsh-agent-preset/package.json')), 'skills')
      if (existsSync(dir)) return dir
    } catch { /* This profile may not expose the bundled preset package. */ }
  }
  return undefined
}

async function apply(
  on: boolean,
  log: (line: string) => void,
  bundledSkillDir?: string,
  hasProfileContext = true,
): Promise<void> {
  const dir = litePresetDir()
  const files: [string, string][] = [
    [join(dir, 'agent.cordis.yml'), litePresetComposition(process.platform, bundledSkillDir, hasProfileContext)],
    [join(dir, 'preset.yml'), METADATA],
  ]
  if (on) {
    await mkdir(dir, { recursive: true })
    log('lite-preset: 更新 DSH 0.3.0 轻量组装（对齐 standard 工具集：后台任务、产物交付、按需文档、时间提醒、子代理、工作流、运行时检查与插件管理）')
    for (const [path, content] of files) {
      const result = await reconcileFile(path, content)
      if (result === 'written') log(`lite-preset: 写入 ${path}`)
      else if (result === 'user-owned') log(`lite-preset: ${path} 已被用户接管,不覆盖`)
    }
    return
  }
  let removed = 0
  for (const [path] of files) {
    const current = await readOrUndefined(path)
    if (current === undefined) continue
    if (!isManagedPresetFile(current)) {
      log(`lite-preset: ${path} 已被用户接管,保留`)
      continue
    }
    await rm(path)
    removed += 1
  }
  if (removed === files.length) {
    // Only remove an empty directory; unrelated user files are never ours.
    await rmdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST' && error.code !== 'ENOENT') throw error
    })
    log('lite-preset: 已移除')
  }
}

/**
 * 安装轻量预设管理。
 * @param scope - 插件设置作用域(读 `litePresetEnabled`)。
 * @param log - 日志出口。
 * @returns 卸载器(停止监听并释放预设注册;用户接管的文件保留)。
 */
export function installLitePreset(ctx: Context, scope: SettingsScope<ToolsSettings>, log: (line: string) => void): () => void {
  // Capture unwrapped root settings service up front so disposal cleanup can still
  // unset `agent-preset-registry.selectedDefault` after this plugin fiber tears down.
  const readCtx = (c: Context, key: string): unknown =>
    typeof (c as { get?: (k: string) => unknown }).get === 'function' ? (c as { get: (k: string) => unknown }).get(key) : undefined
  const boundDir = profileDir()
  const boundPatch = patchPath()
  const entry = process.argv[1]
  const bundledSkillDir = resolveBundledDshSkills([
    import.meta.url, join(boundDir, 'package.json'), ...(entry && isAbsolute(entry) ? [entry] : []),
  ])
  const rawSettings = unwrapService(readCtx(ctx, 'settings') as PresetSettingsServiceLike | undefined)
  const rawHmr = unwrapService(readCtx(ctx, 'hmr'))
  const hmrCarrier = rawHmr === undefined ? undefined : ({ get: (key: string) => key === 'hmr' ? rawHmr : undefined } as unknown as Context)
  const fiber = ctx.inject(['agentPresets'], child => {
    const activeSettings = unwrapService(readCtx(child, 'settings') as PresetSettingsServiceLike | undefined) ?? rawSettings
    let stopped = false
    let last: string | undefined
    let unregister: (() => Promise<void>) | undefined
    let chain: Promise<void> = Promise.resolve()
    const hasProfileContext = readCtx(child, 'profileContext') !== undefined || readCtx(ctx, 'profileContext') !== undefined
    const sync = (): void => {
      const on = scope.get().litePresetEnabled !== false
      const defaults = childModelDefaults(scope.get(), hasNativeSubagentModelSelection(child))
      const signature = JSON.stringify([on, defaults])
      if (signature === last) return
      last = signature
      chain = chain.then(async () => {
        if (stopped) return
        if (unregister !== undefined) { await unregister(); unregister = undefined }
        await apply(on, log, bundledSkillDir, hasProfileContext)
        if (!on) {
          await resetDefaultPresetIfLite(activeSettings, log, child)
          return
        }
        if (stopped) return
        const dir = litePresetDir()
        const plugins = tunePresetPlugins(parse(await readFile(join(dir, 'agent.cordis.yml'), 'utf8')), defaults, {}, LITE_PRESET_ID)
        const meta = parse(await readFile(join(dir, 'preset.yml'), 'utf8'))
        unregister = await child.agentPresets.register({ ...meta, id: LITE_PRESET_ID, plugins })
      }).catch((error: unknown) => { last = undefined; log(`lite-preset: ${String(error)}`) })
    }
    child.effect(() => {
      const unwatch = scope.watch(sync)
      sync()
      return async () => {
        stopped = true
        unwatch()
        await chain
        await unregister?.()
        if (!isSelfUpdateInProgress(boundDir) && await isPluginDisabledInProfile(boundDir, boundPatch)) {
          // Run outside the HMR disposal transaction without relying on disposed `child`.
          // Give PluginManager ~50ms to release `package.json.lock` before mutating settings.
          void resetDefaultPresetIfLite(activeSettings, log, hmrCarrier, 50)
        }
      }
    })
  })
  return () => { void fiber.dispose() }
}
