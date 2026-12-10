import z from "@deepseek-ai/schemastery";
import { IncomingMessage } from "node:http";
import { SandboxMode } from "@deepseek-ai/dsh-sandbox";
import { Context, Volatile } from "@deepseek-ai/cordis";
import { SettingsNamespace } from "@deepseek-ai/dsh-settings";
import { Agent } from "@deepseek-ai/dsh-agent";
import { SessionId } from "@deepseek-ai/dsh-session";
//#region src/constants.d.ts
/**
 * Build-stamped plugin version, echoed by the config route. The browser half
 * carries the same value from the same build; a mismatch (or an unreachable
 * route) tells the UI the running DSH process predates the installed plugin,
 * so it can say "restart DSH" instead of silently disabling the toggles.
 */
declare const PLUGIN_VERSION: string;
/** Settings namespace: one section carries every YPuddin toolbox feature. */
declare const SETTINGS_NAMESPACE: SettingsNamespace;
/** Web route the browser half reads and writes this plugin's settings through. */
declare const CONFIG_ROUTE_PATH = "/ypuddin/settings";
//#endregion
//#region ../dsh-0.2.2-rc.5/vendor/cosmokit/lib/types/misc.d.ts
/** String/symbol keyed dictionary type. */
type Dict<T = any, K extends string | symbol = string> = { [key in K]: T; };
//#endregion
//#region src/settings-compat.d.ts
type SettingsPathOp = {
  op: 'set';
  path: readonly string[];
  value: unknown;
} | {
  op: 'unset';
  path: readonly string[];
};
//#endregion
//#region src/remote-access.d.ts
/** The remote-access fields (the subset the reverse proxy reads). */
interface RemoteAccessSettings {
  /** Open the proxy listener; off by default. */
  enabled: boolean;
  /** Proxy listen port on 0.0.0.0. Must differ from the DSH web port (both cannot bind the same port). */
  port: number;
  /** Client source addresses admitted by the proxy: exact IPv4/IPv6 or CIDR (`192.168.1.0/24`). Empty = nobody. */
  allowedClientIps: string[];
}
/** One parsed allowlist entry: an exact address or a subnet. */
interface AllowlistRule {
  address: string;
  family: 'ipv4' | 'ipv6';
  prefix?: number;
}
/**
 * Parse one allowlist entry.
 * @param entry - exact IP (`192.168.1.20`, `2001:db8::1`) or CIDR (`192.168.1.0/24`).
 * @returns the parsed rule, or undefined when the entry is not a valid IP or CIDR.
 */
declare function parseAllowlistEntry(entry: string): AllowlistRule | undefined;
/**
 * Cross-field settings validation the schema cannot express; a bad entry
 * refuses the write instead of silently disabling the proxy.
 * @param value - the resolved section.
 */
declare function validateRemoteAccessSettings(value: RemoteAccessSettings): void;
/**
 * Strip the IPv4-mapped IPv6 prefix so IPv4 rules match peers reported as
 * `::ffff:a.b.c.d` (dual-stack listeners report IPv4 peers that way).
 * @param remoteAddress - the socket's reported peer address.
 * @returns the address in the family its rules are written for.
 */
declare function normalizeRemoteAddress(remoteAddress: string): string;
/**
 * Compile the allowlist into a per-connection predicate.
 * @param entries - allowlist entries (invalid ones are skipped; the settings validator refuses them before storage).
 * @returns whether a peer address is admitted.
 */
declare function buildAllowMatcher(entries: readonly string[]): (remoteAddress: string | undefined) => boolean;
/**
 * Inject the client shims as the first thing in <head> so they run before the
 * app bundle boots (the isLoopback wrap must precede the module registrations,
 * the UUID polyfill the first RPC id). Both guard themselves, so a local
 * secure-context browser is unaffected.
 * @param html - the index.html body.
 * @returns the body with the shims injected.
 */
