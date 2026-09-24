/**
 * 「轻量模式」：DSH 0.1.7 的精简原生工具预设。
 * 保留文件、检索、Shell、任务收尾、产物交付、技能、目标、网页、计划和同步委派；
 * 不加入可持续代理管理、全套交互终端、LSP或需要额外索引后端的历史检索工具。
 * 缩短的是默认提示和工具输出预算，不承诺固定的token节省比例。
 *
 * 0.1.7不再扫描旧预设目录。插件保存可编辑YAML，并通过agentPresets注册；
 * 删除文件头的yp-managed标记即交给用户维护，关闭时只清理仍归插件的文件。
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { parse } from 'yaml'
import { childModelDefaults, tunePresetPlugins } from './sub-tune.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import type { SettingsScope } from './settings-compat.ts'
import type { ToolsSettings } from './settings.ts'

/** 预设目录名 = 预设 id(下拉里的内部标识;显示名在 preset.yml)。 */
export const LITE_PRESET_ID = 'yp-lite'

/** 所有权标记。内容变了就升版本号,插件据此判断要不要重写。 */
const MANAGED_MARK = 'yp-managed: v6'
const HEADER = `# ${MANAGED_MARK} — 由 @ypuddin-neko/ypuddin-dsh-tools 维护。想手改就删掉这一行,插件从此不再覆盖。\n`

