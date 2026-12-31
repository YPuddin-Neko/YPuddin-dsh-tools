import { toolResultOf } from './session-result.ts'
/**
 * 文件工作台 — the host half of the right-side file panel: a session-scoped
 * file API over the current conversation's workspace. The browser half names
 * only the SESSION (same contract as the git route); this handler resolves the
 * workspace directory authoritatively from the session header, and every
 * operation is then confined to that directory.
 *
 * Study credit: the feature is the trimmed core of omdsh-dev/DSH-better-sidebar
 * (MIT) — explorer tree, text editing, image preview — rebuilt small for this
 * toolbox: no terminal, no embedded browser, no office/PDF viewers, no service
 * registry. Its containment and atomicity rules are kept:
 *
 *  - Relative paths are validated segment-wise (absolute forms, empty
 *    segments, `.` and `..` refused), joined under the workspace root, and
 *    double-checked with a normalized prefix test. Containment is lexical —
 *    a symlinked directory inside the workspace can point outside; the panel
 *    serves the workspace's owner (local/allowlisted tier), matching
 *    better-sidebar's trust model.
 *  - Writes stream to a uniquely named temp sibling and rename into place, so
 *    an aborted save never leaves a torn file.
 *  - Reads are size-capped and typed: UTF-8 text, base64 image preview, or a
 *    refusal for binaries/oversize — the route never streams unbounded bytes.
 *  - Deleting a directory requires the explicit `recursive` flag (the UI asks
 *    first); deleting a symlink removes the link itself, never its target.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/workbench
 */

import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, mkdir, readdir, readFile, rename, rm, stat, lstat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, extname, join, relative, isAbsolute, resolve, sep } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope } from './settings-compat.ts'
// Activates the webServer Context merge (route registration).
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ToolsSettings } from './settings.ts'
import { resolveSessionCwd } from './git.ts'
import { HeadlessBrowser, detectBrowsers } from './browser-host.ts'
import { handleBrowserEvents } from './browser-events.ts'
import { installAgentBrowserTool } from './agent-browser.ts'
import { readJobOutput } from './job-output.ts'
import { readBody, denied, respondJson } from './manage-shared.ts'

/** Web route the file panel talks to. */
export const WORKBENCH_ROUTE_PATH = '/ypuddin/workbench'

/** Row cap of one listed level (extra rows flag `truncated`). */
const MAX_LIST_ENTRIES = 500
/** Largest text file the editor opens / saves. */
const MAX_TEXT_BYTES = 1024 * 1024
/** Largest image the preview inlines (base64 data URL). */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
/** Largest upload (decoded bytes). */
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
/** Largest download (streamed raw). */
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024
/** Request body cap for this route: a base64 upload of {@link MAX_UPLOAD_BYTES} plus JSON overhead. */
const MAX_WORKBENCH_BODY_BYTES = 30 * 1024 * 1024

/** Name search bounds: breadth-first, shallow-first, time- and volume-capped. */
const SEARCH_MAX_DEPTH = 8
const SEARCH_MAX_VISITED = 20_000
const SEARCH_MAX_RESULTS = 100
const SEARCH_TIME_BUDGET_MS = 2_000
/** Directories a name search never descends into (dependency/VCS noise). */
const SEARCH_SKIP_DIRS = new Set(['.git', 'node_modules', '.pnpm'])

/** Image extensions the panel previews inline. */
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.avif': 'image/avif',
}

/** Extensions the GET serve route types beyond images (everything else is octet-stream). */
const SERVE_MIME: Record<string, string> = {
  ...IMAGE_MIME,
  '.pdf': 'application/pdf',
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v', '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.ogg': 'audio/ogg',
}

/** Content-search bounds (over the same walk as the name search). */
const GREP_MAX_FILE_BYTES = 512 * 1024
const GREP_MAX_FILES = 1_500
const GREP_MAX_RESULTS = 200
const GREP_MAX_PER_FILE = 20
const GREP_TIME_BUDGET_MS = 3_000

/** One explorer row. */
export interface WorkbenchEntry {
  name: string
  /** Directory rows expand; symlink rows describe the TARGET's kind. */
  dir: boolean
  /** POSIX-hidden (dot-prefixed), rendered dimmed. */
  hidden: boolean
  symlink: boolean
  /** Symlink whose target is missing or unreadable. */
  broken: boolean
  /** File byte size (absent on directories and broken links). */
  size?: number
  /** Modification time, unix ms (absent when stat failed). */
  mtime?: number
}

/** One name-search hit. */
export interface WorkbenchHit {
  /** Workspace-relative path. */
  rel: string
  dir: boolean
}

/**
 * Whether `target` lies under `base` (or equals it), tolerant of separator
 * style (better-sidebar's `isWithin`, case-folded on Windows).
 */
export function isWithinRoot(base: string, target: string): boolean {
  const norm = (value: string): string => value.replace(/[\\/]+/g, '/').replace(/\/$/, '')
  let b = norm(base)
  let t = norm(target)
  if (process.platform === 'win32') { b = b.toLowerCase(); t = t.toLowerCase() }
  return t === b || t.startsWith(`${b}/`)
}

/**
 * Resolve one browser-supplied workspace-relative path to an absolute path
 * under `root`, or throw. `''` and `'.'` name the root itself.
 * @param root - the session workspace directory (absolute).
 * @param rel - the relative path from the request body.
 * @returns the validated absolute path.
 */
export function resolveRelPath(root: string, rel: unknown): string {
  if (typeof rel !== 'string' || rel.length > 2048 || rel.includes('\0')) throw new Error('非法路径')
  if (rel === '' || rel === '.') return root
  const segments = rel.split(/[\\/]/)
  if (segments.some(part => part === '' || part === '.' || part === '..')) throw new Error('路径必须是工作区内的相对路径')
  const target = join(root, ...segments)
  if (!isWithinRoot(root, target)) throw new Error('路径越出工作区')
  return target
}

/**
 * List one directory level: dirs first, case-insensitive, capped. Every row is
 * stat'ed once (bounded concurrency) for size/mtime; the same stat resolves a
 * symlink's TARGET kind, and its failure marks the link broken.
 */
