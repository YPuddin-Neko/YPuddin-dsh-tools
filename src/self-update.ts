/**
 * 插件自更新 — check GitHub Releases for newer `@ypuddin-neko/ypuddin-dsh-tools`
 * versions, stream the release `.tgz` to local disk with byte progress and
 * digest verification, then hand off the local tarball to DSH's own
 * `pluginManager` (remove old + install local tarball with `expected` guard
 * and automatic rollback on failure).
 *
 * Why download locally first instead of passing the remote `.tgz` URL straight
 * to `pnpm add`:
 *  1. `pnpm` does not emit byte-level progress while downloading a 30+ MiB
 *     remote tarball, so slow connections look frozen at `downloaded 0`.
 *  2. Streaming via Node `fetch` inherits DSH's configured proxy dispatcher,
 *     supports cancellation, and verifies the GitHub SHA-256 asset digest and
 *     gzip header before touching the installed profile.
 *  3. Under HMR, `removeBundle` disposes this plugin's own Cordis fiber before
 *     `installBundle` mounts the replacement. Grabbing the unwrapped
 *     `PluginManager` service (owned by DSH's root plugin-manager fiber) and
 *     storing live state on `globalThis[STATE_SYMBOL]` lets the update finish
 *     cleanly and lets the newly mounted version report the final status.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/self-update
 */

import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { PLUGIN_VERSION } from './constants.ts'
import { denied, MAX_MANAGE_BODY_BYTES, profileDir, readBody, respondJson } from './manage-shared.ts'

/** HTTP route for checking and triggering plugin self-updates. */
export const SELF_UPDATE_ROUTE_PATH = '/ypuddin/self-update'

export const PACKAGE_NAME = '@ypuddin-neko/ypuddin-dsh-tools'
export const GITHUB_REPO = 'YPuddin-Neko/YPuddin-dsh-tools'
export const GITHUB_LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`
export const GITHUB_RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases`

const ASSET_FILENAME_RE = /^ypuddin-neko-ypuddin-dsh-tools-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.tgz$/
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
])
const MAX_TARBALL_BYTES = 100 * 1024 * 1024
const CHECK_TIMEOUT_MS = 15_000
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000
const CORDIS_ORIGINAL = Symbol.for('cordis.original')
const GLOBAL_STATE_SYMBOL = Symbol.for('ypuddin.dshTools.selfUpdateState')

export type InstallKind = 'managed' | 'local-link' | 'unmanaged'

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'removing'
  | 'installing'
  | 'restoring'
  | 'done'
  | 'error'

export interface InstallSourceInfo {
  kind: InstallKind
  spec?: string
  canAutoUpdate: boolean
  reason?: string
}

export interface ReleaseInfo {
  version: string
  tagName: string
  releaseUrl: string
  assetName: string
  assetUrl: string
  assetSize?: number
  assetDigest?: string
  publishedAt?: string
  releaseNotes?: string
}

export interface SelfUpdateStatus {
  currentVersion: string
  installKind: InstallKind
  canAutoUpdate: boolean
  desktop?: boolean
  active?: boolean
  reason?: string
  phase: UpdatePhase
  latestVersion?: string
  hasUpdate?: boolean
  releaseUrl?: string
  publishedAt?: string
  downloadedBytes?: number
  totalBytes?: number
  message?: string
  needsRestart?: boolean
  needsRefresh?: boolean
  error?: string
  updatedAt: number
}

export interface PluginManagerChangeResult {
  changed?: boolean
  application?: string
  stage?: string
  version?: string
  error?: { code?: string; diagnostic?: string; message?: string }
  packageResult?: { output?: string; exitCode?: number | null }
}

export interface PluginManagerLike {
  installBundle(spec: string, options?: {
    enabled?: boolean
    saveExact?: boolean
    expected?: { name: string; version?: string }
  }): Promise<PluginManagerChangeResult>
  removeBundle(name: string): Promise<PluginManagerChangeResult>
}

export interface SelfUpdateDeps {
  currentVersion?: string
  profileDir?: () => string
  updatesDir?: () => string
  isDesktop?: boolean
  releaseApiUrl?: string
  allowLoopbackDownloads?: boolean
  fetch?: typeof fetch
  getPluginManager?: () => PluginManagerLike | undefined
  hasHmr?: () => boolean
  logger?: { info(msg: string): void; warn(msg: string): void }
}

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

