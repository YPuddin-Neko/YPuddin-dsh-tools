/**
 * 粘贴超长文字自动转 .txt 附件。
 *
 * 为什么值得做:DSH 给模型的**文件附件从不带内容**,只有一行句柄——
 * `[File "x.txt" (N bytes, sha256:…): verbatim read-only copy saved at "/path".
 * Read that path with your file tools when its contents are needed…]`
 * (`@deepseek-ai/dsh-llm` 的 `fileHandleText`)。而粘贴进输入框的文字是 `text`
 * 部分,原封不动进上下文。于是同一段两万字:直接粘 = 立刻吃掉上下文,转成附件
 * = 一行句柄,agent 需要时用文件工具自己去读、还能分块读。
 *
 * 怎么接:不碰原生代码,只在 **document 捕获阶段**拦 paste——原生的粘贴处理挂在
 * Lexical 编辑器上(`PASTE_COMMAND`,冒泡阶段),捕获阶段先到,`stopImmediatePropagation`
 * 就能让它完全不知道这次粘贴。合成的 File 塞进 composer 那个隐藏的
 * `<input type="file" multiple>`(原生没有 accept 限制)再派发 change,后面
 * 完全走原生通路:onPickFiles → intakeFiles → 后台 Worker 上传 → 附件芯片。
 * 所以上传/校验/取消/失败提示全是原生的,插件不重复实现。
 *
 * 安全垫:只有**确认拿到了那个 input**才 preventDefault,否则原样放过——宁可不
 * 转,也不能把用户粘的东西吞掉。
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/paste-file
 */

import type { RemoteAccessStore } from './store.ts'

/** 阈值下界:再低就会把正常的多行粘贴也变成附件。 */
const MIN_CHARS = 500
/** 默认阈值(字符):约等于千把个 token,超过就不值得直接灌上下文了。 */
const DEFAULT_CHARS = 4000

/** 文件名里的时间戳:`20260908-143012`,本地时区,好认也好排序。 */
function stamp(): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${String(now.getFullYear())}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
    + `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** composer 那个隐藏的文件选择器(原生 onPickFiles 的来源);子代理会话里它是 disabled。 */
function pickerOf(card: Element): HTMLInputElement | undefined {
  const input = card.querySelector<HTMLInputElement>('input[type="file"]')
  if (input === null || input.disabled) return undefined
  return input
}

/**
 * 装上粘贴转附件。
 * @param store - 读开关与阈值的设置 store。
 * @returns 卸载器。
 */
export function installPasteToFile(store: RemoteAccessStore): () => void {
  let on = false
  let threshold = DEFAULT_CHARS

  const onPaste = (event: ClipboardEvent): void => {
    if (!on) return
    const data = event.clipboardData
    if (data === null) return
    // 剪贴板里带文件时交给原生(图文混贴、截图粘贴都走它自己那套限额与提示)。
    if (Array.from(data.items).some(item => item.kind === 'file')) return
    const text = data.getData('text/plain')
    if (text.length < threshold) return
    const target = event.target
    const card = target instanceof Node
      ? (target instanceof Element ? target : target.parentElement)?.closest('[data-composer-card]')
      : null
    if (card === null || card === undefined) return
    const picker = pickerOf(card)
    if (picker === undefined) return
    const transfer = new DataTransfer()
    transfer.items.add(new File([text], `pasted-${stamp()}.txt`, { type: 'text/plain' }))
    // 到这一步才拦:上面任一环节缺东西都已经原样放过了。
    event.preventDefault()
    event.stopImmediatePropagation()
    picker.files = transfer.files
    picker.dispatchEvent(new Event('change', { bubbles: true }))
    // 复用同一个 input 还要能再选同一个文件,原生 onPickFiles 自己会清 value。
  }

  const sync = (): void => {
    const value = store.getSnapshot().value
    on = value?.uiOptimize === true && value.optPasteFile !== false
    const chars = value?.pasteFileChars
    threshold = typeof chars === 'number' && chars >= MIN_CHARS ? chars : DEFAULT_CHARS
  }
  const unsubscribe = store.subscribe(sync)
  sync()
  document.addEventListener('paste', onPaste, true)
  return () => {
    unsubscribe()
    document.removeEventListener('paste', onPaste, true)
  }
}
