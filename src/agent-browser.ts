/**
 * The model-facing `browser` tool: lets an agent drive the SAME host headless
 * browser the workbench panel shows, so a human can watch the agent operate.
 *
 * One tool, dispatched by `action`, because the actions share one contract —
 * every call ends by returning a fresh page snapshot (address, numbered
 * interactive elements, readable text) so the model always sees the result of
 * what it just did. The numbered elements are the click/type targets: the
 * model reads `[3] button "Sign in"` from one call and replies
 * `action:"click", ref:3` on the next. Text is the workhorse for reading
 * content (source on GitHub, docs); `screenshot` returns the pixels for
 * looking at layout/UI, and rides an image block so a vision model sees it
 * (a text-only model gets a placeholder — the tool never fails over it).
 *
 * Gated on `workbenchEnabled`: the tool appears in the model's toolset only
 * while the workbench feature is on, and shares that feature's browser
 * instance and its de-headlessed fingerprint (so real sites don't captcha it).
 * @module @ypuddin-neko/ypuddin-dsh-tools/agent-browser
 */

import { Buffer } from 'node:buffer'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import type { ImageAttachmentRef, ImageMediaType } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { SettingsScope } from './settings-compat.ts'
import type { HeadlessBrowser, PageElement } from './browser-host.ts'
import type { ToolsSettings } from './settings.ts'

/** Structured outcome of one browser action (validated against the output schema). */
interface BrowserActionValue {
  action: string
  url: string
  title: string
  elements: PageElement[]
  text: string
  /** Human-readable note (an out-of-band condition worth telling the model). */
  note: string
  /** Present only when a screenshot was taken and stored. */
  image?: {
    attachmentId: string
    mediaType: ImageMediaType
    bytes: number
    width: number
    height: number
  }
}

/** Minimal structural face of the attachment store this tool needs. */
interface AttachmentsLike {
  saveImage(input: { data: Uint8Array; mediaType: ImageMediaType; name?: string }): Promise<ImageAttachmentRef>
}

const PAGE_ELEMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ref: { type: 'integer', required: true },
    tag: { type: 'string', required: true },
    role: { type: 'string', required: true },
    name: { type: 'string', required: true },
    value: { type: 'string', required: true },
  },
} as const

const IMAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], required: true },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
  },
} as const

/** Rebuild the durable attachment reference an image block carries. */
function imageRef(image: NonNullable<BrowserActionValue['image']>): ImageAttachmentRef {
  return {
    attachmentId: AttachmentId(image.attachmentId),
    mediaType: image.mediaType,
    bytes: image.bytes,
    width: image.width,
    height: image.height,
  }
}

/** One interactive element as the model reads it: `[3] button "Sign in" =«text»`. */
function elementLine(el: PageElement): string {
  const role = el.role.length > 0 ? ` ${el.role}` : ''
  const name = el.name.length > 0 ? ` "${el.name}"` : ''
  const value = el.value.length > 0 ? ` =«${el.value}»` : ''
  return `[${String(el.ref)}] ${el.tag}${role}${name}${value}`
}

/** Project one action outcome into the model-facing content (text, plus image on a screenshot). */
function renderAction(value: BrowserActionValue): ContentBlock[] {
  const parts = [`URL: ${value.url}`, `标题: ${value.title}`]
  if (value.note.length > 0) parts.push(`注意: ${value.note}`)
  parts.push('')
  parts.push(value.elements.length > 0
    ? `可交互元素(用 ref 编号点击/输入):\n${value.elements.map(elementLine).join('\n')}`
    : '可交互元素: (无)')
  parts.push('')
  parts.push(value.text.length > 0 ? `页面文本:\n${value.text}` : '页面文本: (空)')
  const blocks: ContentBlock[] = [{ type: 'text', text: parts.join('\n') }]
  if (value.image !== undefined) blocks.push({ type: 'image', attachment: imageRef(value.image) })
  return blocks
}

