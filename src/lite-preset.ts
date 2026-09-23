/**
 * 「轻量模式」Agent 预设——面向第三方 / 本地模型的精简组装。
 *
 * 为什么要有它:官方「标准模式」一句话没说就塞给模型 28 个工具(schema ≈ 8.5k
 * tokens)+ 约 2k tokens 的系统提示,合计 ≈ 11k tokens 固定开销。DeepSeek V4 是
 * 128k+ 窗口、又是对着这套脚手架训出来的,无感;一个 32k 窗口的 27B 本地模型上来
 * 就丢 1/3 上下文,还要在 28 个工具里挑对、参数填对,效果自然差一截。这个预设保留
 * 干活必需的能力(读 / 写 / 编辑 / 检索 / Shell / 待办 / 提问 / 技能 / 目标 / 网页 /
 * 计划模式 / 子代理 / 工作流),砍掉后台代理管理三件套(list_agents / send_message /
 * interrupt_agent ≈ 840 tokens)、后台任务 jobs 三件(≈ 460)、ralph、产物,系统提示
 * 更短、工具结果裁得更紧、压缩早一点触发。实测固定开销从标准的 ≈ 10.8k 降到 ≈ 8.3k
 * (省 23%;技能目录 / 目标 / 工作流各自还往系统提示加段落,所以比只算工具 schema 多
 * 一截)。各工具 schema 的实测开销(chars/3.6):workflow 1143、bash 922、subagent 两把
 * 各 ≈ 430、目标三件 ≈ 660、技能 122、网页两件 ≈ 210——技能和网页几乎免费,最贵的是
 * 工作流。
 *
 * 怎么接:DSH 的 `agent-presets` 把 `<DSH_HOME>/.agent-presets/<id>/` 当用户预设根
 * (`agent.cordis.yml` 组装 + `preset.yml` 显示名),发现是不缓存的——文件落地就出现
 * 在首页的模式下拉里,不用重启。插件负责把这两个文件写进去并随版本更新;文件头一行
 * `yp-managed` 标记是所有权凭证:用户删掉那行就是接管为手写,插件从此不再覆盖;
 * 关闭功能时也只删仍带标记的文件。
 *
 * 预设里不用 `!!js`(pwsh 行直接不写,这是 macOS 部署);需要 isolate 的组
 * (compaction / planning / delegation)照抄标准预设的 isolate 声明。**凡标准预设写了 config
 * 的行,字段集照抄**:插件 Config 里有必填无默认的字段(tool-todo 的
 * allowParallelInProgress 就是),省掉会在切换时报 "missing required value"。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/lite-preset
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { parse } from 'yaml'
import { childModelDefaults, tunePresetPlugins } from './sub-tune.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import type { SettingsScope } from './settings-compat.ts'
import type { ToolsSettings } from './settings.ts'

/** 预设目录名 = 预设 id(下拉里的内部标识;显示名在 preset.yml)。 */
export const LITE_PRESET_ID = 'yp-lite'

/** 所有权标记。内容变了就升版本号,插件据此判断要不要重写。 */
const MANAGED_MARK = 'yp-managed: v4'
const HEADER = `# ${MANAGED_MARK} — 由 @ypuddin-neko/ypuddin-dsh-tools 维护。想手改就删掉这一行,插件从此不再覆盖。\n`

/**
 * 工作流引擎行。DSH 0.1.6 删掉了 `dsh-workflow-worker-thread`,标准预设换成
 * `dsh-workflow-ptc`(PTC 运行时由宿主组合提供,预设不用管);0.1.5 只有前者。
 * 预设文件引用一个宿主没有的包会整个加载失败,所以按宿主实际装了哪个来写。
 */
type WorkflowEngine = 'ptc' | 'worker-thread'