/** Parse a strict semver string (optional leading `v`). */
export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(cleaned)
  if (match === null) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  }
}

/** Compare two semver strings: >0 if `a > b`, <0 if `a < b`, 0 if equal (or invalid). */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (pa === null || pb === null) return 0
  if (pa.major !== pb.major) return pa.major - pb.major
  if (pa.minor !== pb.minor) return pa.minor - pb.minor
  if (pa.patch !== pb.patch) return pa.patch - pb.patch
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0
  if (pa.prerelease.length === 0) return 1
  if (pb.prerelease.length === 0) return -1
  const max = Math.max(pa.prerelease.length, pb.prerelease.length)
  for (let i = 0; i < max; i += 1) {
    const left = pa.prerelease[i]
    const right = pb.prerelease[i]
    if (left === undefined) return -1
    if (right === undefined) return 1
    if (left === right) continue
    const leftNum = /^\d+$/.test(left) ? Number(left) : null
    const rightNum = /^\d+$/.test(right) ? Number(right) : null
    if (leftNum !== null && rightNum !== null) return leftNum - rightNum
    if (leftNum !== null) return -1
    if (rightNum !== null) return 1
    return left < right ? -1 : 1
  }
  return 0
}

/** Validate that a release download URL stays on official GitHub release hosts (or loopback in tests). */
export function isAllowedReleaseAssetUrl(rawUrl: string, allowLoopback = false): boolean {
  let url: URL
  try { url = new URL(rawUrl) } catch { return false }
  if (allowLoopback && url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) {
    return ASSET_FILENAME_RE.test(basename(url.pathname))
  }
  if (url.protocol !== 'https:') return false
  const host = url.hostname.toLowerCase()
  if (!ALLOWED_DOWNLOAD_HOSTS.has(host)) return false
  if (host === 'github.com') {
    const expectedPrefix = `/${GITHUB_REPO.toLowerCase()}/releases/download/`
    if (!url.pathname.toLowerCase().startsWith(expectedPrefix)) return false
  }
  return ASSET_FILENAME_RE.test(basename(url.pathname))
}

/** Extract the expected release tarball asset from a GitHub Releases API payload. */
export function parseLatestRelease(payload: unknown, allowLoopback = false): ReleaseInfo | null {
  if (typeof payload !== 'object' || payload === null) return null
  const record = payload as Record<string, unknown>
  if (record.draft === true) return null
  const tagName = typeof record.tag_name === 'string' ? record.tag_name.trim() : ''
  const parsedTag = parseSemver(tagName)
  if (parsedTag === null) return null
  const version = tagName.replace(/^v/i, '')
  const assets = Array.isArray(record.assets) ? record.assets : []
  let chosen: Record<string, unknown> | undefined
  for (const item of assets) {
    if (typeof item !== 'object' || item === null) continue
    const asset = item as Record<string, unknown>
    const assetName = typeof asset.name === 'string' ? asset.name : ''
    const url = typeof asset.browser_download_url === 'string' ? asset.browser_download_url : ''
    const match = ASSET_FILENAME_RE.exec(assetName)
    if (match === null || match[1] !== version) continue
    if (!isAllowedReleaseAssetUrl(url, allowLoopback)) continue
    chosen = asset
    break
  }
  if (chosen === undefined) return null
  const rawDigest = typeof chosen.digest === 'string' ? chosen.digest.trim().toLowerCase() : undefined
  const assetDigest = rawDigest !== undefined && /^sha256:[0-9a-f]{64}$/.test(rawDigest) ? rawDigest : undefined
  const rawReleaseUrl = typeof record.html_url === 'string' && /^https?:\/\//.test(record.html_url)
    ? record.html_url
    : `${GITHUB_RELEASES_PAGE_URL}/tag/${encodeURIComponent(tagName)}`
  return {
    version,
    tagName,
    releaseUrl: rawReleaseUrl,
    assetName: chosen.name as string,
    assetUrl: chosen.browser_download_url as string,
    assetSize: typeof chosen.size === 'number' && Number.isFinite(chosen.size) && chosen.size > 0 ? chosen.size : undefined,
    assetDigest,
    publishedAt: typeof record.published_at === 'string' ? record.published_at : undefined,
    releaseNotes: typeof record.body === 'string' ? record.body.slice(0, 4000) : undefined,
  }
}