async function listLevel(path: string): Promise<{ entries: WorkbenchEntry[]; truncated: boolean }> {
  const dirents = await readdir(path, { withFileTypes: true })
  const rows: WorkbenchEntry[] = []
  let truncated = false
  for (const dirent of dirents) {
    if (rows.length >= MAX_LIST_ENTRIES) { truncated = true; break }
    rows.push({
      name: dirent.name,
      dir: dirent.isDirectory(),
      hidden: dirent.name.startsWith('.'),
      symlink: dirent.isSymbolicLink(),
      broken: false,
    })
  }
  for (let at = 0; at < rows.length; at += 64) {
    await Promise.all(rows.slice(at, at + 64).map(async (row) => {
      try {
        const info = await stat(join(path, row.name))
        row.dir = info.isDirectory()
        row.mtime = Math.round(info.mtimeMs)
        if (!row.dir) row.size = info.size
      } catch {
        if (row.symlink) { row.broken = true; row.dir = false }
      }
    }))
  }
  rows.sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })))
  return { entries: rows, truncated }
}

/** One content-search hit: a matching line, clipped. */
export interface WorkbenchGrepHit { rel: string; line: number; text: string }

/**
 * Content search: the same bounded walk as the name search, reading each
 * candidate file (UTF-8, size-capped, NUL-bearing binaries skipped) and
 * scanning lines case-insensitively.
 */
async function searchContent(root: string, query: string): Promise<{ results: WorkbenchGrepHit[]; truncated: boolean }> {
  const needle = query.toLowerCase()
  const results: WorkbenchGrepHit[] = []
  const queue: string[] = ['']
  const deadline = Date.now() + GREP_TIME_BUDGET_MS
  let scanned = 0
  let truncated = false
  while (queue.length > 0) {
    const rel = queue.shift() as string
    if (Date.now() > deadline) { truncated = true; break }
    let dirents
    try {
      dirents = await readdir(rel === '' ? root : join(root, rel), { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of dirents) {
      const childRel = rel === '' ? dirent.name : `${rel}/${dirent.name}`
      if (dirent.isDirectory() && !dirent.isSymbolicLink()) {
        if (!SEARCH_SKIP_DIRS.has(dirent.name) && childRel.split('/').length < SEARCH_MAX_DEPTH) queue.push(childRel)
        continue
      }
      if (!dirent.isFile()) continue
      if (scanned >= GREP_MAX_FILES || Date.now() > deadline) { truncated = true; break }
      scanned++
      let bytes
      try {
        const info = await stat(join(root, childRel))
        if (info.size > GREP_MAX_FILE_BYTES) continue
        bytes = await readFile(join(root, childRel))
      } catch {
        continue
      }
      if (bytes.subarray(0, 8192).includes(0)) continue
      const lines = bytes.toString('utf8').split('\n')
      let inFile = 0
      for (let at = 0; at < lines.length; at++) {
        if (!lines[at].toLowerCase().includes(needle)) continue
        results.push({ rel: childRel, line: at + 1, text: lines[at].trim().slice(0, 160) })
        if (++inFile >= GREP_MAX_PER_FILE) break
        if (results.length >= GREP_MAX_RESULTS) return { results, truncated: true }
      }
    }
  }
  return { results, truncated }
}

/**
 * On-demand client chunks: heavyweight pure-JS libraries served straight from
 * this plugin's own node_modules at runtime (production dependencies resolved through
 * the installed tree), so they never bloat the main client bundle — the
 * better-sidebar lazy-chunk approach. Resolution is lazy and cached; a missing
 * package answers 404 with a readable reason instead of crashing the route.
 */
const CHUNKS: Record<string, string> = { mermaid: 'mermaid/dist/mermaid.min.js' }
const chunkPaths = new Map<string, string | undefined>()
const requireFromHere = createRequire(import.meta.url)

function chunkPath(name: string): string | undefined {
  if (!chunkPaths.has(name)) {
    const spec = CHUNKS[name]
    if (spec === undefined) {
      chunkPaths.set(name, undefined)
    } else {
      try {
        chunkPaths.set(name, requireFromHere.resolve(spec))
      } catch {
        chunkPaths.set(name, undefined)
      }
    }
  }
  return chunkPaths.get(name)
}

/** Serve one chunk (immutable per plugin version — cacheable for a day). */
async function handleChunk(name: string, res: ServerResponse): Promise<void> {
  const path = chunkPath(name)
  if (path === undefined) { respondJson(res, 404, { error: `chunk ${name} 不可用(插件依赖未安装)` }); return }
  const info = await stat(path)
  res.writeHead(200, {
    'content-type': 'text/javascript; charset=utf-8',
    'content-length': info.size,
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, max-age=86400',
  })
  const stream = createReadStream(path)
  stream.on('error', () => { res.destroy() })
  stream.pipe(res)
}

/**
 * Extract a CSP `frame-ancestors` source list, or undefined when absent/empty.
 * (Adapted from omdsh-dev/DSH-better-sidebar, MIT.)
 */
export function extractFrameAncestors(csp: string | null): string[] | undefined {
  if (csp === null) return undefined
  for (const directive of csp.split(';')) {
    const parts = directive.trim().split(/\s+/)
    if (parts[0] === 'frame-ancestors') {
      const sources = parts.slice(1).filter(source => source.length > 0)
      return sources.length === 0 ? undefined : sources
    }
  }
  return undefined
}

/**
 * Decide whether a site's iframe-refusal headers forbid embedding here.
 * X-Frame-Options `deny`/`sameorigin` always forbid; a `frame-ancestors`
 * list forbids unless it is exactly `*` (our origin is never in a specific
 * allow list). These are the same signals the browser itself enforces.
 */
export function forbidsEmbedding(xFrameOptions: string | undefined, frameAncestors: string[] | undefined): boolean {
  if (xFrameOptions !== undefined) {
    const value = xFrameOptions.toLowerCase()
    if (value.includes('deny') || value.includes('sameorigin')) return true
  }
  if (frameAncestors !== undefined) return !(frameAncestors.length === 1 && frameAncestors[0] === '*')
  return false
}

/**
 * Probe a URL's iframe-refusal headers so the browser tab can show a reason
 * panel instead of a blank frame. HEAD (falling back to GET on 405/501),
 * http(s) only, non-loopback only, hard timeout, behind the same trust gate.
 */
async function probeEmbeddable(url: string): Promise<{ reachable: boolean; forbidden?: boolean; status?: number; finalUrl?: string }> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('非法网址')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('仅支持 http/https')
  const host = parsed.hostname
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost')) {
    throw new Error('不探测本机地址')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, 8000)
  try {
    let response = await fetch(parsed, { method: 'HEAD', redirect: 'follow', signal: controller.signal })
    if (response.status === 405 || response.status === 501) {
      response = await fetch(parsed, { method: 'GET', redirect: 'follow', signal: controller.signal })
    }
    const forbidden = forbidsEmbedding(
      response.headers.get('x-frame-options') ?? undefined,
      extractFrameAncestors(response.headers.get('content-security-policy')),
    )
    return { reachable: true, forbidden, status: response.status, finalUrl: response.url }
  } catch {
    // DNS / TLS / timeout — nothing to judge; the client keeps a plain iframe.
    return { reachable: false }
  } finally {
    clearTimeout(timer)
  }
}

