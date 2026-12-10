import { randomUUID } from 'node:crypto'
import { link, open, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { prepareRenderComparison, MAX_RENDER_BYTES } from './render-compare.ts'
import type { SettingsScope } from './settings-compat.ts'
import type { ToolsSettings } from './settings.ts'

/** Only publish a generated name in the writable session's local workspace. */
async function savePreview(ctx: Context, exec: ToolRunContext, bytes: Buffer): Promise<string> {
  const session = exec.agent?.session
  const policy = session?.header.cwd === undefined ? undefined : ctx.get('sandboxPolicy')?.resolve({ session })
  if (policy === undefined || (policy.mode !== 'workspace-write' && policy.mode !== 'danger-full-access')) {
    throw new Error('当前会话没有可写工作区；未生成对照图。')
  }
  if (!isAbsolute(policy.workspaceRoot)) throw new Error('只支持保存到本机工作区。')
  const target = await ctx.fs.resolve(policy.workspaceRoot, { signal: exec.signal })
  const processPath = ctx.fs.processPath(target)
  const mapped = ctx.fs.processPathFromHostPath(processPath)
  if (!isAbsolute(processPath) || mapped === undefined || relative(processPath, mapped) !== '') {
    throw new Error('只支持保存到本机工作区。')
  }
  const root = await realpath(processPath)
  if (relative(root, processPath) !== '') throw new Error('工作区路径已变更；请重新比对。')
  const output = join(root, `render-compare-${randomUUID()}.png`)
  const staging = `${output}.tmp`
  exec.signal.throwIfAborted()
  const file = await open(staging, 'wx', 0o600)
  try {
    try { await file.writeFile(bytes, { signal: exec.signal }) }
    finally { await file.close() }
    exec.signal.throwIfAborted()
    await link(staging, output)
    return output
  } finally {
    await unlink(staging).catch(() => undefined)
  }
}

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
    description: '在本地检查 PNG 渲染结果，默认只返回文字数据。需要目视确认时设置 preview=true，保存一张变化区对照图，只返回路径，不把图片传给模型。迭代渲染时，需要检查空白、图层是否改变、变化区域或透明边界时，优先用此工具代替反复 read_image。需要判断画风或物体含义时仍用 read_image。',
    parameters: {
      image_path: { type: 'string', required: true, description: '当前 PNG 的工作区路径。' },
      reference_path: { type: 'string', description: '可选的同尺寸参考 PNG；省略则只检查当前图的尺寸和透明边界。' },
      preview: { type: 'boolean', description: '是否将有变化的区域保存为一张 PNG（左旧右新）。默认不写文件；不传给模型。' },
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
      const { report, preview } = prepareRenderComparison(current, reference, args.threshold, args.preview === true)
      if (args.preview !== true) return { report: JSON.stringify(report) }
      if (preview === undefined) {
        return { report: JSON.stringify({ ...report, preview: null, previewNote: '无可比对的变化区，未生成对照图。' }) }
      }
      try {
        const path = await savePreview(ctx, exec, preview.bytes)
        return { report: JSON.stringify({ ...report, preview: { path, crop: preview.crop, width: preview.width, height: preview.height, order: '左旧右新' } }) }
      } catch (error) {
        exec.signal.throwIfAborted()
        const previewNote = error instanceof Error && error.message.endsWith('。') ? error.message : '无法将对照图写入工作区。'
        return { report: JSON.stringify({ ...report, preview: null, previewNote }) }
      }
    },
    presentCall(args) { return { card: 'generic', title: '渲染图文字对比', kind: args.preview === true ? 'edit' : 'read' } },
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