declare function injectClientShims(html: string): string;
//#endregion
//#region src/vision-retirement.d.ts
/** Read-only legacy fields retained so upgrading can recover owned model declarations. */
interface LegacyVisionSettings {
  visionEnabled: boolean;
  visionGlobalModel: string;
  visionModels: string[];
  visionManaged: Record<string, string[] | null>;
}
//#endregion
//#region src/settings.d.ts
/** The whole toolbox settings section: remote access plus the standalone features. */
interface ToolsSettings extends RemoteAccessSettings, LegacyVisionSettings {
  /** Project the sandbox-escalation tool surface per session (fixes third-party tool-call loops under full access); on by default. */
  sandboxEscalationFix: boolean;
  /** Client-side UI tweaks (原生功能优化) master switch; off by default. Each sub-item has its own toggle. */
  uiOptimize: boolean;
  /** 原生功能优化子项:官方导航栏优化(dock 涟漪、未加载刻度观感拉平、悬停卡片补该轮日期时间——宿主从 turn/start 事件供时,未加载轮次也有);随总开关生效。0.56.0 起并入原 optRailTime;插件版对话导航栏(chat-nav)同版退役删除。 */
  optRailAnim: boolean;
  /** Legacy profile field; scrolling is owned by DSH 0.2.1. */
  optStickBottom: boolean;
  /** 原生功能优化子项:超长粘贴自动转 .txt 附件(附件只给模型一行句柄+只读路径,不挤占上下文);随总开关生效。 */
  optPasteFile: boolean;
  /** 原生功能优化子项:给 DSH 原生「已归档会话」页每行补一个「删除」(从硬盘删掉会话目录、回收磁盘;原生只有取消归档);随总开关生效。 */
  optArchiveDelete: boolean;
  /** 转附件的字数阈值(下限 500,默认 4000)。 */
  pasteFileChars: number;
  /** 「轻量模式」Agent 预设(面向第三方 / 本地模型的精简组装),写进 <DSH_HOME>/.agent-presets/yp-lite;默认开。 */
  litePresetEnabled: boolean;
  /** 原生功能优化子项:禁用启动自动打开浏览器(等效常驻 --no-open,写补丁层覆盖 web-runtime 行);随总开关生效,下次启动生效。 */
  optNoAutoOpen: boolean;
  /** 原生功能优化子项:模型与思考强度座(以 priority -100 顶替原生 conversation.input.model:触发钮"模型 · 档位",弹层滑轨调档+模型列表;会话模型 id 已不在目录且 provider 仅剩一模型时调档顺带自愈切正;关闭即注销,原生座回来);随总开关生效。 */
  optThinkEffort: boolean;
  /** Expose read-only PNG comparisons that return text instead of image attachments. */
  optRenderCompare: boolean;
  /** Standard preset workspace guidance; does not alter runtime permissions. */
  optWorkspaceGuidance: boolean;
  /** 解锁发送图片大小上限: single-image byte cap in MB (0 = keep DSH defaults: 3.5MB ≤ rc.8, 20MiB + 2048px/4MiB normalization ≥ 0.1.1). Patches attachment-local incl. normalization caps; needs a restart. */
  imageMaxMb: number;
  /** 模型流空闲超时(秒):写进 llm-deepseek 顶层与 llm-pi-ai 每个 provider 的 streamIdleTimeoutMs;0=撤销插件覆盖，恢复此前配置。随总开关生效,settings 热应用即时生效。 */
  llmIdleTimeoutSec: number;
  /** Internal recovery ledger for timeout fields written by the toolbox. */
  llmTimeoutManaged: Record<string, {
    previous: number | null;
    written: number;
  }>;
  /** 模型能力自动探测:llm-pi-ai 里没写 reasoningEfforts 的模型条目,按端点元数据(llm-deck /api/models、llama.cpp /props)自动补思考档位与房规 compat;只补空缺不覆盖、启动+配置变化时各探一次;默认开。 */
  modelProbe: boolean;
  /** 子代理模型路由 provider(与 subModel 成对;空=继承父会话)。写补丁层 tool-subagent.agentOptions,热重载,新委派生效。 */
  subProvider: string;
  /** 子代理模型路由 model id(与 subProvider 成对)。 */
  subModel: string;
  /** 子代理思考档位(off/low/medium/high/xhigh/max;空=不干预)。档位需子代理生效路由支持,否则该次委派被原生校验拒绝。 */
  subEffort: '' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** 插件管理: enable/disable profile plugins + install/remove packages via the plugins route; off by default. */
  pluginsEnabled: boolean;
  /** MCP 管理: add/remove MCP servers by editing the hot-reloaded patch layer; off by default. */
  mcpEnabled: boolean;
  /** Skills 管理: add/remove skills in the user skill root; off by default. */
  skillsEnabled: boolean;
  /** Git 工具: branch selector above the composer + commit graph, backed by the git route; off by default. */
  gitEnabled: boolean;
  /** 文件工作台: right-side workspace file panel (tree/edit/preview), session-scoped; off by default. */
  workbenchEnabled: boolean;
  /** 活动面板:工作台角钮左边的「智能体/产物/进程/来源」快报抽屉,会话有活动时自动弹出; on by default. */
  activityEnabled: boolean;
  /** 工作台浏览器新标签默认模式: proxy (host reverse-proxy) / direct (sandboxed iframe) / unlock (no sandbox). */
  workbenchWebMode: 'proxy' | 'direct' | 'unlock';
  /** 工作台终端字号 in px (9–22; xterm accepts fractional sizes). */
  workbenchTermFontSize: number;
  /** 工作台浏览器可执行文件:检测列表里用户选中的路径;空 = 自动(首个检测到的)。 */
  browserExecutable: string;
  /** 启用浏览器工具调用: register the agent-facing `browser` tool (gated under workbenchEnabled); on by default. */
  agentBrowserEnabled: boolean;
  /** 浏览器工具画中画: floating watch window that auto-pops while the agent drives the browser; on by default. */
  agentBrowserPip: boolean;
  /** 必应网页搜索: web_search 后端从无头 Chrome 开 bing.com 搜索(免费+微软账户积分); off by default. */
  bingSearchEnabled: boolean;
  /** 宠物: the desk-pet widget mirroring the current session's state; off by default. */
  petEnabled: boolean;
  /** 宠物大小: on-screen height in px. */
  petSize: number;
  /** 宠物不透明度: 20–100 (%). */
  petOpacity: number;
  /** 宠物状态徽章: show the emoji state badge near her head. */
  petShowBadge: boolean;
  /** 宠物眼神跟随鼠标. */
  petGaze: boolean;
  /** 宠物眨眼. */
  petBlink: boolean;
  /** 宠物摇尾. */
  petWag: boolean;
  /** 主题: whole-panel skin packs (登记于 client 主题注册表); off by default. */
  themeEnabled: boolean;
  /** 当前主题 id(主题设置页里选);首个主题包 'stardew'. */
  themeActive: string;
  /** 星露谷子项:像素字体(缝合像素,含中文);随主题生效. */
  themePixelFont: boolean;
  /** 星露谷子项:像素光标(游戏箭头/手型);随主题生效. */
  themeCursor: boolean;
  /** 记忆: mem0-backed long-term memory (agent tool + settings UI); off by default. */
  memoryEnabled: boolean;
  /** mem0 服务器地址 (e.g. http://192.168.1.10:8888); empty = unconfigured. */
  mem0Url: string;
  /** mem0 admin API key — used host-side only; config-route reads return a mask. */
  mem0ApiKey: string;
  /** 记忆作用域: user_id every memory is stored/queried under (shared across agents). */
  memoryUserId: string;
  /** 记忆作用域: agent_id stamped on memories this DSH instance saves. */
  memoryAgentId: string;
  /** 启用记忆工具调用: register the agent-facing `memory` tool; on by default (under memoryEnabled). */
  memoryToolEnabled: boolean;
  /** 自动召回: inject relevant memories into every turn's first model call (agent/pre-step). */
  memoryAutoRecall: boolean;
  /** 自动采集: hand each finished turn's user text to mem0 for extraction. */
  memoryAutoCapture: boolean;
  /** 自动召回条数上限 (1–20). */
  memoryRecallLimit: number;
  /** Host-side copy of the LLM api_key last written to mem0 — probe fallback (mem0 redacts reads); masked from clients. */
  memoryLlmApiKey: string;
  /** Host-side copy of the embedding api_key last written to mem0 — probe fallback; masked from clients. */
  memoryEmbApiKey: string;
}
/** 0.1.7's live Config shape: every toolbox field is a Volatile reference. */
type ToolsConfig = { [K in keyof ToolsSettings]: Volatile<ToolsSettings[K]>; };
/** Schema and composition-layer defaults for the toolbox settings section. */
declare const Config: z<Schemastery.ObjectS<NoInfer<{
  enabled: z<boolean, boolean, "volatile-defined">;
  port: z<number, number, "volatile-defined">;
  allowedClientIps: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  sandboxEscalationFix: z<boolean, boolean, "volatile-defined">;
  visionEnabled: z<boolean, boolean, "volatile-defined">;
  visionGlobalModel: z<string, string, "volatile-defined">;
  visionModels: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  visionManaged: z<NoInfer<Dict<string[] | null, string>>, NoInfer<Dict<string[] | null, string>>, "volatile-defined">;
  uiOptimize: z<boolean, boolean, "volatile-defined">;
  optRailAnim: z<boolean, boolean, "volatile-defined">;
  optStickBottom: z<boolean, boolean, "volatile-defined">;
  optPasteFile: z<boolean, boolean, "volatile-defined">;
  optArchiveDelete: z<boolean, boolean, "volatile-defined">;
  pasteFileChars: z<number, number, "volatile-defined">;
  litePresetEnabled: z<boolean, boolean, "volatile-defined">;
  optNoAutoOpen: z<boolean, boolean, "volatile-defined">;
  optRenderCompare: z<boolean, boolean, "volatile-defined">;
  optWorkspaceGuidance: z<boolean, boolean, "volatile-defined">;
  optThinkEffort: z<boolean, boolean, "volatile-defined">;
  imageMaxMb: z<number, number, "volatile-defined">;
  llmIdleTimeoutSec: z<number, number, "volatile-defined">;
  llmTimeoutManaged: z<NoInfer<Dict<{
    previous?: number | null | undefined;
    written?: number | null | undefined;
  } & Dict, string>>, NoInfer<Dict<Schemastery.ObjectT<NoInfer<{
    previous: z<number | null, number | null, "plain">;
    written: z<number, number, "plain">;
  }>>, string>>, "volatile-defined">;
  modelProbe: z<boolean, boolean, "volatile-defined">;
  subProvider: z<string, string, "volatile-defined">;
  subModel: z<string, string, "volatile-defined">;
  subEffort: z<"" | "high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh", "" | "high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh", "volatile-defined">;
  pluginsEnabled: z<boolean, boolean, "volatile-defined">;
  mcpEnabled: z<boolean, boolean, "volatile-defined">;
  skillsEnabled: z<boolean, boolean, "volatile-defined">;
  gitEnabled: z<boolean, boolean, "volatile-defined">;
  workbenchEnabled: z<boolean, boolean, "volatile-defined">;
  activityEnabled: z<boolean, boolean, "volatile-defined">;
  workbenchWebMode: z<"direct" | "proxy" | "unlock", "direct" | "proxy" | "unlock", "volatile-defined">;
  workbenchTermFontSize: z<number, number, "volatile-defined">;
  browserExecutable: z<string, string, "volatile-defined">;
  agentBrowserEnabled: z<boolean, boolean, "volatile-defined">;
  agentBrowserPip: z<boolean, boolean, "volatile-defined">;
  bingSearchEnabled: z<boolean, boolean, "volatile-defined">;
  petEnabled: z<boolean, boolean, "volatile-defined">;
  petSize: z<number, number, "volatile-defined">;
  petOpacity: z<number, number, "volatile-defined">;
  petShowBadge: z<boolean, boolean, "volatile-defined">;
  petGaze: z<boolean, boolean, "volatile-defined">;
  petBlink: z<boolean, boolean, "volatile-defined">;
  petWag: z<boolean, boolean, "volatile-defined">;
  themeEnabled: z<boolean, boolean, "volatile-defined">;
  themeActive: z<string, string, "volatile-defined">;
  themePixelFont: z<boolean, boolean, "volatile-defined">;
  themeCursor: z<boolean, boolean, "volatile-defined">;
  memoryEnabled: z<boolean, boolean, "volatile-defined">;
  mem0Url: z<string, string, "volatile-defined">;
  mem0ApiKey: z<string, string, "volatile-defined">;
  memoryUserId: z<string, string, "volatile-defined">;
  memoryAgentId: z<string, string, "volatile-defined">;
  memoryToolEnabled: z<boolean, boolean, "volatile-defined">;
  memoryAutoRecall: z<boolean, boolean, "volatile-defined">;
  memoryAutoCapture: z<boolean, boolean, "volatile-defined">;
  memoryRecallLimit: z<number, number, "volatile-defined">;
  memoryLlmApiKey: z<string, string, "volatile-defined">;
  memoryEmbApiKey: z<string, string, "volatile-defined">;
}>>, Schemastery.ObjectT<NoInfer<{
  enabled: z<boolean, boolean, "volatile-defined">;
  port: z<number, number, "volatile-defined">;
  allowedClientIps: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  sandboxEscalationFix: z<boolean, boolean, "volatile-defined">;
  visionEnabled: z<boolean, boolean, "volatile-defined">;
  visionGlobalModel: z<string, string, "volatile-defined">;
  visionModels: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  visionManaged: z<NoInfer<Dict<string[] | null, string>>, NoInfer<Dict<string[] | null, string>>, "volatile-defined">;
  uiOptimize: z<boolean, boolean, "volatile-defined">;
  optRailAnim: z<boolean, boolean, "volatile-defined">;
  optStickBottom: z<boolean, boolean, "volatile-defined">;
  optPasteFile: z<boolean, boolean, "volatile-defined">;
  optArchiveDelete: z<boolean, boolean, "volatile-defined">;
  pasteFileChars: z<number, number, "volatile-defined">;
  litePresetEnabled: z<boolean, boolean, "volatile-defined">;
  optNoAutoOpen: z<boolean, boolean, "volatile-defined">;
  optRenderCompare: z<boolean, boolean, "volatile-defined">;
  optWorkspaceGuidance: z<boolean, boolean, "volatile-defined">;
  optThinkEffort: z<boolean, boolean, "volatile-defined">;
  imageMaxMb: z<number, number, "volatile-defined">;
  llmIdleTimeoutSec: z<number, number, "volatile-defined">;
  llmTimeoutManaged: z<NoInfer<Dict<{
    previous?: number | null | undefined;
    written?: number | null | undefined;
  } & Dict, string>>, NoInfer<Dict<Schemastery.ObjectT<NoInfer<{
    previous: z<number | null, number | null, "plain">;
    written: z<number, number, "plain">;
  }>>, string>>, "volatile-defined">;
  modelProbe: z<boolean, boolean, "volatile-defined">;
  subProvider: z<string, string, "volatile-defined">;
  subModel: z<string, string, "volatile-defined">;
  subEffort: z<"" | "high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh", "" | "high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh", "volatile-defined">;
  pluginsEnabled: z<boolean, boolean, "volatile-defined">;
  mcpEnabled: z<boolean, boolean, "volatile-defined">;
  skillsEnabled: z<boolean, boolean, "volatile-defined">;
  gitEnabled: z<boolean, boolean, "volatile-defined">;
  workbenchEnabled: z<boolean, boolean, "volatile-defined">;
  activityEnabled: z<boolean, boolean, "volatile-defined">;
  workbenchWebMode: z<"direct" | "proxy" | "unlock", "direct" | "proxy" | "unlock", "volatile-defined">;
  workbenchTermFontSize: z<number, number, "volatile-defined">;
  browserExecutable: z<string, string, "volatile-defined">;
  agentBrowserEnabled: z<boolean, boolean, "volatile-defined">;
  agentBrowserPip: z<boolean, boolean, "volatile-defined">;
  bingSearchEnabled: z<boolean, boolean, "volatile-defined">;
  petEnabled: z<boolean, boolean, "volatile-defined">;
  petSize: z<number, number, "volatile-defined">;
  petOpacity: z<number, number, "volatile-defined">;
  petShowBadge: z<boolean, boolean, "volatile-defined">;
  petGaze: z<boolean, boolean, "volatile-defined">;
  petBlink: z<boolean, boolean, "volatile-defined">;
  petWag: z<boolean, boolean, "volatile-defined">;
  themeEnabled: z<boolean, boolean, "volatile-defined">;
  themeActive: z<string, string, "volatile-defined">;
  themePixelFont: z<boolean, boolean, "volatile-defined">;
  themeCursor: z<boolean, boolean, "volatile-defined">;
  memoryEnabled: z<boolean, boolean, "volatile-defined">;
  mem0Url: z<string, string, "volatile-defined">;
  mem0ApiKey: z<string, string, "volatile-defined">;
  memoryUserId: z<string, string, "volatile-defined">;
  memoryAgentId: z<string, string, "volatile-defined">;
  memoryToolEnabled: z<boolean, boolean, "volatile-defined">;
  memoryAutoRecall: z<boolean, boolean, "volatile-defined">;
  memoryAutoCapture: z<boolean, boolean, "volatile-defined">;
  memoryRecallLimit: z<number, number, "volatile-defined">;
  memoryLlmApiKey: z<string, string, "volatile-defined">;
  memoryEmbApiKey: z<string, string, "volatile-defined">;
}>>, "plain">;
/** Whole-section validation: the remote-access and memory fields. */
declare function validateToolsSettings(value: ToolsSettings): void;
//#endregion
//#region src/hostnames.d.ts
/**
 * This-machine identity: the hostnames a browser legitimately uses to reach
 * this host, and the loopback authority a matching request is rewritten to.
 *
 * Shared by two callers that must agree on "is this one of our own names":
 * the reverse proxy (which rewrites a matching `Host`/`Origin` to loopback) and
 * the config-route tier classifier (loopback vs own-name vs foreign). A `Host`
 * outside this set is someone else's name (a DNS-rebinding attacker's domain),
 * so it is never rewritten and DSH's `/api` fence refuses it.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/hostnames
 */
