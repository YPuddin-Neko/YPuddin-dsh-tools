/**
 * Windows sandbox ACL auto-repair — merged into 「沙盒升级修复」.
 *
 * On Windows, DSH's `windows-acl` restricted-token sandbox requires the signed-in
 * user to hold effective `WRITE_DAC` and `WRITE_OWNER` on the workspace root
 * (secondary drives such as `D:\` / `G:\` inherit `Authenticated Users: Modify`,
 * which omits `WRITE_OWNER`, so `SetNamedSecurityInfoW` fails with Win32 5), and
 * refuses Low-integrity reads on directories carrying explicit AppContainer
 * package allow ACEs (`S-1-15-2-*`).
 *
 * When a workspace grant fails before spawn (`SANDBOX_PREPARATION_FAILED`) or a
 * confined Windows shell command hits a workspace denial, this module runs DSH's
 * own bundled `diagnose-windows-sandbox-acl.ps1` script strictly bounded to
 * `-AllowRoot <workspaceRoot>` with persistent backups under `<DSH_HOME>` and
 * retries the confined operation once only when the script verifies a repair.
 * Nothing is ever elevated, widened outside the workspace, or bypassed.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/windows-sandbox-acl
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync } from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, win32 as win32Path } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { ConfinedArgv, SandboxPolicy, SandboxProvider } from '@deepseek-ai/dsh-sandbox'

const ACL_DIAGNOSIS_SKILL = 'diagnose-windows-sandbox-acl'
const ACL_SCRIPT_REL = join('scripts', 'diagnose-windows-sandbox-acl.ps1')
const CORDIS_ORIGINAL = Symbol.for('cordis.original')

/** Bounded runtime budget for `Add-Type` compilation + bounded subtree scan. */
const DEFAULT_TIMEOUT_MS = 90_000
/** Cooldown after a refused, failed, or no-op run so normal denials never loop. */
const DEFAULT_COOLDOWN_MS = 60_000
/** Larger buffer so full `REPORT ` output never trips Node's 1 MiB default cap. */
const MAX_OUTPUT_BUFFER = 8 * 1024 * 1024

export interface AclDiagnosisSummary {
  exitCode: number
  granted: number
  fixed: number
  refused: number
  restored: number
  nextAction: string
  rollback?: string
  report?: string
}

export interface AclRepairRequest {
  workspaceRoot: string
  targetPath?: string
  signal?: AbortSignal
}

export interface AclRepairOutcome {
  repaired: boolean
  reason: 'repaired' | 'non-windows' | 'outside-workspace' | 'cooldown' | 'script-unavailable' | 'not-needed' | 'refused' | 'failed'
  granted: number
  fixed: number
  backupDir?: string
  reportPath?: string
}

export interface PowerShellExecResult {
  exitCode: number
  stdout: string
  stderr: string
}

export interface WindowsAclRepairDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  dshHome?: string
  now?: () => number
  cooldownMs?: number
  timeoutMs?: number
  pathExists?: (path: string) => boolean
  resolveScript?: (signal?: AbortSignal) => Promise<string | undefined>
  resolvePwsh?: () => string
  execScript?: (exe: string, args: readonly string[], options: { timeoutMs: number; signal?: AbortSignal }) => Promise<PowerShellExecResult>
}

interface SkillSummaryLike {
  name?: unknown
  resourceBase?: { kind?: unknown; path?: unknown }
}

/** Strip Win32 extended-length prefixes (`\\?\` / `\\?\UNC\`) before passing to PowerShell. */
export function stripWindowsExtendedPrefix(raw: string): string {
  if (raw.startsWith('\\\\?\\UNC\\') || raw.startsWith('\\\\?\\unc\\')) {
    return `\\\\${raw.slice(8)}`
  }
  if (raw.startsWith('\\\\?\\')) return raw.slice(4)
  return raw
}

/** Canonicalize a Windows path for case-insensitive containment and dedup keys. */
export function normalizeWindowsPath(raw: string): string {
  const cleaned = stripWindowsExtendedPrefix(raw.trim())
  const resolved = win32Path.resolve(cleaned)
  const root = win32Path.parse(resolved).root
  if (resolved.length <= root.length) return resolved
  return resolved.replace(/[\\/]+$/u, '')
}

/** True when `target` is equal to or strictly inside `root` under Windows path rules. */
export function isWithinWindowsRoot(target: string, root: string): boolean {
  if (target.trim().length === 0 || root.trim().length === 0) return false
  const normRoot = normalizeWindowsPath(root).toLowerCase()
  const normTarget = normalizeWindowsPath(target).toLowerCase()
  if (normTarget === normRoot) return true
  const prefix = normRoot.endsWith('\\') ? normRoot : `${normRoot}\\`
  return normTarget.startsWith(prefix)
}

