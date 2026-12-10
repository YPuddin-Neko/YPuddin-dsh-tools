/**
 * @ypuddin-neko/ypuddin-dsh-tools — a small toolbox for the DSH Web panel.
 *
 * This entry is the host-side assembly only. It registers one settings section
 * (schema in `./settings.ts`) and wires each feature through its own
 * `install*` function, so a feature can be updated or removed by touching its
 * module and one line here:
 *
 *  - `./config-route.ts` — the loopback config route the browser half reads and
 *    writes settings through (shared plumbing for every feature);
 *  - `./remote-access.ts` — 远程访问, the allowlisted reverse proxy + client shims;
 *  - `./sandbox-escalation.ts` — 沙盒升级修复, the per-session tool-schema projection;
 *  - `./vision-retirement.ts` — transfer legacy vision settings to the native model catalog;
 *  - `./plugins.ts` / `./mcp.ts` / `./skills.ts` — 插件管理 / MCP 管理 / Skills 管理,
 *    three independent routes that edit the hot-reloaded patch layer and the
 *    skill root (`./manage-shared.ts` is their common plumbing);
 *  - `./workbench.ts` — 文件工作台, the session-scoped workspace file API.
 *
 * The public exports below re-export each feature's testable surface so
 * `@ypuddin-neko/ypuddin-dsh-tools` keeps a single import point.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools
 */

import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Context } from '@deepseek-ai/cordis'
import { SETTINGS_NAMESPACE } from './constants.ts'
import type { ToolsSettings, ToolsConfig } from './settings.ts'
import { Config, validateToolsSettings } from './settings.ts'
import { plainConfig, createSettingsScope } from './settings-compat.ts'
import { setActiveProfile } from './manage-shared.ts'
import { installConfigRoute } from './config-route.ts'
import { installRemoteAccess } from './remote-access.ts'
import { installSandboxEscalationFix } from './sandbox-escalation.ts'
import { installVisionRetirement } from './vision-retirement.ts'
import { installPlugins } from './plugins.ts'
import { installMcp } from './mcp.ts'
import { installSkills } from './skills.ts'
import { installGit } from './git.ts'
import { installWorkbench } from './workbench.ts'
import { installWebSearchBing } from './web-search-bing.ts'
import { HeadlessBrowser } from './browser-host.ts'
import { installArchiveDelete } from './archive-delete.ts'
import { installTerminal } from './terminal.ts'
import { installPetAssets } from './pet-assets.ts'
import { installThemeAssets } from './theme-assets.ts'
import { installNativeOptimize } from './native-optimize.ts'
import { installRenderCompareTool } from './render-compare-tool.ts'
import { installWorkspaceGuidance } from './workspace-guidance.ts'
import { installEffortLadderRoute, installModelProbe } from './model-probe.ts'
import { installActivityFeed } from './activity-feed.ts'
import { installSubTune } from './sub-tune.ts'
import { installLitePreset } from './lite-preset.ts'
import { installTurnTimes } from './turn-times.ts'
import { installMemory } from './memory.ts'
import { installMemoryTool } from './memory-tool.ts'
import { installMemoryAuto } from './memory-auto.ts'
import { installSelfUpdate } from './self-update.ts'

// Public surface: identity + settings.
export { SETTINGS_NAMESPACE }
export { Config, validateToolsSettings } from './settings.ts'
export type { ToolsSettings, ToolsConfig }
export { PLUGIN_VERSION, CONFIG_ROUTE_PATH } from './constants.ts'

// Public surface: per-feature testable helpers.
export { parseAllowlistEntry, validateRemoteAccessSettings, normalizeRemoteAddress, buildAllowMatcher, injectClientShims } from './remote-access.ts'
export type { RemoteAccessSettings, AllowlistRule } from './remote-access.ts'
export { isLoopbackHostname, sampleOwnHostnames, loopbackTargetFor } from './hostnames.ts'
export { classifyConfigRequest } from './config-route.ts'
export type { ConfigTier } from './config-route.ts'
export { viableTargets, projectEscalationParameters, normalizeEscalationArguments } from './sandbox-escalation.ts'
export {
  isWindowsAclWorkspaceGrantFailure,
  extractGrantWritePath,
  isWithinWindowsRoot,
  parseAclDiagnosisSummary,
  resolveWindowsPowerShell,
  backupDirectoryFor,
  WindowsSandboxAclRepairer,
  attachWindowsSandboxConfineRepair,
} from './windows-sandbox-acl.ts'
export type { AclDiagnosisSummary, AclRepairOutcome, AclRepairRequest, WindowsAclRepairDeps } from './windows-sandbox-acl.ts'
export { resolveRelPath, isWithinRoot, WORKBENCH_ROUTE_PATH } from './workbench.ts'
export { encodeSessionSegment, ARCHIVE_DELETE_ROUTE_PATH } from './archive-delete.ts'
export { validateMemorySettings, MEMORY_ROUTE_PATH } from './memory.ts'
export { validThemeRel, THEME_ASSET_ROUTE_PATH } from './theme-assets.ts'
export { TURN_TIMES_ROUTE_PATH } from './turn-times.ts'
export { LITE_PRESET_ID, isPluginDisabledInProfile, resetDefaultPresetIfLite } from './lite-preset.ts'
export { applyFetchTimeout, MAX_TIMER_DELAY_MS } from './fetch-timeout.ts'
export type { MemorySettingsSlice, MemoryItem } from './memory.ts'
export {
  SELF_UPDATE_ROUTE_PATH,
  parseSemver,
  compareSemver,
  isAllowedReleaseAssetUrl,
  parseLatestRelease,
  inspectInstallSource,
  SelfUpdater,
  installSelfUpdate,
} from './self-update.ts'
export type { InstallKind, InstallSourceInfo, ReleaseInfo, SelfUpdateStatus, SelfUpdateDeps, PluginManagerLike } from './self-update.ts'