/** Whether a URL hostname (brackets stripped) names the loopback authority. */
declare function isLoopbackHostname(hostname: string): boolean;
/**
 * The names by which a browser legitimately reaches THIS machine: loopback,
 * every non-internal interface literal, and the host's own name. A `Host`
 * outside this set is someone else's name (a DNS-rebinding attacker's domain),
 * so it is never rewritten and the /api fence refuses it.
 * @returns lowercased own-authority hostnames.
 */
declare function sampleOwnHostnames(): Set<string>;
/**
 * The loopback authority to rewrite a request's `Host` to, or undefined when
 * the Host is not one of this machine's names (left unchanged for the fence).
 * @param host - the request `Host` header.
 * @param ownHostnames - this machine's own authority names.
 * @returns `127.0.0.1[:port]` (port preserved from the original Host) or undefined.
 */
declare function loopbackTargetFor(host: string | undefined, ownHostnames: ReadonlySet<string>): string | undefined;
//#endregion
//#region src/config-route.d.ts
/** The trust tier of one config-route request: physical machine, allowlisted remote, or refused. */
type ConfigTier = 'local' | 'remote' | 'deny';
/**
 * Classify a config-route request. The proxy does NOT rewrite `Host` for this
 * path, so the handler sees the real authority: a loopback `Host` is the
 * physical machine (`local`); one of this machine's own LAN names is an
 * allowlisted remote client that reached the route through the proxy
 * (`remote`); anything else (a DNS-rebinding attacker's domain) is `deny`. The
 * cross-site/Origin fence applies to every tier. `local` may write any field;
 * `remote` may write everything except the remote-access controls.
 * @param req - the incoming request.
 * @param ownHostnames - this machine's own authority names (loopback aside).
 * @returns the request's trust tier.
 */