/** Largest proxied document (a very large HTML page is still bounded). */
const MAX_PROXY_BYTES = 12 * 1024 * 1024
/** Proxy fetch deadline. */
const PROXY_TIMEOUT_MS = 15_000

/**
 * SSRF guard for the reverse proxy: refuse loopback and literal private /
 * link-local / unique-local IPs so the "browser" cannot be turned into an
 * internal port scanner. A hostname that is a DOMAIN is allowed (the route
 * already sits behind the local/allowlisted trust tier — the same audience
 * that can open a shell); only obvious internal *literals* are blocked. Not a
 * DNS-rebinding defense (Node fetch hides the resolved address), which the
 * trust tier makes an acceptable residual, matching the browser tab's own
 * loopback refusal.
 */
// (real-browser engine lives in ./browser-host.ts; imported at the top)

function isBlockedProxyHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '0.0.0.0') return true
  if (host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (v4 !== null) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    if (a === 127 || a === 10 || a === 0) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 169 && b === 254) return true // link-local + cloud metadata (169.254.169.254)
  }
  return false
}

/** HTML-escape a URL for safe interpolation into an attribute. */
function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * The in-frame runtime injected into every proxied page. A `<base>` makes the
 * page's own relative resources resolve to the REAL origin (the browser loads
 * CSS/JS/images/fonts straight from the site — those carry no X-Frame-Options,
 * so they render). This script keeps SAME-SITE navigation inside the proxy:
 * plain link clicks and GET form submits are rewritten to the proxy endpoint
 * (the frame's real document origin stays ours, so `location` is relative to
 * us, while `document.baseURI` is the real page — the URL math below relies on
 * exactly that split). Cross-page JS fetch/XHR to the real origin still fails
 * CORS — server-rendered pages (docs, wikis, news, search results) work; heavy
 * single-page apps may not, which is the documented trade-off.
 * @param proxyPath - the proxy endpoint path (`/ypuddin/workbench?op=proxy&url=`).
 */
function proxyRuntime(proxyPath: string): string {
  return `<script>(function(){
  var P=${JSON.stringify(proxyPath)};
  function wrap(u){try{return P+encodeURIComponent(new URL(u,document.baseURI).href);}catch(e){return u;}}
  function nav(u){try{var a=new URL(u,document.baseURI);if(a.protocol!=='http:'&&a.protocol!=='https:')return false;location.href=wrap(a.href);return true;}catch(e){return false;}}
  document.addEventListener('click',function(e){
    if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    var n=e.target;while(n&&n.nodeName!=='A')n=n.parentNode;
    if(!n)return;var h=n.getAttribute('href');
    if(!h||h.charAt(0)==='#'||h.lastIndexOf('javascript:',0)===0)return;
    var t=n.getAttribute('target');if(t&&t!=='_self')return;
    if(nav(h))e.preventDefault();
  },true);
  document.addEventListener('submit',function(e){
    var f=e.target;if(!f||(f.method||'get').toLowerCase()!=='get'||!f.action)return;
    try{var u=new URL(f.action,document.baseURI);
      for(var i=0;i<f.elements.length;i++){var el=f.elements[i];if(el.name&&!el.disabled)u.searchParams.set(el.name,el.value);}
      e.preventDefault();location.href=wrap(u.href);}catch(_){}
  },true);
})();</script>`
}

/**
 * Reverse-proxy one page so the iframe can display sites that refuse framing.
 * The iframe loads THIS same-origin endpoint (no X-Frame-Options of ours), the
 * host fetches the target HTML, strips any framing/CSP `<meta>` and injects a
 * `<base href>` + the {@link proxyRuntime}. Only `text/html` is proxied — any
 * other content type redirects the frame to the real URL (a direct download /
 * media file has no framing constraint). SSRF-guarded, size- and time-bounded,
 * and it never forwards the site's Set-Cookie into our origin.
 */
async function handleProxy(rawUrl: string, res: ServerResponse): Promise<void> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    respondJson(res, 400, { error: '非法网址' })
    return
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') { respondJson(res, 400, { error: '仅支持 http/https' }); return }
  if (isBlockedProxyHost(parsed.hostname)) { respondJson(res, 403, { error: '拒绝代理本机 / 内网地址' }); return }
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, PROXY_TIMEOUT_MS)
  try {
    const upstream = await fetch(parsed, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        // A real desktop UA + Accept so sites serve their normal HTML, not a
        // bot/upgrade page. No cookies flow either way.
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    })
    const type = upstream.headers.get('content-type') ?? ''
    const finalUrl = upstream.url.length > 0 ? upstream.url : parsed.href
    if (isBlockedProxyHost(new URL(finalUrl).hostname)) { respondJson(res, 403, { error: '重定向到了内网地址' }); return }
    if (!type.toLowerCase().includes('text/html')) {
      // Not a page — hand the frame the real URL (a file download / media has
      // no framing constraint, and streaming arbitrary bytes is out of scope).
      res.writeHead(302, { location: finalUrl })
      res.end()
      return
    }
    const buf = Buffer.from(await upstream.arrayBuffer())
    if (buf.length > MAX_PROXY_BYTES) { respondJson(res, 413, { error: '页面过大,无法代理' }); return }
    let html = buf.toString('utf8')
    // Drop any in-document framing/CSP directives the site set via <meta>.
    html = html.replace(/<meta[^>]+http-equiv=["']?(content-security-policy|x-frame-options)["']?[^>]*>/gi, '')
    const inject = `<base href="${escapeAttr(finalUrl)}">${proxyRuntime(`${WORKBENCH_ROUTE_PATH}?op=proxy&url=`)}`
    // Inject right after <head> (or <html>, or at the very top as a fallback).
    if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, match => match + inject)
    else if (/<html[^>]*>/i.test(html)) html = html.replace(/<html[^>]*>/i, match => match + inject)
    else html = inject + html
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy': 'sandbox allow-scripts',
      'x-content-type-options': 'nosniff',
    })
    res.end(html)
  } catch {
    res.writeHead(502, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><meta charset="utf-8"><body style="font:14px system-ui;padding:24px;color:#e5534b">无法加载该网页(超时或网络错误)。</body>')
  } finally {
    clearTimeout(timer)
  }
}