/** Determine whether the current profile's installation of this plugin can be auto-updated safely. */
export async function inspectInstallSource(dir: string): Promise<InstallSourceInfo> {
  try {
    const raw = await readFile(join(dir, 'package.json'), 'utf8')
    const manifest = JSON.parse(raw) as { dependencies?: Record<string, unknown> }
    const spec = manifest.dependencies?.[PACKAGE_NAME]
    if (typeof spec !== 'string' || spec.trim() === '') {
      return { kind: 'unmanaged', canAutoUpdate: false, reason: '当前 profile 未通过依赖声明安装本插件' }
    }
    const trimmed = spec.trim()
    if (trimmed.startsWith('link:')) {
      return { kind: 'local-link', spec: trimmed, canAutoUpdate: false, reason: '当前为本地开发目录链接，请通过 git pull 更新' }
    }
    if (trimmed.startsWith('file:') && !/\.(?:tgz|tar\.gz)$/i.test(trimmed)) {
      return { kind: 'local-link', spec: trimmed, canAutoUpdate: false, reason: '当前为本地目录安装，请通过源码目录更新' }
    }
    return { kind: 'managed', spec: trimmed, canAutoUpdate: true }
  } catch {
    return { kind: 'unmanaged', canAutoUpdate: false, reason: '无法读取当前 profile 的 package.json' }
  }
}

/** Default directory storing downloaded `.tgz` update packages outside the profile. */
export function defaultUpdatesDir(): string {
  const env = process.env.DSH_HOME
  const home = env !== undefined && env.length > 0 ? env : join(homedir(), '.dsh')
  return join(home, 'ypuddin-updates')
}

/** Unwrap Cordis's service proxy so the returned `PluginManager` survives this plugin's own fiber disposal. */
export function unwrapPluginManager(ctx: Context): PluginManagerLike | undefined {
  const raw = ctx.get('pluginManager') as (PluginManagerLike & Record<symbol, unknown>) | undefined
  if (raw === undefined || raw === null) return undefined
  const original = raw[CORDIS_ORIGINAL]
  const candidate = (typeof original === 'object' && original !== null ? original : raw) as Partial<PluginManagerLike>
  if (typeof candidate.installBundle !== 'function' || typeof candidate.removeBundle !== 'function') return undefined
  return candidate as PluginManagerLike
}

const TRANSIENT_UPDATE_PHASES = new Set<UpdatePhase>(['downloading', 'removing', 'installing', 'restoring'])
const ACTIVE_STATUS_PHASES = new Set<UpdatePhase>(['checking', 'downloading', 'removing', 'installing', 'restoring'])

interface StoredProfileState {
  status: SelfUpdateStatus
  mountedVersion?: string
  latest?: ReleaseInfo
  controller?: AbortController
  activeRun?: Promise<void>
}

function stateMap(): Map<string, StoredProfileState> {
  const g = globalThis as Record<symbol, unknown>
  if (!(g[GLOBAL_STATE_SYMBOL] instanceof Map)) {
    g[GLOBAL_STATE_SYMBOL] = new Map<string, StoredProfileState>()
  }
  return g[GLOBAL_STATE_SYMBOL] as Map<string, StoredProfileState>
}

/** Whether a self-update swap is currently active for `dir` (so disposal must not clear user preferences). */
export function isSelfUpdateInProgress(dir: string = profileDir()): boolean {
  const entry = stateMap().get(dir)
  if (entry === undefined || entry.activeRun === undefined) return false
  return entry.status.phase === 'removing' || entry.status.phase === 'installing' || entry.status.phase === 'restoring'
}

function describeFailure(result: PluginManagerChangeResult | undefined, fallback: string): string {
  if (result === undefined) return fallback
  const parts = [
    result.error?.diagnostic,
    result.error?.message,
    result.error?.code,
    result.packageResult?.output?.trim().split('\n').slice(-4).join('\n'),
  ].filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
  return parts[0] ?? fallback
}

async function verifyGzipFile(filePath: string): Promise<boolean> {
  const handle = await open(filePath, 'r')
  try {
    const header = Buffer.alloc(2)
    const { bytesRead } = await handle.read(header, 0, 2, 0)
    return bytesRead === 2 && header[0] === 0x1f && header[1] === 0x8b
  } finally {
    await handle.close()
  }
}

