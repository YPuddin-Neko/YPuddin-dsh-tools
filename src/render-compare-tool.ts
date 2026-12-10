import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-working-directory'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { compareRenderPng, MAX_RENDER_BYTES } from './render-compare.ts'
import type { SettingsScope } from './settings-compat.ts'
import type { ToolsSettings } from './settings.ts'

export function createRenderCompareTool(ctx: Context, enabled: () => boolean) {
  const readPng = async (path: string, exec: ToolRunContext): Promise<Uint8Array> => {
    if (!path.trim()) throw new Error('请提供 PNG 文件路径。')
    const cwd = exec.agent === undefined ? undefined : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
    const target = await ctx.fs.resolve(path, { ...(cwd === undefined ? {} : { cwd }), signal: exec.signal })
    const info = await ctx.fs.stat(target, exec.signal)
    if (info?.type !== 'file') throw new Error('不是可读的普通文件。')
    return ctx.fs.readBytes(target, exec.signal, MAX_RENDER_BYTES)
  }
  return defineTool({
    name: 'compare_render_png',
    description: '在本地只读检测 PNG 渲染结果，返回文字数据，不把图片传给模型。迭代渲染时，需要检查空白、图层是否改变、变化区域或透明边界时，优先用此工具代替反复 read_image。需要判断画风或物体含义时仍用 read_image。',
    parameters: {
      image_path: { type: 'string', required: true, description: '当前 PNG 的工作区路径。' },
      reference_path: { type: 'string', description: '可选的同尺寸参考 PNG；省略则只检查当前图的尺寸和透明边界。' },
      threshold: { type: 'integer', description: '每通道差异阈值(0–255)，默认 8；0 为严格比较。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { report: { type: 'string', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: value.report }],
    },
    timeoutMs: 15_000,
    async execute(args, exec) {
      if (!enabled()) throw new Error('渲染图文字对比未启用。')
      const current = await readPng(args.image_path, exec)
      const reference = args.reference_path === undefined ? undefined : await readPng(args.reference_path, exec)
      exec.signal.throwIfAborted()
      return { report: JSON.stringify(compareRenderPng(current, reference, args.threshold)) }
    },
    presentCall() { return { card: 'generic', title: '渲染图文字对比', kind: 'read' } },
  })
}

export function installRenderCompareTool(ctx: Context, scope: SettingsScope<ToolsSettings>) {
  const fiber = ctx.inject(['tools', 'fs', 'workingDirectory'], (toolCtx) => {
    toolCtx.effect(() => {
      const enabled = () => scope.get().uiOptimize === true && scope.get().optRenderCompare === true
      const definition = createRenderCompareTool(toolCtx, enabled)
      let off: (() => void) | undefined
      const sync = () => {
        if (enabled()) off ??= toolCtx.tools.register(definition)
        else if (off) { off(); off = undefined }
      }
      const unwatch = scope.watch(sync)
      sync()
      return () => { unwatch(); off?.() }
    }, 'ypuddin-dsh-tools: render comparison')
  })
  return () => { void (fiber as { dispose?: () => unknown }).dispose?.() }
}
