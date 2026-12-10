/**
 * 「沙盒升级修复」— make the sandbox-escalation surface match each session's
 * real state, so third-party models stop failing tool calls under full access.
 *
 * DSH advertises `sandbox_permissions` + `justification` on bash/pwsh/write/edit
 * whenever a confining backend is mounted at all — the enum is the registry-
 * global `ESCALATION_TARGETS`, never trimmed to the session's effective mode.
 * Under `danger-full-access` (or approval `never`) nothing is actually wider,
 * so any escalation the model attempts is refused before execution with
 * `not strictly wider than "danger-full-access"` or `invalid justification`.
 * Weaker third-party models fill those fields speculatively (or carry them
 * over from an earlier narrow-mode denial hint), hit the refusal, misread it as
 * a permission failure, and retry — the duplicate tool calls users report.
 * (Discussion #468 / #340; the community plugin dsh-sandbox-escalation-fix,
 * MIT, proved this approach — this is a leaner single-owner adaptation.)
 *
 * The fix wraps those four tools PER AGENT with a shadowing definition whose
 * `parameters` is a live getter: each time DSH serializes the schema for the
 * model it re-projects from the session's live sandbox mode + approval policy.
 * When no wider mode is genuinely reachable the escalation fields are removed;
 * otherwise the enum is narrowed to exactly the reachable targets. An
 * execution-time normalization strips any escalation argument that is not a
 * reachable target, so even a model that hallucinates the field runs under the
 * standing policy instead of erroring. A legitimate reachable escalation passes
 * through untouched to DSH's own approval flow.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/sandbox-escalation
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { WIDER_MODES } from '@deepseek-ai/dsh-sandbox'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
// Type-only: activate the Context merges so ctx.get('sandboxPolicy')/('approval') resolve typed.
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-user-approval'
import {
  attachWindowsSandboxConfineRepair,
  extractGrantWritePath,
  isWithinWindowsRoot,
  isWindowsAclWorkspaceGrantFailure,
  WindowsSandboxAclRepairer,
} from './windows-sandbox-acl.ts'
import type { WindowsAclRepairDeps } from './windows-sandbox-acl.ts'

/** The escalation-bearing tools DSH ships; only these carry `sandbox_permissions`. */
const TARGET_TOOLS = ['bash', 'pwsh', 'write', 'edit', 'apply_patch'] as const
type TargetToolName = (typeof TARGET_TOOLS)[number]