async function cleanupUnreferencedTarballs(updatesDir: string, currentProfileDir: string, keepFile: string): Promise<void> {
  let activeSpec = ''
  try {
    const raw = await readFile(join(currentProfileDir, 'package.json'), 'utf8')
    const manifest = JSON.parse(raw) as { dependencies?: Record<string, unknown> }
    if (typeof manifest.dependencies?.[PACKAGE_NAME] === 'string') {
      activeSpec = manifest.dependencies[PACKAGE_NAME]
    }
  } catch {
    return
  }
  const entries = await readdir(updatesDir).catch(() => [] as string[])
  const keepBase = basename(keepFile)
  for (const name of entries) {
    if (name === keepBase) continue
    if (!ASSET_FILENAME_RE.test(name) && !name.endsWith('.part')) continue
    if (activeSpec.includes(name)) continue
    await rm(join(updatesDir, name), { force: true }).catch(() => undefined)
  }
}

/** Stateful coordinator for checking releases and executing safe self-updates for one profile. */
export class SelfUpdater {
  private readonly currentVersion: string
  private readonly getProfileDir: () => string
  private readonly getUpdatesDir: () => string
  private readonly isDesktop: boolean
  private readonly releaseApiUrl: string
  private readonly allowLoopback: boolean
  private readonly fetchImpl: typeof fetch
  private readonly getPluginManager: () => PluginManagerLike | undefined
  private readonly hasHmr: () => boolean
  private readonly logger: { info(msg: string): void; warn(msg: string): void }

  constructor(deps: SelfUpdateDeps = {}) {
    this.currentVersion = deps.currentVersion ?? PLUGIN_VERSION
    this.getProfileDir = deps.profileDir ?? profileDir
    this.getUpdatesDir = deps.updatesDir ?? defaultUpdatesDir
    this.isDesktop = deps.isDesktop === true
    this.releaseApiUrl = deps.releaseApiUrl ?? GITHUB_LATEST_RELEASE_URL
    this.allowLoopback = deps.allowLoopbackDownloads === true
    this.fetchImpl = deps.fetch ?? globalThis.fetch
    this.getPluginManager = deps.getPluginManager ?? (() => undefined)
    this.hasHmr = deps.hasHmr ?? (() => true)
    this.logger = deps.logger ?? { info: () => undefined, warn: () => undefined }
    this.syncMountedVersion()
  }

  private doneMessage(version: string, needsRestart: boolean): string {
    if (needsRestart) {
      return this.isDesktop
        ? `已更新到 v${version}，请从系统托盘或菜单完全退出并重启 DSH 后生效`
        : `已更新到 v${version}，重启 DSH 后生效`
    }
    return this.isDesktop
      ? `已更新到 v${version}（若页面版本未自动切换，请从系统托盘完全退出并重启 DSH）`
      : `已更新到 v${version}，刷新页面即可生效`
  }

  private syncMountedVersion(): void {
    const existing = stateMap().get(this.getProfileDir())
    if (existing === undefined) return
    existing.mountedVersion = this.currentVersion
    existing.status.currentVersion = this.currentVersion
    existing.status.desktop = this.isDesktop
    if (existing.status.latestVersion !== undefined) {
      existing.status.hasUpdate = compareSemver(existing.status.latestVersion, this.currentVersion) > 0
    }
  }

  private snapshotStatus(entry: StoredProfileState): SelfUpdateStatus {
    return {
      ...entry.status,
      desktop: entry.status.desktop ?? this.isDesktop,
      active: entry.activeRun !== undefined && ACTIVE_STATUS_PHASES.has(entry.status.phase),
    }
  }