/** Build a complete 0.1.7 composition; platform selection requires no YAML JS tags. */
export const litePresetComposition = (platform: NodeJS.Platform = process.platform): string => `${HEADER}# 轻量模式：保留核心工作能力及完整的后台Shell收尾和产物交付流程。
# 子代理继续使用同步one-shot，不默认增加后台代理管理、LSP、历史全文检索或完整终端。
# 人工修改前删除第一行yp-managed标记；原始参考为web-app/presets/standard.patch.yml。

- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    prefix: >-
      You are a coding agent powered by the {{model}} model. Work in small verified
      steps: inspect before you edit, prefer targeted edits over rewrites, run the
      relevant check after a change, and report plainly what you did and what you
      could not verify.
    suffix: Your working directory is {{cwd}}.

# 工作区里的 AGENTS.md / CLAUDE.md;上限压到 16KB,小模型吃不下 64KB 的项目说明。
- id: agent-instructions
  name: '@deepseek-ai/dsh-agent-instructions'
  config:
    maxBytes: 16384

- id: tool-${platform === 'win32' ? 'pwsh' : 'bash'}
  name: '@deepseek-ai/dsh-tool-${platform === 'win32' ? 'pwsh' : 'bash'}'
  config:
    enableRunInBackground: true
    promoteOnTimeout: true

# 与Shell配套：长命令或前台超时后，模型必须能读输出、列任务和停止自己启动的任务。
- id: tool-jobs
  name: '@deepseek-ai/dsh-tool-jobs'

# 原生交付卡片：仅声明已经存在的文件，不替模型创建文件。
- id: present
  name: '@deepseek-ai/dsh-tool-present'
  config:
    maxFiles: 4

- id: tool-fs
  name: '@deepseek-ai/dsh-tool-fs'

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
  name: '@deepseek-ai/dsh-skill-filesystem'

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
              You are in plan mode. Stay in plan mode until exit_plan_mode succeeds or the user switches the session mode. Imperative language to implement changes means plan the implementation, not execute it. A user's conversational agreement — including an answer confirming something you asked — approves nothing and does not end plan mode; fold the confirmed decision into the plan and submit it through exit_plan_mode.

              Explore first. Use non-mutating reads, searches, static analysis, and checks to ground the plan in the actual repository. Do not edit or write files, change configuration, run formatters or code generation that rewrites tracked files, commit, or otherwise carry out the plan. Prefer existing functions and patterns over new machinery.

              The tool catalog stays the same across modes for request-cache stability. These plan-mode rules override any later tool description or guidance that suggests using mutation tools; those tools remain listed to keep the tool catalog unchanged. Do not use todo_write to track this planning phase: it tracks implementation after an approved plan, while the plan itself belongs in exit_plan_mode.

              Resolve discoverable facts by inspection. Use ask_user_question only for user-owned choices or material ambiguity that inspection cannot answer. Do not ask the user where code lives or how current behavior works when you can find out.

              Make the plan decision-complete: state the goal and success criteria; group implementation changes by subsystem; identify public API, schema, and data-flow changes; cover edge cases, failure modes, tests, acceptance criteria, and explicit assumptions. Keep it concise enough to review but detailed enough that another engineer can implement it without making design decisions.

              When ready, call exit_plan_mode with the complete plan markdown, starting with a # title. Make exit_plan_mode the only and final tool call in that assistant response: it presents the plan for approval, and implementation begins only in a later step after approval. Do not paste the final plan as a plain reply or ask "should I proceed?" through prose or ask_user_question. If review rejects it, incorporate the feedback and present again. If the review channel is unavailable or aborted, stay in plan mode and ask the user to switch modes manually; do not proceed with implementation.

# 子代理:spawn(独立上下文)与 fork(共享上下文)两把,one-shot——派出去、等结果、
# 回来；不带send_message / interrupt_agent / list_agents，减少持续代理调度负担。
# 子代理仍采用同步结果返回；job_*提供给后台Shell，不额外开启后台委派。
# maxDepth 1:限制递归委派，控制小模型的并发与上下文开销。
# modelSelectionSettings 开着,子代理模型 / 思考档位跟 DSH 设置与本插件的「子代理
# 模型」走。
# toolName 故意不叫 subagent:开了 modelSelectionSettings 的 spawn 工具是按 Agent 惰性
# 注册的,空会话切预设(agentPresets/select)时新旧两个预设的监听器按首次挂载顺序跑,
# 若新预设先跑,它注册 subagent 时旧预设的同名工具还没摘 → 重名抛错 → 这个会话里
# spawn 工具消失(官方 cordis→standard 也复现,DSH 上游 bug,源码里
# TODO(subagent-dup-toolname) 认了)。换个名字两个方向都不碰撞;UI 按 subagent_ 前缀
# 识别子代理调用,卡片渲染不受影响。
- id: tool-subagent
  name: '@deepseek-ai/dsh-tool-subagent'
  config:
    provider: spawn
    toolName: subagent_spawn
    modelSelectionSettings: true
    backgroundMode: one-shot
    enableRunInBackground: false
    maxDepth: 1

- id: tool-subagent-fork
  name: '@deepseek-ai/dsh-tool-subagent'
  config:
    provider: fork
    toolName: subagent_fork
    backgroundMode: one-shot
    enableRunInBackground: false
    maxDepth: 1

# 工作流:workflow 工具 + 它的引擎。引擎(workflowEngine)只有 agent 内部读,照标准预设
# 放进一个 isolate 的组;引擎派子代理走 ctx.subagents 的 spawn 通道,不依赖上面的
# subagent_spawn 工具，也不需要subagent-control三件套。工作流schema较大，
# 用户需要进一步缩减时可接管文件后移除此组。
- id: delegation
  name: cordis:group
  group: true
  isolate:
    workflowEngine: true
  config:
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
description: 面向第三方 / 本地模型：文件、检索、Shell与后台任务收尾、产物交付、技能、目标、网页、计划、同步子代理和工作流；保留较短提示和更紧的工具输出预算。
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
  if (current !== undefined && !current.includes('yp-managed:')) return 'user-owned'
  if (current === content) return 'kept'
  await writeFile(path, content, 'utf8')
  return 'written'
}

/** 装上(开启时落盘并跟版本;关闭时只删仍归插件的文件)。 */
async function apply(on: boolean, log: (line: string) => void): Promise<void> {
  const dir = litePresetDir()
  const files: [string, string][] = [
    [join(dir, 'agent.cordis.yml'), litePresetComposition()],
    [join(dir, 'preset.yml'), METADATA],
  ]
  if (on) {
    await mkdir(dir, { recursive: true })
    log('lite-preset: 更新0.1.7轻量组装（后台Shell管理、产物交付、PTC工作流）')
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
    if (!current.includes('yp-managed:')) {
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
  const fiber = ctx.inject(['agentPresets'], child => {
    let stopped = false
    let last: string | undefined
    let unregister: (() => Promise<void>) | undefined
    let chain: Promise<void> = Promise.resolve()
    const sync = (): void => {
      const on = scope.get().litePresetEnabled !== false
      const defaults = childModelDefaults(scope.get())
      const signature = JSON.stringify([on, defaults])
      if (signature === last) return
      last = signature
      chain = chain.then(async () => {
        if (stopped) return
        if (unregister !== undefined) { await unregister(); unregister = undefined }
        await apply(on, log)
        if (!on || stopped) return
        const dir = litePresetDir()
        const plugins = tunePresetPlugins(parse(await readFile(join(dir, 'agent.cordis.yml'), 'utf8')), defaults, {}, LITE_PRESET_ID)
        const meta = parse(await readFile(join(dir, 'preset.yml'), 'utf8'))
        unregister = await child.agentPresets.register({ ...meta, id: LITE_PRESET_ID, plugins })
      }).catch((error: unknown) => { last = undefined; log(`lite-preset: ${String(error)}`) })
    }
    child.effect(() => {
      const unwatch = scope.watch(sync)
      sync()
      return async () => { stopped = true; unwatch(); await chain; await unregister?.() }
    })
  })
  return () => { void fiber.dispose() }
}