declare function classifyConfigRequest(req: Pick<IncomingMessage, 'headers'>, ownHostnames: ReadonlySet<string>): ConfigTier;
//#endregion
//#region src/windows-sandbox-acl.d.ts
interface AclDiagnosisSummary {
  exitCode: number;
  granted: number;
  fixed: number;
  refused: number;
  restored: number;
  nextAction: string;
  rollback?: string;
  report?: string;
}
interface AclRepairRequest {
  workspaceRoot: string;
  targetPath?: string;
  signal?: AbortSignal;
}
interface AclRepairOutcome {
  repaired: boolean;
  reason: 'repaired' | 'non-windows' | 'outside-workspace' | 'cooldown' | 'script-unavailable' | 'not-needed' | 'refused' | 'failed';
  granted: number;
  fixed: number;
  backupDir?: string;
  reportPath?: string;
}
interface PowerShellExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}
interface WindowsAclRepairDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  dshHome?: string;
  now?: () => number;
  cooldownMs?: number;
  timeoutMs?: number;
  pathExists?: (path: string) => boolean;
  resolveScript?: (signal?: AbortSignal) => Promise<string | undefined>;
  resolvePwsh?: () => string;
  execScript?: (exe: string, args: readonly string[], options: {
    timeoutMs: number;
    signal?: AbortSignal;
  }) => Promise<PowerShellExecResult>;
}
/** True when `target` is equal to or strictly inside `root` under Windows path rules. */
declare function isWithinWindowsRoot(target: string, root: string): boolean;
/**
 * Identify a Windows ACL workspace-grant preparation failure (`SANDBOX_PREPARATION_FAILED`
 * from `dsh-sandbox-local` when `grantWrite(workspaceRoot)` fails). Explicitly excludes
 * temp-directory grant failures and `SANDBOX_INVALID_TEMP_ROOT` so we never touch `%TEMP%`.
 */