/** Walk `error` and its `.cause` chain (bounded) to inspect wrapped platform failures. */
function errorChain(error: unknown): Array<{ code?: string; message: string }> {
  const chain: Array<{ code?: string; message: string }> = []
  let current: unknown = error
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth += 1) {
    if (typeof current === 'object') {
      const record = current as { code?: unknown; message?: unknown; cause?: unknown }
      const code = typeof record.code === 'string' ? record.code : undefined
      const message = typeof record.message === 'string' ? record.message : String(current)
      chain.push({ code, message })
      current = record.cause
    } else {
      chain.push({ message: String(current) })
      break
    }
  }
  return chain
}

/**
 * Identify a Windows ACL workspace-grant preparation failure (`SANDBOX_PREPARATION_FAILED`
 * from `dsh-sandbox-local` when `grantWrite(workspaceRoot)` fails). Explicitly excludes
 * temp-directory grant failures and `SANDBOX_INVALID_TEMP_ROOT` so we never touch `%TEMP%`.
 */
export function isWindowsAclWorkspaceGrantFailure(error: unknown): boolean {
  const chain = errorChain(error)
  if (chain.some(entry => entry.code === 'SANDBOX_INVALID_TEMP_ROOT')) return false
  if (chain.some(entry => /temp\s+grant\s+materialization/i.test(entry.message))) return false
  const hasPrepCode = chain.some(entry => entry.code === 'SANDBOX_PREPARATION_FAILED')
  const hasWorkspaceGrant = chain.some(entry => /windows-acl\s+workspace\s+grant\s+failed/i.test(entry.message))
  if (hasWorkspaceGrant) return true
  if (hasPrepCode && chain.some(entry => /SetNamedSecurityInfoW[\s\S]*grantWrite\(/i.test(entry.message))) {
    return true
  }
  return false
}

/** Extract the failing directory from `grantWrite(<path>)` inside a Win32 preparation error. */
export function extractGrantWritePath(error: unknown): string | undefined {
  for (const entry of errorChain(error)) {
    const exact = /grantWrite\(([^\r\n]+)\)(?:\.\s+The command did not run|$)/u.exec(entry.message)
    if (exact?.[1] !== undefined && exact[1].trim().length > 0) return exact[1].trim()
    const fallback = /grantWrite\(([^)\r\n]+)\)/u.exec(entry.message)
    if (fallback?.[1] !== undefined && fallback[1].trim().length > 0) return fallback[1].trim()
  }
  return undefined
}

/** Parse the final `summary` record from `acl-report-*.jsonl` or stdout `REPORT ` lines. */
export function parseAclDiagnosisSummary(text: string): AclDiagnosisSummary | undefined {
  let summary: AclDiagnosisSummary | undefined
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const jsonText = line.startsWith('REPORT ') ? line.slice('REPORT '.length) : line
    if (!jsonText.startsWith('{')) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(jsonText)
    } catch {
      continue
    }
    if (typeof parsed !== 'object' || parsed === null) continue
    const record = parsed as { kind?: unknown; details?: unknown }
    if (record.kind !== 'summary' || typeof record.details !== 'object' || record.details === null) continue
    const details = record.details as Record<string, unknown>
    summary = {
      exitCode: typeof details.exitCode === 'number' ? details.exitCode : -1,
      granted: typeof details.granted === 'number' ? details.granted : 0,
      fixed: typeof details.fixed === 'number' ? details.fixed : 0,
      refused: typeof details.refused === 'number' ? details.refused : 0,
      restored: typeof details.restored === 'number' ? details.restored : 0,
      nextAction: typeof details.nextAction === 'string' ? details.nextAction : 'stop',
      ...(typeof details.rollback === 'string' ? { rollback: details.rollback } : {}),
      ...(typeof details.report === 'string' ? { report: details.report } : {}),
    }
  }
  return summary
}