const SANDBOX_PERMISSIONS = 'sandbox_permissions'
const JUSTIFICATION = 'justification'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'agent-preset/selected'(sessionId: SessionId, agentPreset: string): void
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
export function viableTargets(ctx: Context, agent: Agent): readonly SandboxMode[] {
  const sandboxPolicy = ctx.get('sandboxPolicy')
  const approval = ctx.get('approval')
  if (sandboxPolicy === undefined || approval === undefined) return []
  const effectiveMode = sandboxPolicy.resolve({ session: agent.session }).mode
  const policy = approval.overrideOf(agent.session) ?? approval.config.policy ?? 'ask'
  return policy === 'never' ? [] : WIDER_MODES[effectiveMode] ?? []
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/**
 * Project a tool's JSON-schema `parameters` for the model: drop the escalation
 * fields (and their `required` entries) when no target is reachable, else
 * narrow `sandbox_permissions.enum` to the reachable targets. A schema without
 * the escalation fields is returned unchanged.
 * @param parameters - the delegate tool's model-facing parameters schema.
 * @param targets - the session's reachable escalation targets.
 * @returns the projected parameters (a fresh object; the input is not mutated).
 */
export function projectEscalationParameters(
  parameters: Record<string, unknown>,
  targets: readonly SandboxMode[],
): Record<string, unknown> {
  const properties = asRecord(parameters.properties)
  if (properties === undefined || (properties[SANDBOX_PERMISSIONS] === undefined && properties[JUSTIFICATION] === undefined)) {
    return parameters
  }
  const projected = structuredClone(parameters)
  const nextProps = projected.properties as Record<string, unknown>
  if (targets.length === 0) {
    delete nextProps[SANDBOX_PERMISSIONS]
    delete nextProps[JUSTIFICATION]
    if (Array.isArray(projected.required)) {
      const required = projected.required.filter(item => item !== SANDBOX_PERMISSIONS && item !== JUSTIFICATION)
      if (required.length === 0) delete projected.required
      else projected.required = required
    }
    return projected
  }
  const permissions = asRecord(nextProps[SANDBOX_PERMISSIONS])
  if (permissions !== undefined) permissions.enum = [...targets]
  return projected
}

/**
 * Strip the escalation arguments from a call unless the requested mode is a
 * reachable target: a same-mode, narrower, or approval-blocked request runs
 * under the standing policy instead of throwing; a reachable request passes
 * through to DSH's real approval flow.
 * @param args - the raw model arguments.
 * @param targets - the session's reachable escalation targets.
 * @returns the arguments, with the escalation pair removed when it cannot succeed.
 */
export function normalizeEscalationArguments(args: unknown, targets: readonly SandboxMode[]): unknown {
  const record = asRecord(args)
  if (record === undefined) return args
  if (!Object.hasOwn(record, SANDBOX_PERMISSIONS) && !Object.hasOwn(record, JUSTIFICATION)) return args
  const requested = record[SANDBOX_PERMISSIONS]
  if (typeof requested === 'string' && targets.includes(requested as SandboxMode)) return args
  const next = { ...record }
  delete next[SANDBOX_PERMISSIONS]
  delete next[JUSTIFICATION]
  return next
}

interface DeniedShellResult {
  mode: 'read-only' | 'workspace-write'
  cwd?: string
  stdoutText: string
}

function hasExplicitEscalation(args: unknown): boolean {
  const record = asRecord(args)
  return record !== undefined && typeof record[SANDBOX_PERMISSIONS] === 'string'
}

/** Detect a confined foreground shell call that exited non-zero with a sandbox denial. */
function inspectDeniedShellResult(value: unknown): DeniedShellResult | undefined {
  const record = asRecord(value)
  if (record === undefined || record.kind !== 'foreground') return undefined
  if (record.aborted === true || record.timedOut === true) return undefined
  if (record.exitCode === 0 || record.exitCode === null) return undefined
  const sandbox = asRecord(record.sandbox)
  if (sandbox === undefined || sandbox.denied !== true || sandbox.runnerFailed === true) return undefined
  if (sandbox.mode !== 'read-only' && sandbox.mode !== 'workspace-write') return undefined
  const stdout = asRecord(record.stdout)
  const stdoutText = typeof stdout?.text === 'string' ? stdout.text : ''
  const cwd = typeof record.cwd === 'string' && record.cwd.length > 0 ? record.cwd : undefined
  return { mode: sandbox.mode, cwd, stdoutText }
}

/**
 * Build a shadowing wrapper over one tool: same name, live-projected
 * `parameters`, escalation-normalizing `execute`, every other field forwarded
 * to the current delegate. On Windows, shell tools (`pwsh`/`bash`) also repair
 * workspace ACL defects via DSH's bundled diagnosis script and retry once.
 */
function createWrapper(
  ctx: Context,
  agent: Agent,
  initial: ToolDefinition,
  aclRepairer?: WindowsSandboxAclRepairer,
): { definition: ToolDefinition; updateDelegate: (next: ToolDefinition) => void } {
  let delegate = initial
  const isShellTool = initial.name === 'pwsh' || initial.name === 'bash'
  const definition: ToolDefinition = {
    name: initial.name,
    get description(): string { return delegate.description },
    get parameters(): Record<string, unknown> {
      return projectEscalationParameters(delegate.parameters as Record<string, unknown>, viableTargets(ctx, agent))
    },
    get output() { return delegate.output },
    async execute(args: unknown, exec: ToolRunContext): Promise<unknown> {
      const callingAgent = exec.agent ?? agent
      const normalized = normalizeEscalationArguments(args, viableTargets(ctx, callingAgent))
      const canAutoRepair = isShellTool && aclRepairer?.active === true && !hasExplicitEscalation(normalized)
      const resolveWorkspace = (): { mode: SandboxMode; workspaceRoot: string } | undefined => {
        const policy = ctx.get('sandboxPolicy')?.resolve({ session: callingAgent.session })
        if (policy === undefined || policy.mode === 'danger-full-access') return undefined
        return { mode: policy.mode, workspaceRoot: policy.workspaceRoot }
      }
      let result: unknown
      try {
        result = await delegate.execute(normalized, exec)
      } catch (error) {
        if (!canAutoRepair || exec.signal?.aborted === true || !isWindowsAclWorkspaceGrantFailure(error)) {
          throw error
        }
        const resolved = resolveWorkspace()
        if (resolved === undefined || resolved.mode !== 'workspace-write') throw error
        const failedPath = extractGrantWritePath(error)
        const targetPath = failedPath !== undefined && isWithinWindowsRoot(failedPath, resolved.workspaceRoot)
          ? failedPath
          : resolved.workspaceRoot
        const outcome = await aclRepairer.repair({
          workspaceRoot: resolved.workspaceRoot,
          targetPath,
          signal: exec.signal,
        })
        if (!outcome.repaired) throw error
        try {
          return await delegate.execute(normalized, exec)
        } catch (retryError) {
          aclRepairer.markRetryFailed(resolved.workspaceRoot, targetPath)
          throw retryError
        }
      }
      if (!canAutoRepair || exec.signal?.aborted === true) return result
      const denied = inspectDeniedShellResult(result)
      if (denied === undefined) return result
      const resolved = resolveWorkspace()
      if (resolved === undefined) return result
      // Passing workspaceRoot as both -Path and -AllowRoot repairs workspace preconditions
      // and scans the workspace subtree for conflicting AppContainer package ACEs in one run.
      const outcome = await aclRepairer.repair({
        workspaceRoot: resolved.workspaceRoot,
        targetPath: resolved.workspaceRoot,
        signal: exec.signal,
      })
      if (!outcome.repaired) return result
      if (denied.mode !== 'read-only' && denied.stdoutText.trim().length > 0) return result
      const retried = await delegate.execute(normalized, exec)
      if (inspectDeniedShellResult(retried) !== undefined) {
        aclRepairer.markRetryFailed(resolved.workspaceRoot, resolved.workspaceRoot)
      }
      return retried
    },
  }
  // Forward the optional presentation/lifecycle members to the live delegate,
  // present only when the original declared them (a bare passthrough would
  // change the tool's advertised capabilities).
  if (initial.timeoutMs !== undefined) Object.defineProperty(definition, 'timeoutMs', { enumerable: true, get: () => delegate.timeoutMs })
  if (initial.projectContent !== undefined) definition.projectContent = (exec, result) => delegate.projectContent?.(exec, result)
  if (initial.finalizeContent !== undefined) definition.finalizeContent = (exec, result) => delegate.finalizeContent?.(exec, result)
  if (initial.isConcurrencySafe !== undefined) definition.isConcurrencySafe = args => delegate.isConcurrencySafe?.(args) === true
  if (initial.presentCall !== undefined) definition.presentCall = args => delegate.presentCall?.(args)
  if (initial.presentResult !== undefined) definition.presentResult = (args, result) => delegate.presentResult?.(args, result)
  return {
    definition,
    updateDelegate(next: ToolDefinition): void { delegate = next },
  }
}

interface TargetState {
  wrapper?: { definition: ToolDefinition; updateDelegate: (next: ToolDefinition) => void }
  unregister?: () => void
}

interface AgentState {
  readonly agent: Agent
  readonly targets: Map<TargetToolName, TargetState>
  disposed: boolean
}

/**
 * The per-agent supervisor: mounts the shadowing wrappers, reconciles them when
 * the toolset or preset changes, and tears them down on agent disposal or when
 * the feature is switched off. Registration goes through each agent's own
 * context, so the wrapper shadows the global tool for that session only.
 */
class SandboxEscalationSupervisor {
  private readonly states = new Map<Agent, AgentState>()
  private readonly disposers: Array<() => void> = []
  /** Depth guard: a reconcile's own register/unregister emit `tools/change`; ignore those. */
  private reconciling = 0
  /** Count of `tools/change` emissions this supervisor caused, to skip its own echoes. */
  private selfChanges = 0
  private pending = false

  constructor(private readonly ctx: Context, private readonly aclRepairer?: WindowsSandboxAclRepairer) {}

  start(): () => void {
    this.disposers.push(this.ctx.on('agent/created', ({ agent }) => { this.install(agent) }))
    this.disposers.push(this.ctx.on('agent/disposed', ({ agent }) => { this.remove(agent) }))
    this.disposers.push(this.ctx.on('agent-preset/selected', (sessionId) => {
      const agent = this.ctx.get('agents')?.get(sessionId)
      if (agent !== undefined) this.reconcileAgent(agent)
    }))
    this.disposers.push(this.ctx.on('tools/change', () => {
      if (this.selfChanges > 0) { this.selfChanges -= 1; return }
      if (this.reconciling > 0) { this.pending = true; return }
      this.reconcileAll()
    }))
    for (const agent of this.ctx.get('agents')?.list() ?? []) this.install(agent)
    return () => {
      for (const dispose of this.disposers.splice(0).reverse()) {
        try { dispose() } catch { /* listener teardown never blocks disposal */ }
      }
      for (const agent of [...this.states.keys()]) this.remove(agent)
    }
  }

  private install(agent: Agent): void {
    if (this.states.has(agent)) return
    const state: AgentState = { agent, targets: new Map(TARGET_TOOLS.map(name => [name, {}])), disposed: false }
    this.states.set(agent, state)
    this.coordinate(() => this.reconcileState(state))
  }

  private remove(agent: Agent): void {
    const state = this.states.get(agent)
    if (state === undefined) return
    this.states.delete(agent)
    state.disposed = true
    this.coordinate(() => {
      for (const target of state.targets.values()) this.detach(target)
    })
  }

  private reconcileAgent(agent: Agent): void {
    const state = this.states.get(agent)
    if (state !== undefined) this.coordinate(() => this.reconcileState(state))
  }

  private reconcileAll(): void {
    this.coordinate(() => {
      for (const state of this.states.values()) this.reconcileState(state)
    })
  }

  private reconcileState(state: AgentState): void {
    if (state.disposed) return
    for (const [name, target] of state.targets) {
      try {
        this.reconcileTarget(state.agent, name, target)
      } catch (error) {
        this.ctx.logger.warn(`ypuddin-dsh-tools: sandbox-escalation-fix could not wrap "${name}": ${String(error)}`)
      }
    }
  }

  private reconcileTarget(agent: Agent, name: TargetToolName, target: TargetState): void {
    // Detach first so `tools.get` returns the real global tool, not our shadow.
    this.detach(target)
    const delegate = this.ctx.get('tools')?.get(name, agent)
    if (delegate === undefined || !this.carriesEscalation(delegate)) return
    const wrapper = target.wrapper ?? createWrapper(this.ctx, agent, delegate, this.aclRepairer)
    wrapper.updateDelegate(delegate)
    target.wrapper = wrapper
    // Register in the agent's scope (shadowing that agent's tool) but on this
    // fix's own fiber, which injects `tools` so the topology proxy resolves.
    const registrar = agent.ctx.extend({ fiber: this.ctx.fiber })
    target.unregister = this.mutateTools(() => registrar.tools.register(wrapper.definition))
  }

  /** Only wrap a tool that actually advertises the escalation pair — else there is nothing to project. */
  private carriesEscalation(definition: ToolDefinition): boolean {
    const properties = asRecord((definition.parameters as Record<string, unknown>).properties)
    return properties !== undefined && properties[SANDBOX_PERMISSIONS] !== undefined && properties[JUSTIFICATION] !== undefined
  }

  private detach(target: TargetState): void {
    if (target.unregister === undefined) return
    const unregister = target.unregister
    target.unregister = undefined
    this.mutateTools(unregister)
  }

  /** Run a reconcile with reentrancy protection; a change that arrives mid-reconcile reconciles once after. */
  private coordinate(action: () => void): void {
    this.reconciling += 1
    try {
      action()
    } finally {
      this.reconciling -= 1
      if (this.reconciling === 0 && this.pending) {
        this.pending = false
        this.reconcileAll()
      }
    }
  }

  /** Mark that the next `tools/change` is our own registration echo, so the handler skips it. */
  private mutateTools<T>(action: () => T): T {
    const before = this.selfChanges
    this.selfChanges += 1
    try { return action() }
    finally {
      // A rejected scoped registration (or a no-op disposer) emits no tools/change.
      if (this.selfChanges > before) this.selfChanges = before
    }
  }
}

/**
 * Install the sandbox-escalation fix, gated live on a feature flag. The
 * supervisor runs on a `ctx.inject` sub-context that injects the sandbox and
 * tool services: registering a per-agent shadow needs `tools` on the fiber's
 * own inject list (the topology proxy fails otherwise), and injecting here — not
 * on the whole plugin — keeps remote access working in a composition that has
 * no tool/sandbox stack (the callback simply never runs there).
 * @param ctx - the plugin context.
 * @param isEnabled - reads the current feature-flag value.
 * @param onSettingsChange - registers a callback fired whenever the flag may have changed.
 * @returns the disposer that tears the fix down.
 */
export function installSandboxEscalationFix(
  ctx: Context,
  isEnabled: () => boolean,
  onSettingsChange: (callback: () => void) => () => void,
  windowsAclDeps?: WindowsAclRepairDeps,
): () => void {
  const repairer = new WindowsSandboxAclRepairer(ctx, windowsAclDeps)
  let confineHook: (() => void) | undefined
  const syncConfine = (): void => {
    const want = isEnabled()
    if (want && confineHook === undefined) confineHook = attachWindowsSandboxConfineRepair(ctx, repairer)
    else if (!want && confineHook !== undefined) {
      confineHook()
      confineHook = undefined
      repairer.clear()
    }
  }
  const unwatchConfine = onSettingsChange(syncConfine)
  syncConfine()
  const fiber = ctx.inject(['tools', 'agents', 'sandboxPolicy', 'approval'], (fixCtx) => {
    let supervisor: (() => void) | undefined
    const sync = (): void => {
      const want = isEnabled()
      if (want && supervisor === undefined) supervisor = new SandboxEscalationSupervisor(fixCtx, repairer).start()
      else if (!want && supervisor !== undefined) { supervisor(); supervisor = undefined }
    }
    fixCtx.effect(() => {
      const unwatch = onSettingsChange(sync)
      sync()
      return () => { unwatch(); supervisor?.(); supervisor = undefined }
    }, 'sandbox-escalation-fix.gate')
  })
  return () => {
    unwatchConfine()
    confineHook?.()
    confineHook = undefined
    repairer.clear()
    void (fiber as { dispose?: () => unknown }).dispose?.()
  }
}