declare function isWindowsAclWorkspaceGrantFailure(error: unknown): boolean;
/** Extract the failing directory from `grantWrite(<path>)` inside a Win32 preparation error. */
declare function extractGrantWritePath(error: unknown): string | undefined;
/** Parse the final `summary` record from `acl-report-*.jsonl` or stdout `REPORT ` lines. */
declare function parseAclDiagnosisSummary(text: string): AclDiagnosisSummary | undefined;
/** Mirror DSH's `dsh-pwsh-local` executable probe order so we pick PS 7 first, then PS 5.1. */
declare function resolveWindowsPowerShell(configured?: string, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, exists?: (candidate: string) => boolean): string;
/** Persistent user-owned recovery directory outside the workspace (never pollutes git repos). */
declare function backupDirectoryFor(workspaceRoot: string, dshHome?: string): string;
/**
 * Deduplicated, bounded runner around DSH's `diagnose-windows-sandbox-acl.ps1`.
 * Serializes concurrent failures for the same path and enforces cooldowns so
 * unfixable workspaces or legitimate sandbox denials never loop.
 */
declare class WindowsSandboxAclRepairer {
  private readonly ctx;
  private readonly platform;
  private readonly env;
  private readonly dshHome;
  private readonly now;
  private readonly cooldownMs;
  private readonly timeoutMs;
  private readonly pathExists;
  private readonly resolveScript;
  private readonly resolvePwsh;
  private readonly execScript;
  private readonly inFlight;
  private readonly workspaceTail;
  private readonly cooldownUntil;
  constructor(ctx: Context, deps?: WindowsAclRepairDeps);
  get active(): boolean;
  private keyOf;
  /** Block immediate re-attempts after a post-repair retry still failed. */
  markRetryFailed(workspaceRoot: string, targetPath?: string): void;
  clear(): void;
  repair(request: AclRepairRequest): Promise<AclRepairOutcome>;
  private runRepair;
}
/**
 * Intercept `ctx.sandbox.confine` on Windows so any confined consumer (`pwsh`
 * foreground/background, `bash`, sidebar terminal, PTC, forge) automatically
 * recovers once from a workspace-grant `SANDBOX_PREPARATION_FAILED` error.
 * Restores the exact previous descriptor on teardown or feature toggle-off.
 */
