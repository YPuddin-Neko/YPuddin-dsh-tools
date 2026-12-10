/**
 * The toolbox settings section: one namespace carrying every feature's fields,
 * its schema, and the whole-section validator that composes the per-feature
 * validators.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/settings
 */

import z from '@deepseek-ai/schemastery'
import type { Volatile } from '@deepseek-ai/cordis'
import { validateRemoteAccessSettings } from './remote-access.ts'
import type { RemoteAccessSettings } from './remote-access.ts'
import type { LegacyVisionSettings } from './vision-retirement.ts'
import { validateMemorySettings } from './memory.ts'

/** The whole toolbox settings section: remote access plus the standalone features. */
export interface ToolsSettings extends RemoteAccessSettings, LegacyVisionSettings {
  /** Project the sandbox-escalation tool surface per session (fixes third-party tool-call loops under full access); on by default. */
  sandboxEscalationFix: boolean
  /** Client-side UI tweaks (原生功能优化) master switch; off by default. Each sub-item has its own toggle. */
  uiOptimize: boolean
  /** 原生功能优化子项:官方导航栏优化(dock 涟漪、未加载刻度观感拉平、悬停卡片补该轮日期时间——宿主从 turn/start 事件供时,未加载轮次也有);随总开关生效。0.56.0 起并入原 optRailTime;插件版对话导航栏(chat-nav)同版退役删除。 */
  optRailAnim: boolean
  /** Legacy profile field; scrolling is owned by DSH 0.2.1. */
  optStickBottom: boolean
  /** 原生功能优化子项:超长粘贴自动转 .txt 附件(附件只给模型一行句柄+只读路径,不挤占上下文);随总开关生效。 */
  optPasteFile: boolean
  /** 原生功能优化子项:给 DSH 原生「已归档会话」页每行补一个「删除」(从硬盘删掉会话目录、回收磁盘;原生只有取消归档);随总开关生效。 */
  optArchiveDelete: boolean
  /** 转附件的字数阈值(下限 500,默认 4000)。 */
  pasteFileChars: number
  /** 「轻量模式」Agent 预设(面向第三方 / 本地模型的精简组装),写进 <DSH_HOME>/.agent-presets/yp-lite;默认开。 */
  litePresetEnabled: boolean
  /** 原生功能优化子项:禁用启动自动打开浏览器(等效常驻 --no-open,写补丁层覆盖 web-runtime 行);随总开关生效,下次启动生效。 */
  optNoAutoOpen: boolean
  /** 原生功能优化子项:模型与思考强度座(以 priority -100 顶替原生 conversation.input.model:触发钮"模型 · 档位",弹层滑轨调档+模型列表;会话模型 id 已不在目录且 provider 仅剩一模型时调档顺带自愈切正;关闭即注销,原生座回来);随总开关生效。 */
  optThinkEffort: boolean
  /** Expose read-only PNG comparisons that return text instead of image attachments. */
  optRenderCompare: boolean
  /** Standard preset workspace guidance; does not alter runtime permissions. */
  optWorkspaceGuidance: boolean
  /** 解锁发送图片大小上限: single-image byte cap in MB (0 = keep DSH defaults: 3.5MB ≤ rc.8, 20MiB + 2048px/4MiB normalization ≥ 0.1.1). Patches attachment-local incl. normalization caps; needs a restart. */
  imageMaxMb: number
  /** 模型流空闲超时(秒):写进 llm-deepseek 顶层与 llm-pi-ai 每个 provider 的 streamIdleTimeoutMs;0=撤销插件覆盖，恢复此前配置。随总开关生效,settings 热应用即时生效。 */
  llmIdleTimeoutSec: number
  /** Internal recovery ledger for timeout fields written by the toolbox. */
  llmTimeoutManaged: Record<string, { previous: number | null; written: number }>
  /** 模型能力自动探测:llm-pi-ai 里没写 reasoningEfforts 的模型条目,按端点元数据(llm-deck /api/models、llama.cpp /props)自动补思考档位与房规 compat;只补空缺不覆盖、启动+配置变化时各探一次;默认开。 */
  modelProbe: boolean
  /** 子代理模型路由 provider(与 subModel 成对;空=继承父会话)。写补丁层 tool-subagent.agentOptions,热重载,新委派生效。 */
  subProvider: string
  /** 子代理模型路由 model id(与 subProvider 成对)。 */
  subModel: string
  /** 子代理思考档位(off/low/medium/high/xhigh/max;空=不干预)。档位需子代理生效路由支持,否则该次委派被原生校验拒绝。 */
  subEffort: '' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  /** 插件管理: enable/disable profile plugins + install/remove packages via the plugins route; off by default. */
  pluginsEnabled: boolean
  /** MCP 管理: add/remove MCP servers by editing the hot-reloaded patch layer; off by default. */
  mcpEnabled: boolean
  /** Skills 管理: add/remove skills in the user skill root; off by default. */
  skillsEnabled: boolean
  /** Git 工具: branch selector above the composer + commit graph, backed by the git route; off by default. */
  gitEnabled: boolean
  /** 文件工作台: right-side workspace file panel (tree/edit/preview), session-scoped; off by default. */
  workbenchEnabled: boolean
  /** 活动面板:工作台角钮左边的「智能体/产物/进程/来源」快报抽屉,会话有活动时自动弹出; on by default. */
  activityEnabled: boolean
  /** 工作台浏览器新标签默认模式: proxy (host reverse-proxy) / direct (sandboxed iframe) / unlock (no sandbox). */
  workbenchWebMode: 'proxy' | 'direct' | 'unlock'
  /** 工作台终端字号 in px (9–22; xterm accepts fractional sizes). */
  workbenchTermFontSize: number
  /** 工作台浏览器可执行文件:检测列表里用户选中的路径;空 = 自动(首个检测到的)。 */
  browserExecutable: string
  /** 启用浏览器工具调用: register the agent-facing `browser` tool (gated under workbenchEnabled); on by default. */
  agentBrowserEnabled: boolean
  /** 浏览器工具画中画: floating watch window that auto-pops while the agent drives the browser; on by default. */
  agentBrowserPip: boolean
  /** 必应网页搜索: web_search 后端从无头 Chrome 开 bing.com 搜索(免费+微软账户积分); off by default. */
  bingSearchEnabled: boolean
  /** 宠物: the desk-pet widget mirroring the current session's state; off by default. */
  petEnabled: boolean
  /** 宠物大小: on-screen height in px. */
  petSize: number
  /** 宠物不透明度: 20–100 (%). */
  petOpacity: number
  /** 宠物状态徽章: show the emoji state badge near her head. */
  petShowBadge: boolean
  /** 宠物眼神跟随鼠标. */
  petGaze: boolean
  /** 宠物眨眼. */
  petBlink: boolean
  /** 宠物摇尾. */
  petWag: boolean
  /** 主题: whole-panel skin packs (登记于 client 主题注册表); off by default. */
  themeEnabled: boolean
  /** 当前主题 id(主题设置页里选);首个主题包 'stardew'. */
  themeActive: string
  /** 星露谷子项:像素字体(缝合像素,含中文);随主题生效. */
  themePixelFont: boolean
  /** 星露谷子项:像素光标(游戏箭头/手型);随主题生效. */
  themeCursor: boolean
  /** 记忆: mem0-backed long-term memory (agent tool + settings UI); off by default. */
  memoryEnabled: boolean
  /** mem0 服务器地址 (e.g. http://192.168.1.10:8888); empty = unconfigured. */
  mem0Url: string
  /** mem0 admin API key — used host-side only; config-route reads return a mask. */
  mem0ApiKey: string
  /** 记忆作用域: user_id every memory is stored/queried under (shared across agents). */
  memoryUserId: string
  /** 记忆作用域: agent_id stamped on memories this DSH instance saves. */
  memoryAgentId: string
  /** 启用记忆工具调用: register the agent-facing `memory` tool; on by default (under memoryEnabled). */
  memoryToolEnabled: boolean
  /** 自动召回: inject relevant memories into every turn's first model call (agent/pre-step). */
  memoryAutoRecall: boolean
  /** 自动采集: hand each finished turn's user text to mem0 for extraction. */
  memoryAutoCapture: boolean
  /** 自动召回条数上限 (1–20). */
  memoryRecallLimit: number
  /** Host-side copy of the LLM api_key last written to mem0 — probe fallback (mem0 redacts reads); masked from clients. */
  memoryLlmApiKey: string
  /** Host-side copy of the embedding api_key last written to mem0 — probe fallback; masked from clients. */
  memoryEmbApiKey: string
}

