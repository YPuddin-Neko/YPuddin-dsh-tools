import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { SettingsScope } from './settings-compat.ts'
import type { ToolsSettings } from './settings.ts'

export const WORKSPACE_GUIDANCE = `Use the session's workspace root, not the shell's current directory, as
the boundary for changes. Prefer project-relative paths. Keep all creates
(including mkdir), writes, edits, moves, deletes, and generated files inside
the workspace, including changes made by Shell, scripts, or delegated agents.
Check resolved paths and both ends of a move; absolute paths, parent paths,
and symlinks or junctions must not silently lead outside. Full Access changes
tool permissions, not task scope. Only make an outside change when the user
explicitly requests or approves that location and action. If the root is
unknown, resolve it before writing; if an outside write is necessary but
not approved, ask first or choose an in-workspace alternative.

For render regression checks, prefer compare_render_png when available
and start with its text metrics. Do not send render images or crops to
a model unless the user asks for visual inspection.`

/** Standard has no plugin-owned persona to edit; add one scoped guidance section. */
export function installWorkspaceGuidance(ctx: Context, scope: SettingsScope<ToolsSettings>) {
  const fiber = ctx.inject(['systemPrompt', 'agentPresets'], (child) => {
    child.effect(() => {
      let remove: (() => void) | undefined
      const sync = (): void => {
        if (scope.get().uiOptimize === true && scope.get().optWorkspaceGuidance !== false) {
          remove ??= child.systemPrompt.section({
            name: 'ypuddin:workspace-guidance',
            order: child.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 1,
            text: ({ agent }) => {
              if (!agent) return ''
              const preset = child.agentPresets.presetForSession(agent.session) ?? agent.session.header.agentPreset
              return preset === 'standard' ? WORKSPACE_GUIDANCE : ''
            },
          })
        } else if (remove) { remove(); remove = undefined }
      }
      const unwatch = scope.watch(sync)
      sync()
      return () => { unwatch(); remove?.() }
    }, 'ypuddin-dsh-tools: workspace guidance')
  })
  return () => { void (fiber as { dispose?: () => unknown }).dispose?.() }
}