declare function attachWindowsSandboxConfineRepair(ctx: Context, repairer: WindowsSandboxAclRepairer): () => void;
//#endregion
//#region src/sandbox-escalation.d.ts
declare module '@deepseek-ai/cordis' {
  interface Events {
    'agent-preset/selected'(sessionId: SessionId, agentPreset: string): void;
  }
}
/**
 * The escalation targets this session can actually reach: none when approval is
 * `never` (every request is rejected) or when the effective mode has no wider
 * mode (`danger-full-access`), else DSH's own `WIDER_MODES` ladder for the mode.
 * @param ctx - plugin context (reads the live sandbox and approval services).
 * @param agent - the calling agent whose session state decides the targets.
 * @returns the reachable escalation modes, possibly empty.
 */
declare function viableTargets(ctx: Context, agent: Agent): readonly SandboxMode[];
/**
 * Project a tool's JSON-schema `parameters` for the model: drop the escalation
 * fields (and their `required` entries) when no target is reachable, else
 * narrow `sandbox_permissions.enum` to the reachable targets. A schema without
 * the escalation fields is returned unchanged.
 * @param parameters - the delegate tool's model-facing parameters schema.
 * @param targets - the session's reachable escalation targets.
 * @returns the projected parameters (a fresh object; the input is not mutated).
 */
declare function projectEscalationParameters(parameters: Record<string, unknown>, targets: readonly SandboxMode[]): Record<string, unknown>;
/**
 * Strip the escalation arguments from a call unless the requested mode is a
 * reachable target: a same-mode, narrower, or approval-blocked request runs
 * under the standing policy instead of throwing; a reachable request passes
 * through to DSH's real approval flow.
 * @param args - the raw model arguments.
 * @param targets - the session's reachable escalation targets.
 * @returns the arguments, with the escalation pair removed when it cannot succeed.
 */
declare function normalizeEscalationArguments(args: unknown, targets: readonly SandboxMode[]): unknown;
//#endregion
//#region src/workbench.d.ts
/** Web route the file panel talks to. */
declare const WORKBENCH_ROUTE_PATH = "/ypuddin/workbench";
/**
 * Whether `target` lies under `base` (or equals it), tolerant of separator
 * style (better-sidebar's `isWithin`, case-folded on Windows).
 */
declare function isWithinRoot(base: string, target: string): boolean;
/**
 * Resolve one browser-supplied workspace-relative path to an absolute path
 * under `root`, or throw. `''` and `'.'` name the root itself.
 * @param root - the session workspace directory (absolute).
 * @param rel - the relative path from the request body.
 * @returns the validated absolute path.
 */
declare function resolveRelPath(root: string, rel: unknown): string;
//#endregion
//#region src/archive-delete.d.ts
/** Web route the client graft talks to. */
declare const ARCHIVE_DELETE_ROUTE_PATH = "/ypuddin/archived";
/**
 * Copy of the jsonl backend's `encodeSegment` — the on-disk spelling of one
 * path segment. Deletion compares the located directory's basename against
 * `encodeSessionSegment(sessionId)`, so only the session's own directory matches.
 * @param raw - the raw segment (the session id).
 * @returns the encoded on-disk segment.
 */
declare function encodeSessionSegment(raw: string): string;
//#endregion
//#region src/memory.d.ts
/** Web route the settings page manages the memory feature through. */
declare const MEMORY_ROUTE_PATH = "/ypuddin/memory";
/** The memory slice of the toolbox settings this module reads. */
interface MemorySettingsSlice {
  memoryEnabled: boolean;
  mem0Url: string;
  mem0ApiKey: string;
  memoryUserId: string;
  memoryAgentId: string;
  memoryToolEnabled: boolean;
  /** Host-side copies of the model keys last written to mem0 (mem0 redacts
   *  reads, so probes could not otherwise run once the form field is blank). */
  memoryLlmApiKey: string;
  memoryEmbApiKey: string;
}
/**
 * Validate the memory fields of a settings write; a malformed server URL or a
 * scope id that would trip mem0's key escaping is refused at the write.
 */
declare function validateMemorySettings(value: MemorySettingsSlice): void;
/** One remembered fact as mem0 returns it (shape kept loose across versions). */
interface MemoryItem {
  id: string;
  memory: string;
  score?: number;
  createdAt?: string;
  agentId?: string;
}
//#endregion
//#region src/theme-assets.d.ts
/** Web route prefix the theme stylesheet loads assets through. */
declare const THEME_ASSET_ROUTE_PATH = "/ypuddin/theme-asset";
/** Whether a relative asset path is safe: 1–4 whitelisted segments, no `..`. */
declare function validThemeRel(rel: string): boolean;
//#endregion
//#region src/turn-times.d.ts
/** Web route the rail-time client half reads (`GET ?session=<id>`). */
declare const TURN_TIMES_ROUTE_PATH = "/ypuddin/turn-times";
//#endregion
//#region src/lite-preset.d.ts
/** 预设目录名 = 预设 id(下拉里的内部标识;显示名在 preset.yml)。 */
declare const LITE_PRESET_ID = "yp-lite";
interface PresetSettingsServiceLike {
  describe?: () => readonly {
    ns: string;
    value: unknown;
    revision?: number;
  }[];
  mutate?: (namespace: string, ops: readonly SettingsPathOp[], expectedRevision?: number) => Promise<void>;
  update?: (namespace: string, patch: object, expectedRevision?: number) => Promise<void>;
}
/**
 * Check whether this plugin is disabled or removed in the profile manifest / user patch,
 * distinguishing an intentional plugin disable/uninstall from a normal DSH process shutdown.
 */