/** 0.1.7's live Config shape: every toolbox field is a Volatile reference. */
export type ToolsConfig = { [K in keyof ToolsSettings]: Volatile<ToolsSettings[K]> }

/** Schema and composition-layer defaults for the toolbox settings section. */
export const Config = z.object({
  enabled: z.boolean().default(false).volatile(),
  port: z.natural().min(1).max(65535).default(3081).volatile(),
  allowedClientIps: z.array(z.string()).default([]).volatile(),
  sandboxEscalationFix: z.boolean().default(true).volatile(),
  // Legacy input for the one-time transfer to native model settings.
  visionEnabled: z.boolean().default(false).volatile(),
  visionGlobalModel: z.string().default('').volatile(),
  visionModels: z.array(z.string()).default([]).volatile(),
  visionManaged: z.dict(z.union([z.array(z.string()), z.const(null)])).default({}).volatile(),
  uiOptimize: z.boolean().default(false).volatile(),
  optRailAnim: z.boolean().default(true).volatile(),
  optStickBottom: z.boolean().default(true).volatile(),
  optPasteFile: z.boolean().default(true).volatile(),
  optArchiveDelete: z.boolean().default(true).volatile(),
  pasteFileChars: z.number().step(1).min(500).default(4000).volatile(),
  litePresetEnabled: z.boolean().default(true).volatile(),
  optNoAutoOpen: z.boolean().default(false).volatile(),
  optRenderCompare: z.boolean().default(false).volatile(),
  optWorkspaceGuidance: z.boolean().default(true).volatile(),
  optThinkEffort: z.boolean().default(true).volatile(),
  imageMaxMb: z.natural().min(0).max(200).default(0).volatile(),
  llmIdleTimeoutSec: z.natural().min(0).max(86400).default(0).volatile(),
  llmTimeoutManaged: z.dict(z.object({ previous: z.union([z.number(), z.const(null)]), written: z.number() })).default({}).volatile(),
  modelProbe: z.boolean().default(true).volatile(),
  subProvider: z.string().default('').volatile(),
  subModel: z.string().default('').volatile(),
  subEffort: z.union([z.const(''), z.const('off'), z.const('minimal'), z.const('low'), z.const('medium'), z.const('high'), z.const('xhigh'), z.const('max')]).default('').volatile(),
  pluginsEnabled: z.boolean().default(false).volatile(),
  mcpEnabled: z.boolean().default(false).volatile(),
  skillsEnabled: z.boolean().default(false).volatile(),
  gitEnabled: z.boolean().default(false).volatile(),
  workbenchEnabled: z.boolean().default(false).volatile(),
  activityEnabled: z.boolean().default(true).volatile(),
  workbenchWebMode: z.union([z.const('proxy'), z.const('direct'), z.const('unlock')]).default('proxy').volatile(),
  workbenchTermFontSize: z.number().min(9).max(22).default(12.5).volatile(),
  browserExecutable: z.string().default('').volatile(),
  agentBrowserEnabled: z.boolean().default(true).volatile(),
  agentBrowserPip: z.boolean().default(true).volatile(),
  bingSearchEnabled: z.boolean().default(false).volatile(),
  petEnabled: z.boolean().default(false).volatile(),
  petSize: z.natural().min(120).max(600).default(320).volatile(),
  petOpacity: z.natural().min(20).max(100).default(100).volatile(),
  petShowBadge: z.boolean().default(true).volatile(),
  petGaze: z.boolean().default(true).volatile(),
  petBlink: z.boolean().default(true).volatile(),
  petWag: z.boolean().default(true).volatile(),
  themeEnabled: z.boolean().default(false).volatile(),
  themeActive: z.string().default('stardew').volatile(),
  themePixelFont: z.boolean().default(true).volatile(),
  themeCursor: z.boolean().default(true).volatile(),
  memoryEnabled: z.boolean().default(false).volatile(),
  mem0Url: z.string().default('').volatile(),
  mem0ApiKey: z.string().role('secret').default('').volatile(),
  memoryUserId: z.string().default('me').volatile(),
  memoryAgentId: z.string().default('dsh').volatile(),
  memoryToolEnabled: z.boolean().default(true).volatile(),
  memoryAutoRecall: z.boolean().default(true).volatile(),
  memoryAutoCapture: z.boolean().default(true).volatile(),
  memoryRecallLimit: z.natural().min(1).max(20).default(6).volatile(),
  memoryLlmApiKey: z.string().role('secret').default('').volatile(),
  memoryEmbApiKey: z.string().role('secret').default('').volatile(),
})

/** Whole-section validation: the remote-access and memory fields. */
export function validateToolsSettings(value: ToolsSettings): void {
  validateRemoteAccessSettings(value)
  validateMemorySettings(value)
}