/** Mirror DSH's `dsh-pwsh-local` executable probe order so we pick PS 7 first, then PS 5.1. */
export function resolveWindowsPowerShell(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (candidate: string) => boolean = defaultCandidateExists,
): string {
  if (configured !== undefined && configured.trim().length > 0) return configured.trim()
  if (platform !== 'win32') return 'pwsh'
  const programFiles = env.ProgramFiles ?? 'C:\\Program Files'
  const systemRoot = env.SystemRoot ?? 'C:\\Windows'
  const candidates: string[] = [win32Path.join(programFiles, 'PowerShell', '7', 'pwsh.exe')]
  for (const entry of (env.PATH ?? env.Path ?? '').split(';')) {
    const trimmed = entry.trim().replace(/^"|"$/gu, '')
    if (trimmed.length > 0) candidates.push(win32Path.join(trimmed, 'pwsh.exe'))
  }
  candidates.push(win32Path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'))
  for (const candidate of candidates) {
    if (exists(candidate)) return candidate
  }
  return 'pwsh'
}

function defaultCandidateExists(candidate: string): boolean {
  try {
    const stat = lstatSync(candidate)
    return stat.isFile() || stat.isSymbolicLink()
  } catch {
    return false
  }
}

/** Persistent user-owned recovery directory outside the workspace (never pollutes git repos). */
export function backupDirectoryFor(workspaceRoot: string, dshHome?: string): string {
  const envHome = process.env.DSH_HOME
  const home = dshHome ?? (envHome !== undefined && envHome.length > 0 ? envHome : join(homedir(), '.dsh'))
  const digest = createHash('sha256').update(normalizeWindowsPath(workspaceRoot).toLowerCase()).digest('hex').slice(0, 12)
  return join(home, 'ypuddin-acl-backups', digest)
}

function defaultExecScript(
  exe: string,
  args: readonly string[],
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<PowerShellExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      exe,
      [...args],
      {
        encoding: 'utf8',
        timeout: options.timeoutMs,
        maxBuffer: MAX_OUTPUT_BUFFER,
        windowsHide: true,
        signal: options.signal,
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ exitCode: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
          return
        }
        const err = error as NodeJS.ErrnoException & { status?: number | null; code?: string | number }
        if (options.signal?.aborted === true || err.name === 'AbortError') {
          reject(error)
          return
        }
        if (typeof err.code === 'number') {
          resolve({ exitCode: err.code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
          return
        }
        if (typeof err.status === 'number') {
          resolve({ exitCode: err.status, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
          return
        }
        reject(error)
      },
    )
  })
}

async function resolveBundledAclScript(ctx: Context, signal?: AbortSignal): Promise<string | undefined> {
  const skills = ctx.get('skills') as { list?: (opts?: { signal?: AbortSignal }) => Promise<readonly SkillSummaryLike[]> } | undefined
  if (typeof skills?.list === 'function') {
    try {
      const list = await skills.list(signal === undefined ? {} : { signal })
      const entry = list.find(item => item.name === ACL_DIAGNOSIS_SKILL)
      if (entry?.resourceBase?.kind === 'directory' && typeof entry.resourceBase.path === 'string') {
        const candidate = join(entry.resourceBase.path, ACL_SCRIPT_REL)
        if (existsSync(candidate)) return candidate
      }
    } catch {
      // Fall through to package resolution when skills listing is unavailable.
    }
  }
  try {
    const resolved = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-sandbox-windows-acl/assets/diagnose-windows-sandbox-acl/scripts/diagnose-windows-sandbox-acl.ps1'))
    if (!resolved.includes('.asar') && existsSync(resolved)) return resolved
  } catch {
    // Package not resolvable on this host or version.
  }
  return undefined
}

/**
 * Deduplicated, bounded runner around DSH's `diagnose-windows-sandbox-acl.ps1`.
 * Serializes concurrent failures for the same path and enforces cooldowns so
 * unfixable workspaces or legitimate sandbox denials never loop.
 */
export class WindowsSandboxAclRepairer {
  private readonly platform: NodeJS.Platform
  private readonly env: NodeJS.ProcessEnv
  private readonly dshHome: string | undefined
  private readonly now: () => number
  private readonly cooldownMs: number
  private readonly timeoutMs: number
  private readonly pathExists: (path: string) => boolean
  private readonly resolveScript: (signal?: AbortSignal) => Promise<string | undefined>
  private readonly resolvePwsh: () => string
  private readonly execScript: (exe: string, args: readonly string[], options: { timeoutMs: number; signal?: AbortSignal }) => Promise<PowerShellExecResult>
  private readonly inFlight = new Map<string, Promise<AclRepairOutcome>>()
  private readonly workspaceTail = new Map<string, Promise<unknown>>()
  private readonly cooldownUntil = new Map<string, number>()

  constructor(private readonly ctx: Context, deps: WindowsAclRepairDeps = {}) {
    this.platform = deps.platform ?? process.platform
    this.env = deps.env ?? process.env
    this.dshHome = deps.dshHome
    this.now = deps.now ?? (() => Date.now())
    this.cooldownMs = deps.cooldownMs ?? DEFAULT_COOLDOWN_MS
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.pathExists = deps.pathExists ?? defaultCandidateExists
    this.resolveScript = deps.resolveScript ?? (signal => resolveBundledAclScript(ctx, signal))
    this.resolvePwsh = deps.resolvePwsh ?? (() => {
      const shell = ctx.get('shell') as { pwshPath?: unknown } | undefined
      const configured = typeof shell?.pwshPath === 'string' ? shell.pwshPath : undefined
      return resolveWindowsPowerShell(configured, this.env, this.platform, this.pathExists)
    })
    this.execScript = deps.execScript ?? defaultExecScript
  }

  get active(): boolean {
    return this.platform === 'win32'
  }

  private keyOf(workspaceRoot: string, targetPath: string): string {
    return `${normalizeWindowsPath(workspaceRoot).toLowerCase()}\0${normalizeWindowsPath(targetPath).toLowerCase()}`
  }

  /** Block immediate re-attempts after a post-repair retry still failed. */
  markRetryFailed(workspaceRoot: string, targetPath: string = workspaceRoot): void {
    this.cooldownUntil.set(this.keyOf(workspaceRoot, targetPath), this.now() + this.cooldownMs)
  }

  clear(): void {
    this.inFlight.clear()
    this.workspaceTail.clear()
    this.cooldownUntil.clear()
  }

  async repair(request: AclRepairRequest): Promise<AclRepairOutcome> {
    if (this.platform !== 'win32') {
      return { repaired: false, reason: 'non-windows', granted: 0, fixed: 0 }
    }
    const workspaceRoot = normalizeWindowsPath(request.workspaceRoot)
    const targetPath = normalizeWindowsPath(request.targetPath ?? workspaceRoot)
    if (!isWithinWindowsRoot(targetPath, workspaceRoot)) {
      return { repaired: false, reason: 'outside-workspace', granted: 0, fixed: 0 }
    }
    const key = this.keyOf(workspaceRoot, targetPath)
    const until = this.cooldownUntil.get(key)
    if (until !== undefined && this.now() < until) {
      return { repaired: false, reason: 'cooldown', granted: 0, fixed: 0 }
    }
    const pending = this.inFlight.get(key)
    if (pending !== undefined) return pending
    const rootKey = workspaceRoot.toLowerCase()
    const previous = this.workspaceTail.get(rootKey) ?? Promise.resolve()
    const task = previous
      .catch(() => undefined)
      .then(() => this.runRepair(workspaceRoot, targetPath, key, request.signal))
      .finally(() => {
        if (this.inFlight.get(key) === task) this.inFlight.delete(key)
        if (this.workspaceTail.get(rootKey) === task) this.workspaceTail.delete(rootKey)
      })
    this.inFlight.set(key, task)
    this.workspaceTail.set(rootKey, task)
    return task
  }

  private async runRepair(
    workspaceRoot: string,
    targetPath: string,
    key: string,
    signal?: AbortSignal,
  ): Promise<AclRepairOutcome> {
    signal?.throwIfAborted()
    const scriptPath = await this.resolveScript(signal)
    if (scriptPath === undefined) {
      this.cooldownUntil.set(key, this.now() + this.cooldownMs)
      this.ctx.logger?.warn('ypuddin-dsh-tools: windows-acl repair skipped because diagnose-windows-sandbox-acl.ps1 was not found')
      return { repaired: false, reason: 'script-unavailable', granted: 0, fixed: 0 }
    }
    const backupDir = backupDirectoryFor(workspaceRoot, this.dshHome)
    await mkdir(backupDir, { recursive: true })
    const beforeFiles = new Set(await readdir(backupDir).catch(() => [] as string[]))
    const pwshExe = this.resolvePwsh()
    const args = [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-Path', targetPath,
      '-AllowRoot', workspaceRoot,
      '-Out', backupDir,
    ]
    let execResult: PowerShellExecResult
    try {
      execResult = await this.execScript(pwshExe, args, { timeoutMs: this.timeoutMs, signal })
    } catch (error) {
      if (signal?.aborted === true) throw error
      this.cooldownUntil.set(key, this.now() + this.cooldownMs)
      this.ctx.logger?.warn(`ypuddin-dsh-tools: windows-acl repair failed to execute for "${targetPath}": ${String(error)}`)
      return { repaired: false, reason: 'failed', granted: 0, fixed: 0, backupDir }
    }

    // Prefer the UTF-8 JSONL report file over stdout so non-ASCII paths stay intact even on PS 5.1.
    let reportPath: string | undefined
    let summary: AclDiagnosisSummary | undefined
    const afterFiles = await readdir(backupDir).catch(() => [] as string[])
    const newReport = afterFiles.find(name => !beforeFiles.has(name) && /^acl-report-.*\.jsonl$/u.test(name))
    if (newReport !== undefined) {
      reportPath = join(backupDir, newReport)
      try {
        summary = parseAclDiagnosisSummary(await readFile(reportPath, 'utf8'))
      } catch {
        // Fall back to stdout parsing below.
      }
    }
    summary ??= parseAclDiagnosisSummary(execResult.stdout)

    const effectiveExit = summary?.exitCode ?? execResult.exitCode
    const granted = summary?.granted ?? 0
    const fixed = summary?.fixed ?? 0
    const verified = effectiveExit === 0
      && summary?.nextAction === 'verify_original_confined_operation'
      && (granted + fixed) > 0

    if (verified) {
      this.ctx.logger?.info(
        `ypuddin-dsh-tools: windows-acl repaired "${targetPath}" (granted=${granted}, fixed=${fixed}, backup="${backupDir}")`,
      )
      return { repaired: true, reason: 'repaired', granted, fixed, backupDir, reportPath: reportPath ?? summary?.report }
    }

    this.cooldownUntil.set(key, this.now() + this.cooldownMs)
    const reason = effectiveExit === 0
      ? 'not-needed'
      : (summary?.refused ?? 0) > 0 || effectiveExit === 2
        ? 'refused'
        : 'failed'
    if (reason !== 'not-needed') {
      this.ctx.logger?.warn(
        `ypuddin-dsh-tools: windows-acl repair ${reason} for "${targetPath}" (exit=${effectiveExit}, nextAction=${summary?.nextAction ?? 'unknown'}, report="${reportPath ?? ''}")`,
      )
    }
    return { repaired: false, reason, granted, fixed, backupDir, reportPath: reportPath ?? summary?.report }
  }
}

/**
 * Intercept `ctx.sandbox.confine` on Windows so any confined consumer (`pwsh`
 * foreground/background, `bash`, sidebar terminal, PTC, forge) automatically
 * recovers once from a workspace-grant `SANDBOX_PREPARATION_FAILED` error.
 * Restores the exact previous descriptor on teardown or feature toggle-off.
 */
export function attachWindowsSandboxConfineRepair(
  ctx: Context,
  repairer: WindowsSandboxAclRepairer,
): () => void {
  if (!repairer.active) return () => {}
  const fiber = ctx.inject(['sandbox'], (sbCtx) => {
    const proxy = sbCtx.get('sandbox') as (SandboxProvider & Record<symbol, unknown>) | undefined
    if (proxy === undefined) return
    const target = (proxy[CORDIS_ORIGINAL] as SandboxProvider | undefined) ?? proxy
    if (typeof target.confine !== 'function') return
    const hadOwn = Object.prototype.hasOwnProperty.call(target, 'confine')
    const previousDescriptor = hadOwn ? Object.getOwnPropertyDescriptor(target, 'confine') : undefined
    const originalConfine = target.confine
    const wrapped = async function (
      this: SandboxProvider,
      argv: readonly string[],
      policy: SandboxPolicy,
      signal?: AbortSignal,
    ): Promise<ConfinedArgv> {
      try {
        return await originalConfine.call(this, argv, policy, signal)
      } catch (error) {
        if (signal?.aborted === true || policy.mode !== 'workspace-write' || !isWindowsAclWorkspaceGrantFailure(error)) {
          throw error
        }
        const workspaceRoot = policy.workspaceRoot
        const failedPath = extractGrantWritePath(error)
        const targetPath = failedPath !== undefined && isWithinWindowsRoot(failedPath, workspaceRoot)
          ? failedPath
          : workspaceRoot
        const outcome = await repairer.repair({ workspaceRoot, targetPath, signal })
        if (!outcome.repaired) throw error
        try {
          return await originalConfine.call(this, argv, policy, signal)
        } catch (retryError) {
          repairer.markRetryFailed(workspaceRoot, targetPath)
          throw retryError
        }
      }
    }
    Object.defineProperty(target, 'confine', {
      value: wrapped,
      configurable: true,
      writable: true,
      enumerable: previousDescriptor?.enumerable ?? false,
    })
    sbCtx.effect(() => () => {
      if (Object.getOwnPropertyDescriptor(target, 'confine')?.value !== wrapped) return
      if (previousDescriptor !== undefined) Object.defineProperty(target, 'confine', previousDescriptor)
      else Reflect.deleteProperty(target, 'confine')
    }, 'windows-sandbox-acl.confine-wrap')
  })
  return () => { void (fiber as { dispose?: () => unknown }).dispose?.() }
}