declare function isPluginDisabledInProfile(dir?: string, userPatchPath?: string): Promise<boolean>;
/**
 * If DSH's saved default preset (`agent-preset-registry.selectedDefault`) currently points
 * to `yp-lite`, unset it so subsequent new sessions fall back to DSH's built-in default
 * instead of failing with an unknown preset error after this plugin or preset is disabled.
 */
declare function resetDefaultPresetIfLite(service: PresetSettingsServiceLike | undefined, log?: (line: string) => void, hmrCtx?: Context, initialDelayMs?: number): Promise<boolean>;
//#endregion
//#region src/fetch-timeout.d.ts
/**
 * Node 自带 fetch(undici)的响应头 / 正文超时覆盖——「模型超时」设置的第三层。
 *
 * 为什么需要它:模型请求从上到下有三道超时,任何一道先到都会以 TIMEOUT 结束请求并触发
 * DSH 重试:
 *   1. DSH 适配器的流空闲看门狗 `streamIdleTimeoutMs`(默认 300s,报错 "pi-ai stream idle
 *      timeout after Nms");
 *   2. OpenAI SDK 的请求超时(pi-ai `timeoutMs` → openai-node `timeout`,默认 600s,只盖
 *      "发出请求到收到响应头"这一段);
 *   3. undici 的 `headersTimeout` / `bodyTimeout`(默认各 300s):服务端 300s 不回响应头就
 *      抛 HeadersTimeoutError,openai-node 按文案正则 /timed? ?out/ 把它归成
 *      APIConnectionTimeoutError —— 会话日志里那句 "Request timed out." 就是它。
 * 本地大模型服务(llm-deck 这类 MLX / llama 后端)通常把整段 prompt 预填完才 flush 响应头,
 * 32k 上下文的 27B 预填轻松超过 300s;于是不管前两层放多宽,第三层都在 300s 掐断,重试
 * 再预填再被掐,五次下来 GPU 白烧 25 分钟。0.52.0 的覆盖只调了第一层,这里补齐第三层
 * (第二层走 settings,见 native-optimize.ts)。
 *
 * 怎么做:Node 22/24/26 内置 fetch 及第三方 undici 分别使用
 * `Symbol.for('undici.globalDispatcher.2')` 与 `Symbol.for('undici.globalDispatcher.1')`
 * 两个全局槽位(都是 writable):
 *   - undici v8(Node 26 / dsh-http-proxy)把 v2 Agent 放 `.2`,把 `Dispatcher1Wrapper` 放 `.1`;
 *   - undici v7.29.1(Electron 44 / Node 24.21)把同一个 v1 Agent 同时放到 `.2` 和 `.1`;
 *   - 更老的 undici v6/v7 只写 `.1`。
 * **绝不整个替换或猜测 `.1` 的构造函数**(对 v7 的 Agent 执行 `new legacy.constructor(wrapped)`
 * 会把 `wrapped.connect` 误当成自定义 socket connector,导致后续所有 `fetch` 立刻抛
 * `UND_ERR_INVALID_ARG`),也**不覆盖 DSH 自带 http-proxy 的路由 Agent**——而是直接对每个
 * 已存在的槽位用 Proxy 包一层 `dispatch`,往请求参数补上 `headersTimeout` / `bodyTimeout`
 * (若 `.2` 和 `.1` 指向同一个底层对象则复用同一个 Proxy;调用方已显式传入的超时原样尊重)。
 * 撤销时按槽位直接还原原始对象,零新对象创建。
 *
 * 全局 dispatcher 是 fetch 第一次被**调用**时才建的(仅引用 `globalThis.fetch` 不会),
 * 插件启动时可能还没有;仅在需要启用超时覆盖且两个槽位都为空时用 `fetch('data:,')` 触发初始化,不碰网络。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/fetch-timeout
 */
/** setTimeout 的上限;超过会被 Node 当 1ms 处理,超时反而立刻触发。 */
declare const MAX_TIMER_DELAY_MS = 2147483647;
/**
 * 让 Node fetch 的响应头 / 正文超时跟「模型超时」走。
 * @param timeoutMs - 毫秒;`undefined` 表示撤销覆盖、恢复被包住的原 dispatcher。
 * @returns 本次实际做了什么,给日志用。
 */