const WORKFLOW_ROWS: Record<WorkflowEngine, string> = {
  ptc: `    - id: workflow-ptc
      name: '@deepseek-ai/dsh-workflow-ptc'
      config:
        provider: spawn`,
  'worker-thread': `    - id: workflow-worker-thread
      name: '@deepseek-ai/dsh-workflow-worker-thread'
      config:
        provider: spawn`,
}

const composition = (engine: WorkflowEngine): string => `${HEADER}# 轻量模式:面向第三方 / 本地模型的精简组装。保留读 / 写 / 编辑 / 检索 / Shell / 待办 /
# 提问 / 技能 / 目标 / 网页 / 计划模式 / 子代理(派出去等结果的 one-shot 形态)/ 工作流;
# 不带后台代理管理三件套(list_agents、send_message、interrupt_agent)、后台任务 jobs、
# ralph、产物。要增删某个能力,照 DSH 自带的标准预设
# (packages/preset/agent-presets/presets/standard/agent.cordis.yml)抄对应的行即可;
# 给窄窗口的本地模型再瘦身的话,最值得先删的是 delegation 组(workflow 一个工具 ≈ 1.1k)。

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

- id: tool-bash
  name: '@deepseek-ai/dsh-tool-bash'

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
# 回来;不用 continuable,省掉 send_message / interrupt_agent / list_agents 三个工具
# (≈700 tokens)也省掉小模型管后台代理的心智负担。
# enableRunInBackground 关掉:one-shot 的后台路径要靠 job_output 领结果,而这里
# 没带 tool-jobs,开着就是一条死路;关了顺带省掉 run_in_background 这个参数。
# maxDepth 1:子代理不能再派子代理——本地模型一次只服务一个请求,嵌套只会排队。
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
# subagent_spawn 工具,也不需要 subagent-control 三件套。这是全场最贵的单个工具
# (schema ≈ 1.1k tokens),窄窗口的本地模型嫌重就整组删掉。
- id: delegation
  name: cordis:group
  group: true
  isolate:
    workflowEngine: true
  config:
${WORKFLOW_ROWS[engine]}

    - id: tool-workflow
      name: '@deepseek-ai/dsh-tool-workflow'

# 压缩与工具结果裁剪:窄窗口下早一点压(0.8→0.7,给输出留头寸)、留多一点近期
# 对话(0.16→0.2),工具输出超 4KB 就只保留头 2KB + 尾 512B(标准预设是 8K/4K/1K)。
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
description: 面向第三方 / 本地模型:标准模式的干活能力(文件、Shell、检索、技能、目标、网页、计划、子代理、工作流)都在,去掉后台代理管理与后台任务,提示更短、工具结果裁得更紧,固定开销省两成多。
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

/**
 * 宿主装的是哪个工作流引擎:看 profile 链接农场 `<DSH_HOME>/profiles/node_modules/@deepseek-ai/`
 * 里哪个包在(stat 会跟符号链接,升级后残留的悬空链接算不在)。两个都摸不到就按当前
 * 上游(ptc)写——预设文件里只能写一个名字,宁可押新版。
 */
async function detectWorkflowEngine(): Promise<WorkflowEngine> {
  const farm = join(dshHome(), 'profiles', 'node_modules', '@deepseek-ai')
  const present = async (pkg: string): Promise<boolean> => stat(join(farm, pkg)).then(() => true, () => false)
  if (await present('dsh-workflow-ptc')) return 'ptc'
  if (await present('dsh-workflow-worker-thread')) return 'worker-thread'
  return 'ptc'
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
  const engine = await detectWorkflowEngine()
  const files: [string, string][] = [
    [join(dir, 'agent.cordis.yml'), composition(engine)],
    [join(dir, 'preset.yml'), METADATA],
  ]
  if (on) {
    await mkdir(dir, { recursive: true })
    log(`lite-preset: 工作流引擎按宿主取 ${engine === 'ptc' ? 'dsh-workflow-ptc' : 'dsh-workflow-worker-thread'}`)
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