  private reconcileStaleEntry(entry: StoredProfileState): void {
    if (entry.activeRun !== undefined || !TRANSIENT_UPDATE_PHASES.has(entry.status.phase)) return
    const targetVersion = entry.status.latestVersion
    if (targetVersion !== undefined && compareSemver(this.currentVersion, targetVersion) >= 0) {
      // Recover cleanly when an older plugin's self-update finished mounting this version
      // after losing its profile binding during fiber disposal.
      entry.status = {
        ...entry.status,
        currentVersion: this.currentVersion,
        desktop: this.isDesktop,
        phase: 'done',
        hasUpdate: false,
        needsRestart: false,
        needsRefresh: true,
        downloadedBytes: undefined,
        error: undefined,
        message: this.doneMessage(this.currentVersion, false),
        updatedAt: Date.now(),
      }
      return
    }
    entry.status = {
      ...entry.status,
      currentVersion: this.currentVersion,
      desktop: this.isDesktop,
      phase: 'idle',
      downloadedBytes: undefined,
      message: undefined,
      updatedAt: Date.now(),
    }
  }

  private slot(): StoredProfileState {
    const key = this.getProfileDir()
    const map = stateMap()
    let entry = map.get(key)
    if (entry === undefined) {
      entry = {
        mountedVersion: this.currentVersion,
        status: {
          currentVersion: this.currentVersion,
          installKind: 'unmanaged',
          canAutoUpdate: false,
          desktop: this.isDesktop,
          phase: 'idle',
          updatedAt: Date.now(),
        },
      }
      map.set(key, entry)
    } else {
      // After HMR mounts a newly installed version, reconcile currentVersion against stored state.
      entry.mountedVersion = this.currentVersion
      entry.status.currentVersion = this.currentVersion
      entry.status.desktop = this.isDesktop
      if (entry.status.latestVersion !== undefined) {
        entry.status.hasUpdate = compareSemver(entry.status.latestVersion, this.currentVersion) > 0
      }
      this.reconcileStaleEntry(entry)
    }
    return entry
  }

  private patchEntry(
    entry: StoredProfileState,
    patch: Partial<SelfUpdateStatus>,
    options: { preserveVersion?: boolean } = {},
  ): SelfUpdateStatus {
    const currentVersion = options.preserveVersion === true
      ? (entry.mountedVersion ?? entry.status.currentVersion)
      : this.currentVersion
    if (options.preserveVersion !== true) entry.mountedVersion = this.currentVersion
    const nextStatus: SelfUpdateStatus = {
      ...entry.status,
      ...patch,
      currentVersion,
      desktop: patch.desktop ?? entry.status.desktop ?? this.isDesktop,
      updatedAt: Date.now(),
    }
    if (nextStatus.latestVersion !== undefined && patch.hasUpdate === undefined) {
      nextStatus.hasUpdate = compareSemver(nextStatus.latestVersion, currentVersion) > 0
    }
    entry.status = nextStatus
    return this.snapshotStatus(entry)
  }

  private updateStatus(patch: Partial<SelfUpdateStatus>): SelfUpdateStatus {
    return this.patchEntry(this.slot(), patch)
  }

  async getStatus(): Promise<SelfUpdateStatus> {
    const entry = this.slot()
    const source = await inspectInstallSource(this.getProfileDir())
    const pmAvailable = this.getPluginManager() !== undefined
    const canAutoUpdate = source.canAutoUpdate && pmAvailable
    const reason = !source.canAutoUpdate
      ? source.reason
      : !pmAvailable
        ? '当前宿主未提供插件管理服务，请使用手动安装更新'
        : undefined
    return this.patchEntry(entry, {
      installKind: source.kind,
      canAutoUpdate,
      reason,
    })
  }