const DESCRIPTION = '驱动主机上的真实浏览器(无头运行,工作台面板可实时观看)访问网页、读取内容、查看 UI。'
  + '每次调用都会返回当前页的快照:网址、标题、带编号的可交互元素清单、以及页面可读文本。'
  + '用 action 选择动作:open 访问网址;snapshot 重新读取当前页;click 点击某个编号元素(ref);'
  + 'type 向某个编号元素输入文本(可 submit 回车);scroll 上下翻页;back/forward 前进后退;'
  + 'screenshot 截取当前视口图像(用于查看排版/UI,需要支持图片的模型才能看到图,否则只回文本)。'
  + '读取网页资料(如 GitHub 源码)优先看返回的「页面文本」;需要点按钮/填表单时,先从元素清单挑 ref 再 click/type。'

/**
 * Register the `browser` tool, gated live on `workbenchEnabled`, sharing the
 * workbench's browser instance so the agent and the human see the same tabs.
 * @param ctx - plugin context (injects `tools`; reads optional `attachments`).
 * @param scope - toolbox settings scope (the gate).
 * @param browser - the workbench's headless browser engine.
 * @returns disposer tearing down the injection and any live registration.
 */
export function installAgentBrowserTool(
  ctx: Context,
  scope: SettingsScope<ToolsSettings>,
  browser: HeadlessBrowser,
): () => void {
  const tabs = new Map<string, string>()
  const queues = new Map<string, Promise<unknown>>()
  let lifetime = new AbortController()
  const ensureTab = async (owner: string, signal: AbortSignal): Promise<string> => {
    const live = await browser.tabs()
    signal.throwIfAborted()
    let tab = tabs.get(owner)
    if (tab !== undefined && !live.some(t => t.id === tab)) { tabs.delete(owner); tab = undefined }
    if (tab === undefined) {
      const created = await browser.newTab()
      tab = created.id
      tabs.set(owner, tab)
    }
    signal.throwIfAborted()
    await browser.setTabViewport(tab, 1280, 720)
    signal.throwIfAborted()
    return tab
  }

  const definition = defineTool({
    name: 'browser',
    description: DESCRIPTION,
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['open', 'snapshot', 'click', 'type', 'scroll', 'back', 'forward', 'screenshot'],
        description: '要执行的动作。',
      },
      url: { type: 'string', description: 'action=open 时要访问的网址(带或不带 http(s):// 均可)。' },
      ref: { type: 'integer', description: 'action=click/type 时的目标元素编号,来自上一次返回的元素清单。' },
      text: { type: 'string', description: 'action=type 时要输入的文本。' },
      submit: { type: 'boolean', description: 'action=type 时,输入后是否回车提交(默认否)。' },
      direction: { type: 'string', enum: ['up', 'down'], description: 'action=scroll 时的方向(默认 down)。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true },
          url: { type: 'string', required: true },
          title: { type: 'string', required: true },
          elements: { type: 'array', required: true, items: PAGE_ELEMENT_SCHEMA },
          text: { type: 'string', required: true },
          note: { type: 'string', required: true },
          image: IMAGE_SCHEMA,
        },
      },
      render: (_args, value) => renderAction(value),
    },
    timeoutMs: 60_000,
    async execute(args, exec) {
      const owner = exec.agent?.id
      if (typeof owner !== 'string' || owner.length === 0) throw new Error('浏览器操作缺少会话身份')
      const signal = AbortSignal.any([exec.signal, lifetime.signal])
      const check = (): void => {
        signal.throwIfAborted()
        if (!scope.get().workbenchEnabled || scope.get().agentBrowserEnabled === false) throw new Error('浏览器工具已关闭')
      }
      const run = async (): Promise<BrowserActionValue> => browser.withSignal(signal, async () => {
        check()
        const settle = (ms: number): Promise<void> => delay(ms, undefined, { signal })
        const tab = await ensureTab(owner, signal)
        const note = ''
        // Tell the panel which tab the agent is operating, so it can follow along.
        browser.notifyAgentActivity({ tabId: tab, action: args.action })

        switch (args.action) {
          case 'open': {
            const raw = (args.url ?? '').trim()
            if (raw.length === 0) throw new Error('open 需要 url 参数')
            const url = /^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`
            if (!['http:', 'https:'].includes(new URL(url).protocol)) throw new Error('浏览器工具仅支持 http/https')
            await browser.navigate(tab, url)
            await settle(1200)
            break
          }
          case 'snapshot':
            break
          case 'click': {
            if (typeof args.ref !== 'number') throw new Error('click 需要 ref 参数(元素编号)')
            const center = await browser.refCenter(tab, args.ref)
            if (center === undefined) throw new Error(`找不到编号 ${String(args.ref)} 的元素(页面可能已变化,请先 snapshot 重新获取编号)`)
            check()
            browser.notifyAgentActivity({ tabId: tab, action: 'click', x: center.x, y: center.y })
            await browser.click(tab, center.x, center.y, false)
            await settle(900)
            break
          }
          case 'type': {
            if (typeof args.ref !== 'number') throw new Error('type 需要 ref 参数(元素编号)')
            if (typeof args.text !== 'string') throw new Error('type 需要 text 参数')
            const center = await browser.refCenter(tab, args.ref)
            if (center === undefined) throw new Error(`找不到编号 ${String(args.ref)} 的元素(请先 snapshot 重新获取编号)`)
            check()
            browser.notifyAgentActivity({ tabId: tab, action: 'type', x: center.x, y: center.y })
            await browser.click(tab, center.x, center.y, false)
            check()
            await browser.typeText(tab, args.text)
            if (args.submit === true) { check(); await browser.key(tab, 'Enter'); await settle(1200) } else await settle(300)
            break
          }
          case 'scroll':
            await browser.scroll(tab, 400, 300, 0, args.direction === 'up' ? -700 : 700)
            await settle(400)
            break
          case 'back':
            await browser.history(tab, 'back')
            await settle(1000)
            break
          case 'forward':
            await browser.history(tab, 'forward')
            await settle(1000)
            break
          case 'screenshot':
            break
          default:
            throw new Error(`未知 action: ${String(args.action)}`)
        }

        check()
        const snap = await browser.snapshotPage(tab)
        const value: BrowserActionValue = {
          action: args.action,
          url: snap.url,
          title: snap.title,
          elements: snap.elements,
          text: snap.text,
          note,
        }

        if (args.action === 'screenshot') {
          const attachments = ctx.get('attachments') as AttachmentsLike | undefined
          if (attachments === undefined) {
            value.note = '截图不可用:未挂载附件服务。已返回页面文本快照。'
          } else {
            const frame = await browser.frame(tab)
            check()
            const ref = await attachments.saveImage({
              data: Buffer.from(frame.data, 'base64'),
              mediaType: 'image/jpeg',
              name: 'browser-screenshot.jpg',
            })
            value.image = {
              attachmentId: ref.attachmentId,
              mediaType: ref.mediaType,
              bytes: ref.bytes,
              width: ref.width,
              height: ref.height,
            }
          }
        }

        check()
        return value
      })
      const previous = queues.get(owner) ?? Promise.resolve()
      const task = previous.catch(() => undefined).then(run)
      queues.set(owner, task)
      try { return await task } finally { if (queues.get(owner) === task) queues.delete(owner) }
    },
    presentCall(args) {
      const detail = args.action === 'open' && typeof args.url === 'string' ? ` ${args.url}` : ''
      return { card: 'generic', title: `浏览器 ${args.action}${detail}`, kind: 'read' }
    },
  })

  const fiber = ctx.inject(['tools'], (toolCtx) => {
    toolCtx.effect(() => {
      let off: (() => void) | undefined
      const sync = (): void => {
        const s = scope.get()
        // Gated under the workbench feature AND its own switch (default on).
        const want = s.workbenchEnabled === true && s.agentBrowserEnabled !== false
        if (want && off === undefined) off = toolCtx.tools.register(definition)
        else if (!want && off !== undefined) { lifetime.abort(); lifetime = new AbortController(); off(); off = undefined }
      }
      const unwatch = scope.watch(() => { sync() })
      sync()
      return () => { unwatch(); off?.() }
    }, 'ypuddin-dsh-tools: agent browser tool')
  })

  return () => { lifetime.abort(); void (fiber as { dispose?: () => unknown }).dispose?.() }
}