/**
 * GET serve: raw file bytes for iframe/video/audio/img consumers that cannot
 * send PUT bodies. Same trust gate and path validation as every PUT op; HTML
 * and SVG answers carry a sandboxing CSP so served documents run in an opaque,
 * no-same-origin context; Range requests stream 206 slices (video seeking).
 */
async function handleServe(ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const sessionId = url.searchParams.get('sessionId') ?? ''
  const rel = url.searchParams.get('rel') ?? ''
  if (sessionId.length === 0 || sessionId.length > 200) { respondJson(res, 400, { error: 'sessionId 缺失' }); return }
  const root = await resolveSessionCwd(ctx, sessionId)
  if (root === undefined) { respondJson(res, 404, { error: '会话没有工作区' }); return }
  if (url.searchParams.has('expectedRoot') && url.searchParams.get('expectedRoot') !== root) throw new Error('会话工作目录已变化，请重新打开文件')
  const path = resolveRelPath(root, rel)
  if (path === root) { respondJson(res, 400, { error: '缺少文件路径' }); return }
  const info = await stat(path)
  if (info.isDirectory()) { respondJson(res, 400, { error: '目标是目录' }); return }
  if (info.size > MAX_DOWNLOAD_BYTES) { respondJson(res, 400, { error: '文件超过上限' }); return }
  const ext = extname(path).toLowerCase()
  const mime = SERVE_MIME[ext] ?? 'application/octet-stream'
  const headers: Record<string, string | number> = {
    'content-type': mime,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'accept-ranges': 'bytes',
  }
  if (ext === '.html' || ext === '.htm' || ext === '.svg') {
    headers['content-security-policy'] = 'sandbox allow-scripts'
  }
  const range = typeof req.headers.range === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.range) : null
  let start = 0
  let end = info.size - 1
  let status = 200
  if (range !== null && (range[1].length > 0 || range[2].length > 0)) {
    if (range[1].length > 0) {
      start = Number(range[1])
      if (range[2].length > 0) end = Math.min(Number(range[2]), info.size - 1)
    } else {
      // Suffix form bytes=-N: the final N bytes.
      start = Math.max(0, info.size - Number(range[2]))
    }
    if (start > end || start >= info.size) {
      res.writeHead(416, { 'content-range': `bytes */${String(info.size)}` })
      res.end()
      return
    }
    status = 206
    headers['content-range'] = `bytes ${String(start)}-${String(end)}/${String(info.size)}`
  }
  headers['content-length'] = end - start + 1
  res.writeHead(status, headers)
  const stream = createReadStream(path, { start, end })
  stream.on('error', () => { res.destroy() })
  stream.pipe(res)
}

/**
 * Breadth-first name search under the workspace root: shallow hits first,
 * `.git`/`node_modules` and symlinked directories never entered, bounded by
 * depth, visit count, result count, and wall-clock.
 */