  async checkForUpdates(): Promise<SelfUpdateStatus> {
    const entry = this.slot()
    if (entry.activeRun !== undefined) return this.getStatus()
    const base = await this.getStatus()
    this.updateStatus({ phase: 'checking', error: undefined, message: '正在检查最新版本…' })
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, CHECK_TIMEOUT_MS)
    try {
      const response = await this.fetchImpl(this.releaseApiUrl, {
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': `${PACKAGE_NAME}/${this.currentVersion}`,
        },
        signal: controller.signal,
      })
      if (!response.ok) {
        throw new Error(`GitHub 返回 HTTP ${String(response.status)}`)
      }
      const payload = await response.json() as unknown
      const release = parseLatestRelease(payload, this.allowLoopback)
      if (release === null) {
        throw new Error('最新 Release 中未找到匹配的 .tgz 安装包')
      }
      entry.latest = release
      const hasUpdate = compareSemver(release.version, this.currentVersion) > 0
      return this.updateStatus({
        ...base,
        phase: 'idle',
        latestVersion: release.version,
        hasUpdate,
        releaseUrl: release.releaseUrl,
        publishedAt: release.publishedAt,
        totalBytes: release.assetSize,
        downloadedBytes: undefined,
        needsRestart: undefined,
        needsRefresh: undefined,
        error: undefined,
        message: hasUpdate ? `发现新版本 v${release.version}` : `已是最新版本 (v${this.currentVersion})`,
      })
    } catch (error) {
      const msg = error instanceof Error && error.name === 'AbortError'
        ? '连接 GitHub 超时，请检查网络或代理设置'
        : `检查更新失败：${error instanceof Error ? error.message : String(error)}`
      return this.updateStatus({
        ...base,
        phase: 'error',
        error: msg,
        message: undefined,
      })
    } finally {
      clearTimeout(timer)
    }
  }

  cancel(): SelfUpdateStatus {
    const entry = this.slot()
    if (entry.status.phase === 'downloading' && entry.controller !== undefined) {
      entry.controller.abort()
      return this.patchEntry(entry, { phase: 'idle', message: '已取消下载', downloadedBytes: undefined, error: undefined })
    }
    return this.snapshotStatus(entry)
  }

  async startUpdate(): Promise<SelfUpdateStatus> {
    const entry = this.slot()
    if (entry.activeRun !== undefined) return this.getStatus()
    let latest = entry.latest
    if (latest === undefined) {
      const checked = await this.checkForUpdates()
      if (checked.phase === 'error') return checked
      latest = entry.latest
    }
    if (latest === undefined || compareSemver(latest.version, this.currentVersion) <= 0) {
      return this.updateStatus({
        phase: 'idle',
        hasUpdate: false,
        message: `已是最新版本 (v${this.currentVersion})`,
        error: undefined,
      })
    }
    const dir = this.getProfileDir()
    const source = await inspectInstallSource(dir)
    if (!source.canAutoUpdate || source.spec === undefined) {
      return this.updateStatus({
        installKind: source.kind,
        canAutoUpdate: false,
        reason: source.reason,
        phase: 'error',
        error: source.reason ?? '当前安装方式不支持自动更新',
      })
    }
    const pm = this.getPluginManager()
    if (pm === undefined) {
      return this.updateStatus({
        canAutoUpdate: false,
        phase: 'error',
        error: '当前宿主未提供 pluginManager 服务',
      })
    }
    const hmrEnabled = this.hasHmr()
    const rawPrev = source.spec
    const previousSpec = rawPrev.startsWith('file:') && !isAbsolute(rawPrev.slice(5))
      ? resolve(dir, rawPrev.slice(5))
      : rawPrev
    const release = latest
    const updatesDir = this.getUpdatesDir()

    this.patchEntry(entry, {
      phase: 'downloading',
      downloadedBytes: 0,
      totalBytes: release.assetSize,
      error: undefined,
      needsRestart: undefined,
      needsRefresh: undefined,
      message: `正在下载 v${release.version}…`,
    })
    let run!: Promise<void>
    run = this.executeUpdate({ entry, release, previousSpec, pm, hmrEnabled, dir, updatesDir }).finally(() => {
      if (entry.activeRun === run) entry.activeRun = undefined
      entry.controller = undefined
    })
    entry.activeRun = run
    return this.snapshotStatus(entry)
  }

  private async executeUpdate(params: {
    entry: StoredProfileState
    release: ReleaseInfo
    previousSpec: string
    pm: PluginManagerLike
    hmrEnabled: boolean
    dir: string
    updatesDir: string
  }): Promise<void> {
    const { entry, release, previousSpec, pm, hmrEnabled, dir, updatesDir } = params
    const targetPath = join(updatesDir, release.assetName)
    const partPath = `${targetPath}.part`
    const controller = new AbortController()
    entry.controller = controller
    const downloadTimer = setTimeout(() => { controller.abort() }, DOWNLOAD_TIMEOUT_MS)

    try {
      await mkdir(updatesDir, { recursive: true })
      this.patchEntry(entry, {
        phase: 'downloading',
        downloadedBytes: 0,
        totalBytes: release.assetSize,
        error: undefined,
        needsRestart: undefined,
        needsRefresh: undefined,
        message: `正在下载 v${release.version}…`,
      }, { preserveVersion: true })

      if (!isAllowedReleaseAssetUrl(release.assetUrl, this.allowLoopback)) {
        throw new Error('安装包地址不在允许的 GitHub Release 域名范围内')
      }

      const response = await this.fetchImpl(release.assetUrl, {
        headers: { 'user-agent': `${PACKAGE_NAME}/${this.currentVersion}` },
        redirect: 'follow',
        signal: controller.signal,
      })
      if (!response.ok || response.body === null) {
        throw new Error(`下载失败（HTTP ${String(response.status)}）`)
      }
      if (response.url && !isAllowedReleaseAssetUrl(response.url, this.allowLoopback)) {
        throw new Error('下载重定向目标不在允许的 GitHub 域名范围内')
      }
      const headerLen = Number(response.headers.get('content-length'))
      const totalBytes = Number.isFinite(headerLen) && headerLen > 0 ? headerLen : release.assetSize
      if (totalBytes !== undefined && totalBytes > MAX_TARBALL_BYTES) {
        throw new Error('安装包体积超过安全上限')
      }
      this.patchEntry(entry, { totalBytes }, { preserveVersion: true })

      const hash = createHash('sha256')
      let downloaded = 0
      let lastReport = 0
      const sourceStream = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>)
      sourceStream.on('data', (chunk: Buffer) => {
        downloaded += chunk.length
        if (downloaded > MAX_TARBALL_BYTES) {
          controller.abort()
          sourceStream.destroy(new Error('安装包体积超过安全上限'))
          return
        }
        hash.update(chunk)
        const now = Date.now()
        if (now - lastReport >= 120) {
          lastReport = now
          this.patchEntry(entry, { downloadedBytes: downloaded, totalBytes }, { preserveVersion: true })
        }
      })

      await pipeline(sourceStream, createWriteStream(partPath))
      this.patchEntry(entry, { downloadedBytes: downloaded, totalBytes: totalBytes ?? downloaded }, { preserveVersion: true })

      if (downloaded === 0 || !(await verifyGzipFile(partPath))) {
        throw new Error('下载文件损坏（非有效的 .tgz 压缩包）')
      }
      if (release.assetDigest !== undefined) {
        const actual = `sha256:${hash.digest('hex')}`
        if (actual !== release.assetDigest) {
          throw new Error('安装包 SHA-256 校验未通过，已终止更新')
        }
      }
      await rename(partPath, targetPath)
    } catch (error) {
      await rm(partPath, { force: true }).catch(() => undefined)
      if (controller.signal.aborted && entry.status.phase === 'idle') return
      const msg = controller.signal.aborted
        ? '下载超时或已取消，请检查网络后重试'
        : `下载安装包失败：${error instanceof Error ? error.message : String(error)}`
      this.patchEntry(entry, { phase: 'error', error: msg, message: undefined }, { preserveVersion: true })
      return
    } finally {
      clearTimeout(downloadTimer)
      entry.controller = undefined
    }

    // Phase 2: Hand off local tarball to DSH's unwrapped PluginManager.
    // This block continues running even after HMR disposes the old plugin fiber
    // and clears `activeProfileDir`, so every status write MUST target `entry` directly.
    try {
      if (hmrEnabled) {
        this.patchEntry(entry, { phase: 'removing', message: '正在卸载旧版本…' }, { preserveVersion: true })
        const removed = await pm.removeBundle(PACKAGE_NAME)
        if (removed.application === 'failed' || removed.application === 'cancelled') {
          throw new Error(`卸载旧版本失败：${describeFailure(removed, '未知错误')}`)
        }
      }

      this.patchEntry(entry, { phase: 'installing', message: `正在安装 v${release.version}…` }, { preserveVersion: true })
      const installed = await pm.installBundle(targetPath, {
        enabled: true,
        expected: { name: PACKAGE_NAME, version: release.version },
      })

      if (installed.application === 'failed' || installed.application === 'cancelled') {
        const failReason = describeFailure(installed, '安装失败')
        if (hmrEnabled) {
          this.patchEntry(entry, { phase: 'restoring', message: '新版本安装失败，正在恢复旧版本…' }, { preserveVersion: true })
          if (installed.stage === 'enable') {
            await pm.removeBundle(PACKAGE_NAME).catch(() => undefined)
          }
          const restored = await pm.installBundle(previousSpec, { enabled: true }).catch((err: unknown) => ({
            application: 'failed',
            error: { diagnostic: err instanceof Error ? err.message : String(err) },
          }))
          const restoreNote = restored.application === 'failed' || restored.application === 'cancelled'
            ? '；旧版本自动恢复失败，请在「插件」页重新安装'
            : '（已自动恢复旧版本）'
          this.patchEntry(entry, { phase: 'error', error: `安装 v${release.version} 失败：${failReason}${restoreNote}`, message: undefined }, { preserveVersion: true })
          return
        }
        this.patchEntry(entry, { phase: 'error', error: `安装 v${release.version} 失败：${failReason}`, message: undefined }, { preserveVersion: true })
        return
      }

      await cleanupUnreferencedTarballs(updatesDir, dir, targetPath)
      const needsRestart = installed.application === 'restart-required'
      this.logger.info(`self-update completed: ${this.currentVersion} -> ${release.version} (${installed.application ?? 'applied'})`)
      this.patchEntry(entry, {
        phase: 'done',
        hasUpdate: false,
        latestVersion: release.version,
        needsRestart,
        needsRefresh: !needsRestart,
        error: undefined,
        message: this.doneMessage(release.version, needsRestart),
      }, { preserveVersion: true })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.logger.warn(`self-update failed: ${msg}`)
      this.patchEntry(entry, { phase: 'error', error: msg, message: undefined }, { preserveVersion: true })
    }
  }
}