declare function applyFetchTimeout(timeoutMs: number | undefined): Promise<'installed' | 'updated' | 'restored' | 'unchanged' | 'unavailable'>;
//#endregion
//#region src/self-update.d.ts
/** HTTP route for checking and triggering plugin self-updates. */
declare const SELF_UPDATE_ROUTE_PATH = "/ypuddin/self-update";
type InstallKind = 'managed' | 'local-link' | 'unmanaged';
type UpdatePhase = 'idle' | 'checking' | 'downloading' | 'removing' | 'installing' | 'restoring' | 'done' | 'error';
interface InstallSourceInfo {
  kind: InstallKind;
  spec?: string;
  canAutoUpdate: boolean;
  reason?: string;
}
interface ReleaseInfo {
  version: string;
  tagName: string;
  releaseUrl: string;
  assetName: string;
  assetUrl: string;
  assetSize?: number;
  assetDigest?: string;
  publishedAt?: string;
  releaseNotes?: string;
}
interface SelfUpdateStatus {
  currentVersion: string;
  installKind: InstallKind;
  canAutoUpdate: boolean;
  desktop?: boolean;
  active?: boolean;
  reason?: string;
  phase: UpdatePhase;
  latestVersion?: string;
  hasUpdate?: boolean;
  releaseUrl?: string;
  publishedAt?: string;
  downloadedBytes?: number;
  totalBytes?: number;
  message?: string;
  needsRestart?: boolean;
  needsRefresh?: boolean;
  error?: string;
  updatedAt: number;
}
interface PluginManagerChangeResult {
  changed?: boolean;
  application?: string;
  stage?: string;
  version?: string;
  error?: {
    code?: string;
    diagnostic?: string;
    message?: string;
  };
  packageResult?: {
    output?: string;
    exitCode?: number | null;
  };
}
interface PluginManagerLike {
  installBundle(spec: string, options?: {
    enabled?: boolean;
    saveExact?: boolean;
    expected?: {
      name: string;
      version?: string;
    };
  }): Promise<PluginManagerChangeResult>;
  removeBundle(name: string): Promise<PluginManagerChangeResult>;
}
interface SelfUpdateDeps {
  currentVersion?: string;
  profileDir?: () => string;
  updatesDir?: () => string;
  isDesktop?: boolean;
  releaseApiUrl?: string;
  allowLoopbackDownloads?: boolean;
  fetch?: typeof fetch;
  getPluginManager?: () => PluginManagerLike | undefined;
  hasHmr?: () => boolean;
  logger?: {
    info(msg: string): void;
    warn(msg: string): void;
  };
}
interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}
/** Parse a strict semver string (optional leading `v`). */
declare function parseSemver(raw: string): ParsedSemver | null;
/** Compare two semver strings: >0 if `a > b`, <0 if `a < b`, 0 if equal (or invalid). */
declare function compareSemver(a: string, b: string): number;
/** Validate that a release download URL stays on official GitHub release hosts (or loopback in tests). */
declare function isAllowedReleaseAssetUrl(rawUrl: string, allowLoopback?: boolean): boolean;
/** Extract the expected release tarball asset from a GitHub Releases API payload. */
declare function parseLatestRelease(payload: unknown, allowLoopback?: boolean): ReleaseInfo | null;
/** Determine whether the current profile's installation of this plugin can be auto-updated safely. */
declare function inspectInstallSource(dir: string): Promise<InstallSourceInfo>;
/** Stateful coordinator for checking releases and executing safe self-updates for one profile. */
declare class SelfUpdater {
  private readonly currentVersion;
  private readonly getProfileDir;
  private readonly getUpdatesDir;
  private readonly isDesktop;
  private readonly releaseApiUrl;
  private readonly allowLoopback;
  private readonly fetchImpl;
  private readonly getPluginManager;
  private readonly hasHmr;
  private readonly logger;
  constructor(deps?: SelfUpdateDeps);
  private doneMessage;
  private syncMountedVersion;
  private snapshotStatus;
  private reconcileStaleEntry;
  private slot;
  private patchEntry;
  private updateStatus;
  getStatus(): Promise<SelfUpdateStatus>;
  checkForUpdates(): Promise<SelfUpdateStatus>;
  cancel(): SelfUpdateStatus;
  startUpdate(): Promise<SelfUpdateStatus>;
  private executeUpdate;
}
/** Register `/ypuddin/self-update` on DSH's webServer. */
declare function installSelfUpdate(ctx: Context, deps?: Partial<SelfUpdateDeps>): () => void;
//#endregion
//#region src/index.d.ts
declare const name = "ypuddin-dsh-tools";
declare const inject: string[];
/**
 * Read volatile configuration and mount every feature: the config route, the
 * remote-access proxy + shims, the sandbox-escalation fix, legacy vision migration,
 * and the three management routes (插件 / MCP / Skills). Each `install*` is
 * reconciled live against the settings value.
 * @param ctx - plugin context carrying settings and webServer.
 * @param config - composition-layer defaults from cordis.yml (schema-resolved).
 */
declare function apply(ctx: Context, config: ToolsConfig): void;
//#endregion
export { ARCHIVE_DELETE_ROUTE_PATH, type AclDiagnosisSummary, type AclRepairOutcome, type AclRepairRequest, type AllowlistRule, CONFIG_ROUTE_PATH, Config, type ConfigTier, type InstallKind, type InstallSourceInfo, LITE_PRESET_ID, MAX_TIMER_DELAY_MS, MEMORY_ROUTE_PATH, type MemoryItem, type MemorySettingsSlice, PLUGIN_VERSION, type PluginManagerLike, type ReleaseInfo, type RemoteAccessSettings, SELF_UPDATE_ROUTE_PATH, SETTINGS_NAMESPACE, type SelfUpdateDeps, type SelfUpdateStatus, SelfUpdater, THEME_ASSET_ROUTE_PATH, TURN_TIMES_ROUTE_PATH, type ToolsConfig, type ToolsSettings, WORKBENCH_ROUTE_PATH, type WindowsAclRepairDeps, WindowsSandboxAclRepairer, apply, applyFetchTimeout, attachWindowsSandboxConfineRepair, backupDirectoryFor, buildAllowMatcher, classifyConfigRequest, compareSemver, encodeSessionSegment, extractGrantWritePath, inject, injectClientShims, inspectInstallSource, installSelfUpdate, isAllowedReleaseAssetUrl, isLoopbackHostname, isPluginDisabledInProfile, isWindowsAclWorkspaceGrantFailure, isWithinRoot, isWithinWindowsRoot, loopbackTargetFor, name, normalizeEscalationArguments, normalizeRemoteAddress, parseAclDiagnosisSummary, parseAllowlistEntry, parseLatestRelease, parseSemver, projectEscalationParameters, resetDefaultPresetIfLite, resolveRelPath, resolveWindowsPowerShell, sampleOwnHostnames, validThemeRel, validateMemorySettings, validateRemoteAccessSettings, validateToolsSettings, viableTargets };