async function searchNames(root: string, query: string): Promise<{ results: WorkbenchHit[]; truncated: boolean }> {
  const needle = query.toLowerCase()
  const results: WorkbenchHit[] = []
  const queue: string[] = ['']
  const deadline = Date.now() + SEARCH_TIME_BUDGET_MS
  let visited = 0
  let truncated = false
  while (queue.length > 0) {
    const rel = queue.shift() as string
    if (Date.now() > deadline || visited >= SEARCH_MAX_VISITED) { truncated = true; break }
    let dirents
    try {
      dirents = await readdir(rel === '' ? root : join(root, rel), { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of dirents) {
      visited++
      const childRel = rel === '' ? dirent.name : `${rel}/${dirent.name}`
      const isDir = dirent.isDirectory() && !dirent.isSymbolicLink()
      if (dirent.name.toLowerCase().includes(needle)) {
        results.push({ rel: childRel, dir: isDir })
        if (results.length >= SEARCH_MAX_RESULTS) return { results, truncated: true }
      }
      if (isDir && !SEARCH_SKIP_DIRS.has(dirent.name)
        && childRel.split('/').length < SEARCH_MAX_DEPTH) queue.push(childRel)
    }
  }
  return { results, truncated }
}

/**
 * Read one file for the panel: inline text (UTF-8, size-capped), an image
 * data URL, or a typed refusal (`binary` / `too-large`) with the size.
 */
async function readEntry(path: string): Promise<
  { kind: 'text'; content: string; size: number }
  | { kind: 'image'; dataUrl: string; size: number }
  | { kind: 'binary' | 'too-large'; size: number }
> {
  const info = await stat(path)
  if (info.isDirectory()) throw new Error('目标是目录')
  const mime = IMAGE_MIME[extname(path).toLowerCase()]
  if (mime !== undefined) {
    if (info.size > MAX_IMAGE_BYTES) return { kind: 'too-large', size: info.size }
    const bytes = await readFile(path)
    return { kind: 'image', dataUrl: `data:${mime};base64,${bytes.toString('base64')}`, size: info.size }
  }
  if (info.size > MAX_TEXT_BYTES) return { kind: 'too-large', size: info.size }
  const bytes = await readFile(path)
  // Text = strictly valid UTF-8 with no NULs — anything the textarea could
  // not round-trip byte-identically on save is refused as binary. (A NUL
  // probe alone misses ~46% of small random binaries.)
  try {
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (content.includes('\0')) return { kind: 'binary', size: info.size }
    return { kind: 'text', content, size: info.size }
  } catch {
    return { kind: 'binary', size: info.size }
  }
}

/** Atomic write: a unique temp sibling receives the bytes, then renames over the target. */
async function writeBytes(path: string, bytes: Buffer, createMode: number): Promise<{ size: number }> {
  const before = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (before?.isSymbolicLink()) throw new Error('不能覆盖符号链接，请打开目标文件后保存')
  if (before !== undefined && !before.isFile()) throw new Error('目标不是普通文件')
  const tmp = join(dirname(path), `.${basename(path)}.yp-save-${randomUUID()}.tmp`)
  try {
    await writeFile(tmp, bytes, { flag: 'wx', mode: before === undefined ? createMode : 0o600 })
    if (before !== undefined) await chmod(tmp, before.mode & 0o777)
    const current = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (current?.isSymbolicLink() || current?.ino !== before?.ino || current?.dev !== before?.dev
      || current?.mtimeMs !== before?.mtimeMs || current?.mode !== before?.mode) {
      throw new Error('保存期间文件已被修改，请重新读取后保存')
    }
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw err
  }
  return { size: bytes.length }
}

/** Atomic editor save (UTF-8, size-capped). */
async function writeEntry(path: string, content: string): Promise<{ size: number }> {
  const bytes = Buffer.from(content, 'utf8')
  if (bytes.length > MAX_TEXT_BYTES) throw new Error(`文件超过 ${String(MAX_TEXT_BYTES / 1024)}KB 上限`)
  return writeBytes(path, bytes, 0o644)
}

// ---------- 产物 (session deliverables) ----------

/** One produced file: absolute path, workspace-relative when inside it. */
interface DeliverableItem {
  path: string
  /** Path relative to the session workspace, or null when outside it. */
  rel: string | null
  /** How many mutations touched this path across the session. */
  count: number
  /** Event seq of the latest mutation (recency order). */
  lastSeq: number
  /** Epoch ms of the latest mutation, when the event carried a time. */
  lastTime: number | null
  /** Whether the file still exists on disk right now. */
  exists: boolean
}

/**
 * 读一个会话的事件序列:活会话走内存(`snapshotEvents` —— 0.1.6 的句柄化会话不再
 * 暴露 `.events`;它在 core 里标了 deprecated 但"既有调用暂不迁移",仍是活内存的唯一
 * 读口),冷会话走持久化重放(`readSession`)。
 */
export async function sessionEvents(ctx: Context, sessionId: string): Promise<readonly unknown[]> {
  try {
    const attached = (ctx.get('sessions') as { get(id: string): { snapshotEvents?: () => readonly unknown[]; events?: unknown } | undefined } | undefined)?.get(sessionId)
    const live = attached?.snapshotEvents?.() ?? attached?.events
    if (Array.isArray(live)) return live
  } catch { /* unknown ids may throw in some stores */ }
  const query = ctx.get('sessionQuery') as { readSession(id: string): Promise<{ events?: unknown }> } | undefined
  try {
    const snapshot = await query?.readSession(sessionId)
    return Array.isArray(snapshot?.events) ? snapshot.events : []
  } catch { /* purged/foreign session: nothing to read */ }
  return []
}

/** Structural face of one registered tool's presenters (dsh-tools). */
interface ToolPresentersFace {
  presentCall?: (args: unknown) => unknown
  presentResult?: (args: unknown, result: { content: unknown; isError: boolean; meta?: unknown }) => unknown
}

/**
 * The registry scope tool presenters resolve in — mirroring the api proxy's
 * own rule: a live agent is that scope itself (its chain passes through its
 * preset), a cold session uses its preset's standing key, and anything
 * unresolvable falls back to the global layer (presenters are pure display;
 * a miss degrades to "no view", never to an error).
 */
async function presenterScope(ctx: Context, sessionId: string, agentPreset: unknown): Promise<{ key: unknown } & AsyncDisposable> {
  const empty = (key?: unknown) => ({ key, [Symbol.asyncDispose]: async () => {} })
  try {
    const live = (ctx.get('agents') as { get(id: string): unknown } | undefined)?.get(sessionId)
    if (live !== undefined) return empty(live)
  } catch { /* cold session */ }
  const presets = ctx.get('agentPresets') as { acquireScope(id?: string): Promise<{ key: unknown } & AsyncDisposable> } | undefined
  if (presets === undefined) return empty()
  try { return await presets.acquireScope(typeof agentPreset === 'string' ? agentPreset : undefined) }
  catch { return empty() }
}

/** Paths a mutation view reports — DSH's own deliverables vocabulary: a diff
 * card, or a generic card whose kind is `edit`. Every other card produced
 * nothing to open (reads look, deletes remove, terminals run). Call views
 * carry `locations`; result views (DiffResultView) carry only `diffs`, so
 * both lists are read. */
function viewLocations(view: unknown): string[] {
  if (view === null || typeof view !== 'object') return []
  const v = view as { card?: unknown; kind?: unknown; locations?: unknown; diffs?: unknown }
  const isMutation = v.card === 'diff' || (v.card === 'generic' && v.kind === 'edit')
  if (!isMutation) return []
  const paths: string[] = []
  const collect = (list: unknown): void => {
    if (!Array.isArray(list)) return
    for (const entry of list as { path?: unknown }[]) {
      if (entry !== null && typeof entry === 'object' && typeof entry.path === 'string') paths.push(entry.path)
    }
  }
  collect(v.locations)
  collect(v.diffs)
  return paths
}

export function workspaceRelativeFile(root: string, path: string): string | null {
  const rel = relative(root, path)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  return rel.split(sep).join('/')
}

/**
 * List every file the session's tool calls produced, by replaying the
 * session's own event log through DSH's presenter registry (`ctx.tools`) —
 * the SAME derivation the conversation's per-turn「产物」footer uses, so any
 * mutation tool that declares its writes (fs write/edit, str_replace_editor,
 * future ones) joins without this plugin naming it. Errored results are
 * skipped; presenters resolve in the global registry layer (preset-scoped
 * custom tools simply do not count). Events come from the live session when
 * attached, else from cold persistence.
 */
export async function listDeliverables(ctx: Context, sessionId: string, root: string): Promise<{ items: DeliverableItem[] }> {
  const events = await sessionEvents(ctx, sessionId)
  let agentPreset: unknown
  try {
    const attached = (ctx.get('sessions') as { get(id: string): { header?: { agentPreset?: unknown } } | undefined } | undefined)?.get(sessionId)
    agentPreset = attached?.header?.agentPreset
  } catch { /* unknown ids may throw in some stores */ }
  if (agentPreset === undefined) {
    const query = ctx.get('sessionQuery') as { readSession(id: string): Promise<{ session?: { agentPreset?: unknown } }> } | undefined
    try {
      const snapshot = await query?.readSession(sessionId)
      agentPreset = snapshot?.session?.agentPreset
    } catch { /* purged/foreign session: default scope below */ }
  }
  if (events.length === 0) return { items: [] }
  const tools = ctx.get('tools') as { get(name: string, scope?: unknown): ToolPresentersFace | undefined } | undefined
  if (tools === undefined) return { items: [] }
  // Presenters live in the scope chain (a preset registers its tools into its
  // standing layer); resolving without the scope would miss every preset tool.
  await using presentation = await presenterScope(ctx, sessionId, agentPreset)
  const scope = presentation.key
  const calls = new Map<string, { name: string; args: unknown; directory: string }>()
  let remoteHost = false
  let directory = await resolveSessionCwd(ctx, sessionId, true) ?? root
  const byPath = new Map<string, { count: number; lastSeq: number; lastTime: number | null }>()
  for (const raw of events as { type?: unknown; seq?: unknown; time?: unknown; data?: unknown }[]) {
    if (raw === null || typeof raw !== 'object' || typeof raw.data !== 'object' || raw.data === null) continue
    if (raw.type === 'workspace-root/change') {
      const { cwd, host } = raw.data as { cwd?: unknown; host?: unknown }
      remoteHost = host !== undefined
      if (typeof cwd === 'string' && isAbsolute(cwd)) directory = cwd
      continue
    }
    if (raw.type === 'tool/call') {
      if (remoteHost) continue
      const data = raw.data as { callId?: unknown; name?: unknown; arguments?: unknown }
      if (typeof data.callId !== 'string' || typeof data.name !== 'string' || typeof data.arguments !== 'string') continue
      try {
        calls.set(data.callId, { name: data.name, args: JSON.parse(data.arguments), directory })
      } catch { /* unparseable stored arguments: this call presents nothing */ }
      continue
    }
    if (raw.type !== 'tool/result') continue
    const data = raw.data as { meta?: unknown }
    const block = toolResultOf(raw.data)
    if (block === undefined || block.isError) continue
    const callId = block.callId
    const call = calls.get(callId)
    if (call === undefined) continue
    const def = tools.get(call.name, scope)
    if (def === undefined) continue
    // Union of both presenters' paths: the pending call view carries
    // `locations`, the completed result view carries `diffs` (the client
    // merges the two into one node; here they are read separately).
    const paths = new Set<string>()
    try {
      for (const path of viewLocations(def.presentResult?.(call.args, { content: block.content, isError: false, ...data.meta === undefined ? {} : { meta: data.meta } }))) paths.add(path)
    } catch { /* a throwing presenter contributes nothing, same as the proxy's soft-fall */ }
    try {
      for (const path of viewLocations(def.presentCall?.(call.args))) paths.add(path)
    } catch { /* same soft-fall */ }
    for (const reported of paths) {
      // Native presenters preserve relative tool arguments. Resolve them in
      // this session's workspace just as the native file card does.
      const path = resolve(call.directory, reported)
      const seq = typeof raw.seq === 'number' ? raw.seq : 0
      const time = typeof raw.time === 'number' ? raw.time : null
      const entry = byPath.get(path)
      if (entry === undefined) byPath.set(path, { count: 1, lastSeq: seq, lastTime: time })
      else {
        entry.count += 1
        if (seq >= entry.lastSeq) { entry.lastSeq = seq; entry.lastTime = time }
      }
    }
  }
  const items: DeliverableItem[] = []
  for (const [path, entry] of byPath) {
    let exists = false
    try {
      await stat(path)
      exists = true
    } catch { /* deleted since */ }
    items.push({
      path,
      rel: workspaceRelativeFile(root, path),
      count: entry.count,
      lastSeq: entry.lastSeq,
      lastTime: entry.lastTime,
      exists,
    })
  }
  items.sort((a, b) => b.lastSeq - a.lastSeq)
  return { items: items.slice(0, MAX_LIST_ENTRIES) }
}

/**
 * Serve the workbench route. Every request is a PUT `{ op, sessionId, ... }`:
 * `list` (one tree level), `read`, `write`, `create` (file or directory),
 * `rename`, `remove`. The workspace directory is resolved host-side from the
 * session's own header — never from the browser. Local/allowlisted tiers only;
 * 404 while the feature is disabled.
 */
async function handleWorkbenchRoute(
  ctx: Context,
  req: IncomingMessage,
  res: ServerResponse,
  scope: SettingsScope<ToolsSettings>,
  browser: HeadlessBrowser,
): Promise<void> {
  if (scope.get().workbenchEnabled !== true) { respondJson(res, 404, { error: 'workbench disabled' }); return }
  if (denied(req)) { respondJson(res, 403, { error: 'forbidden' }); return }
  if (req.method === 'GET') {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.searchParams.get('op') === 'chunk') {
        await handleChunk(url.searchParams.get('name') ?? '', res)
        return
      }
      if (url.searchParams.get('op') === 'proxy') {
        await handleProxy(url.searchParams.get('url') ?? '', res)
        return
      }
      if (url.searchParams.get('op') === 'browserStream') {
        await handleBrowserStream(browser, url.searchParams.get('id') ?? '', req, res)
        return
      }
      if (url.searchParams.get('op') === 'agentStream') {
        handleAgentStream(browser, req, res)
        return
      }
      if (url.searchParams.get('op') === 'browserEvents') {
        await handleBrowserEvents(browser, url.searchParams.getAll('id'), req, res)
        return
      }
      await handleServe(ctx, req, res)
    } catch (err) {
      respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
    }
    return
  }
  if (req.method !== 'PUT') {
    res.writeHead(405, { allow: 'GET, PUT' })
    res.end()
    return
  }
  try {
    const body = JSON.parse(await readBody(req, MAX_WORKBENCH_BODY_BYTES)) as {
      op?: unknown; sessionId?: unknown; rel?: unknown; to?: unknown; content?: unknown; dir?: unknown
      recursive?: unknown; q?: unknown; mode?: unknown; dataB64?: unknown; overwrite?: unknown; url?: unknown; jobId?: unknown; callId?: unknown; expectedRoot?: unknown
    }
    // The real-browser ops drive the host's headless Chrome — no session or
    // workspace involved (the settings page calls detect/restart too), so they
    // dispatch before the sessionId gate. One `cmd` field keeps this small.
    if (body.op === 'browser') {
      respondJson(res, 200, await handleBrowserOp(browser, body as Record<string, unknown>))
      return
    }
    if (typeof body.sessionId !== 'string' || body.sessionId.length === 0 || body.sessionId.length > 200) {
      respondJson(res, 400, { error: 'sessionId 缺失' })
      return
    }
    if (body.op === 'jobOutput' && typeof body.jobId === 'string' && typeof body.callId === 'string') {
      respondJson(res, 200, await readJobOutput(ctx, body.sessionId, body.jobId, body.callId)); return
    }
    // The embed probe needs no workspace — answer it before resolving the cwd
    // so a session without one can still use the browser tab.
    if (body.op === 'probe' && typeof body.url === 'string') {
      respondJson(res, 200, await probeEmbeddable(body.url))
      return
    }
    const root = await resolveSessionCwd(ctx, body.sessionId)
    if (root === undefined) {
      // A session without a recorded cwd has no workspace to browse.
      respondJson(res, 200, { root: false })
      return
    }
    if (body.expectedRoot !== undefined && body.expectedRoot !== root) throw new Error('会话工作目录已变化，请重新打开文件')
    if (body.op === 'deliverables') {
      respondJson(res, 200, await listDeliverables(ctx, body.sessionId, root))
      return
    }
    if (body.op === 'list') {
      const path = resolveRelPath(root, body.rel ?? '')
      const level = await listLevel(path)
      // rootPath feeds the client's 复制绝对路径 action — the requester is the
      // workspace's owner behind the trust tiers, not an anonymous reader.
      respondJson(res, 200, { root: true, name: basename(root), rootPath: root, projectPath: await resolveSessionCwd(ctx, body.sessionId, true), ...level })
      return
    }
    if (body.op === 'read') {
      respondJson(res, 200, { ...await readEntry(resolveRelPath(root, body.rel)), rootPath: root })
      return
    }
    if (body.op === 'search' && typeof body.q === 'string') {
      const query = body.q.trim()
      if (query.length < 1 || query.length > 100) throw new Error('搜索词长度须在 1–100 字符')
      if (body.mode === 'content') {
        respondJson(res, 200, { mode: 'content', ...(await searchContent(root, query)) })
        return
      }
      respondJson(res, 200, await searchNames(root, query))
      return
    }
    if (body.op === 'download') {
      const path = resolveRelPath(root, body.rel)
      if (path === root) throw new Error('不能下载工作区根')
      const info = await stat(path)
      if (info.isDirectory()) throw new Error('目标是目录')
      if (info.size > MAX_DOWNLOAD_BYTES) throw new Error('文件超过下载上限')
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': info.size,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(basename(path))}`,
      })
      const stream = createReadStream(path)
      // Headers are gone once streaming starts — a disk failure mid-stream can
      // only sever the connection, which the browser reports as a failed download.
      stream.on('error', () => { res.destroy() })
      stream.pipe(res)
      return
    }
    if (body.op === 'upload' && typeof body.dataB64 === 'string') {
      const path = resolveRelPath(root, body.rel)
      if (path === root) throw new Error('缺少文件名')
      const bytes = Buffer.from(body.dataB64, 'base64')
      if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`文件超过 ${String(MAX_UPLOAD_BYTES / 1024 / 1024)}MB 上传上限`)
      if (body.overwrite !== true) {
        let exists = true
        try {
          await lstat(path)
        } catch {
          exists = false
        }
        if (exists) { respondJson(res, 409, { error: '目标已存在', exists: true }); return }
      }
      await mkdir(dirname(path), { recursive: true })
      respondJson(res, 200, { ok: true, ...(await writeBytes(path, bytes, 0o600)) })
      return
    }
    if (body.op === 'write' && typeof body.content === 'string') {
      const path = resolveRelPath(root, body.rel)
      if (path === root) throw new Error('不能写工作区根')
      respondJson(res, 200, { ok: true, ...(await writeEntry(path, body.content)) })
      return
    }
    if (body.op === 'create') {
      const path = resolveRelPath(root, body.rel)
      if (path === root) throw new Error('缺少名称')
      if (body.dir === true) await mkdir(path, { recursive: true })
      else await writeFile(path, '', { flag: 'wx', mode: 0o644 })
      respondJson(res, 200, { ok: true })
      return
    }
    if (body.op === 'rename') {
      const from = resolveRelPath(root, body.rel)
      const to = resolveRelPath(root, body.to)
      if (from === root || to === root) throw new Error('不能重命名工作区根')
      let exists = true
      try {
        await lstat(to)
      } catch {
        exists = false
      }
      if (exists) throw new Error('目标名称已存在')
      await rename(from, to)
      respondJson(res, 200, { ok: true })
      return
    }
    if (body.op === 'remove') {
      const path = resolveRelPath(root, body.rel)
      if (path === root) throw new Error('不能删除工作区根')
      // lstat, never stat: a symlink row deletes the LINK, not its target.
      const info = await lstat(path)
      if (info.isDirectory() && body.recursive !== true) throw new Error('目录删除需要 recursive 确认')
      await rm(path, { recursive: info.isDirectory(), force: false })
      respondJson(res, 200, { ok: true })
      return
    }
    respondJson(res, 400, { error: 'unknown op' })
  } catch (err) {
    respondJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * The live view: one SSE stream per open panel, fed by the target's CDP
 * screencast — Chrome pushes a frame per visual change (typing echo, scroll,
 * animation) and nothing while idle, so interaction is as fast as the wire
 * instead of a poll tick. `nav` events carry url/title/history bits; `gone`
 * ends the stream when the tab closes. A 20s comment heartbeat keeps proxies
 * from reaping the idle connection.
 */
async function handleBrowserStream(browser: HeadlessBrowser, targetId: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (targetId.length === 0) { respondJson(res, 400, { error: '参数 id 缺失' }); return }
  // Headers must go out before the subscription: its initial nav/frame events
  // write immediately, and a bare res.write would lock in non-SSE defaults.
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  res.write(': stream open\n\n')
  let closed = false
  // Backpressure: when the socket buffer is full (slow consumer — remote
  // access, busy client), queuing every frame just replays the past with
  // ever-growing latency. Frames are droppable snapshots, so a choked stream
  // keeps only the LATEST frame and flushes it on drain; control events
  // (nav/fail/gone) are tiny and always written in order.
  let choked = false
  let chokedFrame: { kind: string; [key: string]: unknown } | undefined
  const push = (event: { kind: string; [key: string]: unknown }): void => {
    if (!res.write(`event: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`)) choked = true
    if (event.kind === 'gone') { closed = true; chokedFrame = undefined; res.end() }
  }
  res.on('drain', () => {
    choked = false
    if (closed || chokedFrame === undefined) return
    const frame = chokedFrame
    chokedFrame = undefined
    push(frame)
  })
  const send = (event: { kind: string; [key: string]: unknown }): void => {
    if (closed) return
    if (event.kind === 'frame' && choked) { chokedFrame = event; return }
    push(event)
  }
  let unsubscribe: (() => void) | undefined
  try {
    unsubscribe = await browser.subscribe(targetId, send)
  } catch (err) {
    // Launch/attach failure surfaces as a terminal event on the open stream.
    send({ kind: 'fail', error: err instanceof Error ? err.message : String(err) })
    send({ kind: 'gone' })
    return
  }
  const heartbeat = setInterval(() => { if (!closed) res.write(': hb\n\n') }, 20_000)
  req.on('close', () => {
    closed = true
    clearInterval(heartbeat)
    unsubscribe?.()
  })
}

/**
 * SSE stream of the global agent-activity channel: one `agent` event per
 * model-driven browser action, so the panel can follow the tab the agent is
 * operating and animate a cursor at the click point. Independent of the
 * per-tab screencast stream (that one is keyed by targetId).
 */
function handleAgentStream(browser: HeadlessBrowser, req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  res.write(': agent stream open\n\n')
  let closed = false
  const unsubscribe = browser.subscribeAgent((event) => {
    if (closed) return
    res.write(`event: agent\ndata: ${JSON.stringify(event)}\n\n`)
  })
  const heartbeat = setInterval(() => { if (!closed) res.write(': hb\n\n') }, 20_000)
  req.on('close', () => {
    closed = true
    clearInterval(heartbeat)
    unsubscribe()
  })
}

/**
 * Dispatch one real-browser op. Numbers arrive as JSON numbers; anything
 * missing or mistyped throws into the route's uniform 400.
 */
async function handleBrowserOp(browser: HeadlessBrowser, body: Record<string, unknown>): Promise<object> {
  const cmd = body.cmd
  const id = typeof body.id === 'string' ? body.id : ''
  const num = (key: string): number => {
    const value = body[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`参数 ${key} 缺失`)
    return value
  }
  if (cmd === 'detect') {
    return { browsers: detectBrowsers() }
  }
  if (cmd === 'restart') {
    browser.restart()
    return { ok: true }
  }
  if (cmd === 'viewport') {
    await browser.setViewport(num('width'), num('height'))
    return { ok: true }
  }
  if (cmd === 'tabs') return { tabs: await browser.tabs() }
  if (cmd === 'new') {
    const url = typeof body.url === 'string' ? body.url : undefined
    return { tab: await browser.newTab(url) }
  }
  if (id.length === 0) throw new Error('参数 id 缺失')
  if (cmd === 'close') { await browser.closeTab(id); return { ok: true } }
  if (cmd === 'nav' && typeof body.url === 'string') { await browser.navigate(id, body.url); return { ok: true } }
  if (cmd === 'back') { await browser.history(id, 'back'); return { ok: true } }
  if (cmd === 'forward') { await browser.history(id, 'forward'); return { ok: true } }
  if (cmd === 'reload') { await browser.reload(id); return { ok: true } }
  if (cmd === 'frame') return await browser.frame(id)
  if (cmd === 'click') { await browser.click(id, num('x'), num('y'), body.double === true); return { ok: true } }
  if (cmd === 'down') { await browser.mouseDown(id, num('x'), num('y'), typeof body.clickCount === 'number' ? body.clickCount : 1); return { ok: true } }
  if (cmd === 'move') { await browser.mouseMove(id, num('x'), num('y')); return { ok: true } }
  if (cmd === 'hover') return { ok: true, cursor: await browser.hoverAt(id, num('x'), num('y')) }
  if (cmd === 'up') { await browser.mouseUp(id, num('x'), num('y'), typeof body.clickCount === 'number' ? body.clickCount : 1); return { ok: true } }
  if (cmd === 'scroll') { await browser.scroll(id, num('x'), num('y'), num('dx'), num('dy')); return { ok: true } }
  if (cmd === 'type' && typeof body.text === 'string') { await browser.typeText(id, body.text); return { ok: true } }
  if (cmd === 'key' && typeof body.key === 'string') { await browser.key(id, body.key); return { ok: true } }
  throw new Error('未知浏览器操作')
}

/**
 * Register the workbench route. Mounted inside a `ctx.effect`, whose disposer
 * this returns (it also kills the headless browser the route may have
 * launched).
 * @param ctx - plugin context carrying webServer.
 * @param scope - the toolbox settings scope (workbenchEnabled gate).
 * @returns the route registration disposer.
 */
export function installWorkbench(ctx: Context, scope: SettingsScope<ToolsSettings>, browser: HeadlessBrowser): () => void {
  const unregister = ctx.webServer.register({
    kind: 'exact',
    path: WORKBENCH_ROUTE_PATH,
    handler: (req, res) => handleWorkbenchRoute(ctx, req, res, scope, browser),
  })
  // The agent `browser` tool drives this same headless browser, so the human
  // watching the panel and the model operating it share one set of tabs.
  const disposeTool = installAgentBrowserTool(ctx, scope, browser)
  return () => {
    disposeTool()
    unregister()
  }
}