export const name = 'ypuddin-dsh-tools'

export const inject = ['settings', 'webServer']

/**
 * Read volatile configuration and mount every feature: the config route, the
 * remote-access proxy + shims, the sandbox-escalation fix, legacy vision migration,
 * and the three management routes (插件 / MCP / Skills). Each `install*` is
 * reconciled live against the settings value.
 * @param ctx - plugin context carrying settings and webServer.
 * @param config - composition-layer defaults from cordis.yml (schema-resolved).
 */
export function apply(ctx: Context, config: ToolsConfig): void {
  const runtimeProfile = ctx.get('profileContext') as { dir?: string; patchPath?: string } | undefined
  if (runtimeProfile !== undefined) {
    setActiveProfile(runtimeProfile)
    ctx.effect(() => () => { setActiveProfile(undefined) }, 'ypuddin-dsh-tools: profile context')
  }
  ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber))
  validateToolsSettings(plainConfig(config) as ToolsSettings)
  ctx.on('internal/config', function (this: import('@deepseek-ai/cordis').Fiber, _raw, next) {
    const raw = next()
    if (this === ctx.fiber) validateToolsSettings(plainConfig(Config(raw as Partial<ToolsSettings>)) as ToolsSettings)
    return raw
  })
  const scope = createSettingsScope(ctx, config)
  ctx.effect(() => installConfigRoute(ctx, scope), 'ypuddin-dsh-tools: config route')
  ctx.effect(() => installRemoteAccess(ctx, scope), 'ypuddin-dsh-tools: remote access')
  ctx.effect(() => installSandboxEscalationFix(
    ctx,
    () => scope.get().sandboxEscalationFix,
    callback => scope.watch(() => { callback() }),
  ), 'ypuddin-dsh-tools: sandbox-escalation-fix')
  ctx.effect(() => installVisionRetirement(ctx, scope), 'ypuddin-dsh-tools: vision retirement')
  ctx.effect(() => installNativeOptimize(ctx, scope), 'ypuddin-dsh-tools: native-optimize')
  ctx.effect(() => installRenderCompareTool(ctx, scope), 'ypuddin-dsh-tools: render comparison')
  ctx.effect(() => installWorkspaceGuidance(ctx, scope), 'ypuddin-dsh-tools: workspace guidance')
  ctx.effect(() => installModelProbe(ctx, scope), 'ypuddin-dsh-tools: model-probe')
  ctx.effect(() => installActivityFeed(ctx, scope), 'ypuddin-dsh-tools: activity-feed')
  ctx.effect(() => installEffortLadderRoute(ctx, scope), 'ypuddin-dsh-tools: effort-ladder')
  ctx.effect(() => installSubTune(ctx, scope), 'ypuddin-dsh-tools: sub-tune')
  ctx.effect(() => installLitePreset(ctx, scope, line => { ctx.logger.info(line) }), 'ypuddin-dsh-tools: lite-preset')
  ctx.effect(() => installTurnTimes(ctx, scope), 'ypuddin-dsh-tools: turn-times')
  ctx.effect(() => installPlugins(ctx, scope), 'ypuddin-dsh-tools: plugins')
  ctx.effect(() => installMcp(ctx, scope), 'ypuddin-dsh-tools: mcp')
  ctx.effect(() => installSkills(ctx, scope), 'ypuddin-dsh-tools: skills')
  ctx.effect(() => installGit(ctx, scope), 'ypuddin-dsh-tools: git')
  // 一台无头浏览器全插件共享:工作台面板、agent 的 browser 工具、必应搜索后端
  // 都吃同一 profile(登录态只有一份,微软账户登一次处处生效)。
  const sharedBrowser = new HeadlessBrowser(() => scope.get().browserExecutable)
  ctx.effect(() => () => { sharedBrowser.dispose() }, 'ypuddin-dsh-tools: shared-browser')
  ctx.effect(() => installWorkbench(ctx, scope, sharedBrowser), 'ypuddin-dsh-tools: workbench')
  ctx.effect(() => installWebSearchBing(ctx, scope, sharedBrowser), 'ypuddin-dsh-tools: web-search-bing')
  ctx.effect(() => installArchiveDelete(ctx, scope), 'ypuddin-dsh-tools: archive-delete')
  ctx.effect(() => installTerminal(ctx, scope), 'ypuddin-dsh-tools: terminal')
  ctx.effect(() => installPetAssets(ctx, scope), 'ypuddin-dsh-tools: pet-assets')
  ctx.effect(() => installThemeAssets(ctx, scope), 'ypuddin-dsh-tools: theme-assets')
  ctx.effect(() => installMemory(ctx, scope), 'ypuddin-dsh-tools: memory')
  ctx.effect(() => installMemoryTool(ctx, scope), 'ypuddin-dsh-tools: memory-tool')
  ctx.effect(() => installMemoryAuto(ctx, scope), 'ypuddin-dsh-tools: memory-auto')
  ctx.effect(() => installSelfUpdate(ctx), 'ypuddin-dsh-tools: self-update')
}