/** Register `/ypuddin/self-update` on DSH's webServer. */
export function installSelfUpdate(ctx: Context, deps: Partial<SelfUpdateDeps> = {}): () => void {
  const runtimeProfile = ctx.get('profileContext') as { dir?: string; name?: string } | undefined
  const boundDir = typeof runtimeProfile?.dir === 'string' && runtimeProfile.dir.length > 0
    ? runtimeProfile.dir
    : undefined
  const isDesktop = deps.isDesktop ?? (runtimeProfile?.name === 'desktop')
  const updater = new SelfUpdater({
    currentVersion: deps.currentVersion ?? PLUGIN_VERSION,
    profileDir: deps.profileDir ?? (boundDir !== undefined ? () => boundDir : profileDir),
    updatesDir: deps.updatesDir ?? defaultUpdatesDir,
    isDesktop,
    releaseApiUrl: deps.releaseApiUrl,
    allowLoopbackDownloads: deps.allowLoopbackDownloads,
    fetch: deps.fetch,
    getPluginManager: deps.getPluginManager ?? (() => unwrapPluginManager(ctx)),
    hasHmr: deps.hasHmr ?? (() => ctx.get('hmr') !== undefined),
    logger: deps.logger ?? {
      info: msg => { ctx.logger.info(msg) },
      warn: msg => { ctx.logger.warn(msg) },
    },
  })

  return ctx.webServer.register({
    kind: 'exact',
    path: SELF_UPDATE_ROUTE_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (denied(req)) { respondJson(res, 403, { error: '仅允许本机或白名单内的客户端访问' }); return }
      const method = req.method ?? 'GET'
      const url = new URL(req.url ?? SELF_UPDATE_ROUTE_PATH, 'http://localhost')

      if (method === 'GET') {
        const status = url.searchParams.get('check') === '1'
          ? await updater.checkForUpdates()
          : await updater.getStatus()
        respondJson(res, 200, status)
        return
      }

      if (method === 'POST') {
        let body: { action?: unknown } = {}
        try {
          const raw = await readBody(req, MAX_MANAGE_BODY_BYTES)
          if (raw.trim().length > 0) body = JSON.parse(raw) as { action?: unknown }
        } catch {
          respondJson(res, 400, { error: '请求体格式错误' })
          return
        }
        const action = typeof body.action === 'string' ? body.action : ''
        if (action === 'check') {
          respondJson(res, 200, await updater.checkForUpdates())
          return
        }
        if (action === 'update') {
          const status = await updater.startUpdate()
          respondJson(res, status.phase === 'error' ? 409 : 202, status)
          return
        }
        if (action === 'cancel') {
          respondJson(res, 200, updater.cancel())
          return
        }
        respondJson(res, 400, { error: '未知操作' })
        return
      }

      respondJson(res, 405, { error: '方法不支持' })
    },
  })
}
