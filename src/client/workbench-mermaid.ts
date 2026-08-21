/**
 * 文件工作台 · Mermaid — on-demand diagram rendering for the markdown preview.
 * The ~3.5MB mermaid library never enters the main client bundle: the first
 * preview containing a mermaid fence injects one script tag pointing at the
 * plugin's chunk route (`?op=chunk&name=mermaid`, served from the plugin's own
 * node_modules at runtime), then every `.yp-md-mermaid` block upgrades from
 * source text to an SVG.
 *
 * Defense in depth (the better-sidebar recipe): `securityLevel: 'strict'`,
 * `htmlLabels: false` (labels as real SVG text — foreignObject is removed by
 * the sanitizer below, so HTML labels would otherwise vanish), and a second
 * pass over the produced SVG stripping script/foreignObject elements, `on*`
 * handlers, and `javascript:` hrefs. A block that fails to render keeps its
 * source text with the parse error in its tooltip.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-mermaid
 */

const WORKBENCH_ROUTE = '/ypuddin/workbench'

/** The subset of the mermaid global this module drives. */
interface MermaidLike {
  initialize(config: object): void
  render(id: string, source: string): Promise<{ svg: string }>
}

let loader: Promise<MermaidLike | undefined> | undefined
let seq = 0

/** Whether the panel background is dark (drives the mermaid theme choice). */
function darkBackground(): boolean {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--dsw-alias-bg-layer-1').trim()
  const hex = /^#([0-9a-fA-F]{6})/.exec(raw)
  if (hex !== null) {
    const n = parseInt(hex[1], 16)
    return (((n >> 16) & 255) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 < 128
  }
  const rgb = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(raw)
  if (rgb !== null) {
    return (Number(rgb[1]) * 299 + Number(rgb[2]) * 587 + Number(rgb[3]) * 114) / 1000 < 128
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

/** Load and initialize mermaid once; undefined when the chunk is unavailable. */
function ensureMermaid(): Promise<MermaidLike | undefined> {
  loader ??= new Promise((resolve) => {
    const script = document.createElement('script')
    script.src = `${WORKBENCH_ROUTE}?op=chunk&name=mermaid`
    script.onload = () => {
      const mermaid = (window as { mermaid?: MermaidLike }).mermaid
      if (mermaid === undefined) { resolve(undefined); return }
      try {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: darkBackground() ? 'dark' : 'default',
          flowchart: { htmlLabels: false },
          htmlLabels: false,
        })
        resolve(mermaid)
      } catch {
        resolve(undefined)
      }
    }
    script.onerror = () => { resolve(undefined) }
    document.head.appendChild(script)
  })
  return loader
}

/** Strip active content from a rendered SVG before it enters the preview DOM. */
export function sanitizeSvg(svg: string): string {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const root = doc.documentElement
  for (const bad of Array.from(root.querySelectorAll('script, foreignObject'))) bad.remove()
  const walk = (el: Element): void => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on')
        || ((name === 'href' || name === 'xlink:href') && attr.value.trim().toLowerCase().startsWith('javascript:'))) {
        el.removeAttribute(attr.name)
      }
    }
    for (const child of Array.from(el.children)) walk(child)
  }
  walk(root)
  return new XMLSerializer().serializeToString(root)
}

/**
 * Upgrade every `.yp-md-mermaid` block under `host` from source text to a
 * sanitized SVG. Safe to call repeatedly (rendered blocks are skipped); a
 * failing block keeps its source with the error in the tooltip.
 * @param host - the markdown preview container.
 */
export async function renderMermaidBlocks(host: HTMLElement): Promise<void> {
  const blocks = Array.from(host.querySelectorAll<HTMLElement>('.yp-md-mermaid'))
  if (blocks.length === 0) return
  const mermaid = await ensureMermaid()
  for (const block of blocks) {
    if (block.dataset.done === 'true') continue
    if (mermaid === undefined) {
      block.dataset.error = 'true'
      block.title = 'mermaid 库加载失败(检查插件依赖安装)'
      continue
    }
    const source = block.textContent ?? ''
    try {
      seq += 1
      const { svg } = await mermaid.render(`ypmm${String(seq)}`, source)
      if (!host.contains(block)) continue
      block.innerHTML = sanitizeSvg(svg)
      block.dataset.done = 'true'
    } catch (err) {
      block.dataset.error = 'true'
      block.title = `mermaid 解析失败:${err instanceof Error ? err.message : String(err)}`
    }
  }
}
