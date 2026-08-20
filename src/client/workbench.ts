/**
 * 文件工作台 — the browser half of the right-side file panel: a drawer handle
 * on the window's right edge opens a resizable dock showing the CURRENT
 * session's workspace, through the session-scoped `/ypuddin/workbench` route
 * (the browser names only the session; the host resolves the directory).
 *
 * Capabilities (the dependency-free core of DSH-better-sidebar):
 *  - lazy tree with per-row size, mtime tooltip, symlink/broken marks;
 *  - name search across the tree (host-side bounded walk);
 *  - text editor with line numbers, Tab indent, lightweight syntax
 *    highlighting (own regex tokenizer, no CodeMirror; big files fall back to
 *    plain), Cmd/Ctrl+S atomic save, dirty dot + leave guard;
 *  - markdown edit/preview toggle (escape-first renderer: everything is
 *    HTML-escaped before any markup of ours is applied, links restricted to
 *    http(s), images never fetched);
 *  - image preview; typed refusals for binaries/oversize;
 *  - upload (button + drag-drop onto the tree, conflict → confirm overwrite)
 *    and raw download for any file;
 *  - per-row ⋯/right-click menu: reference into the composer, copy relative /
 *    absolute path, download, rename, move (rename with a path), delete with
 *    in-menu confirm.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench
 */

import type { RemoteAccessStore } from './store.ts'

/** Route the panel talks to (PUT ops, session-scoped). */
const WORKBENCH_ROUTE = '/ypuddin/workbench'

/** The sessions handle the panel follows (same face the git bar reads). */
export interface WorkbenchSessionSource {
  get(): string | undefined
  subscribe(callback: () => void): () => void
}

interface WbEntry { name: string; dir: boolean; hidden: boolean; symlink: boolean; broken: boolean; size?: number; mtime?: number }
interface WbLevel { entries: WbEntry[]; truncated: boolean }
interface WbHit { rel: string; dir: boolean }
type WbRead =
  | { kind: 'text'; content: string; size: number }
  | { kind: 'image'; dataUrl: string; size: number }
  | { kind: 'binary' | 'too-large'; size: number }

const STYLE_ID = 'ypuddin-workbench-style'
const WIDTH_KEY = 'yp-wb-width'
const OPEN_KEY = 'yp-wb-open'
/** Above this many characters the editor skips highlighting (plain textarea). */
const HIGHLIGHT_MAX_CHARS = 200_000
/** Client-side mirror of the host's decoded upload cap. */
const UPLOAD_MAX_BYTES = 20 * 1024 * 1024

const CSS = `
.yp-wb-handle {
  position: fixed;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  z-index: 91;
  writing-mode: vertical-rl;
  letter-spacing: 2px;
  padding: 10px 4px;
  font-size: 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.2));
  border-right: none;
  border-radius: 8px 0 0 8px;
  background: var(--dsw-alias-bg-layer-2, #f5f6f7);
  color: var(--dsw-alias-label-secondary, #555);
  cursor: pointer;
  opacity: .75;
  transition: opacity .16s, background .16s;
}
.yp-wb-handle:hover { opacity: 1; background: var(--dsw-alias-bg-layer-3, #fff); }
.yp-wb {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 92;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-layer-2, #fff);
  border-left: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.2));
  box-shadow: -8px 0 28px rgba(0,0,0,.12);
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: 13px;
}
.yp-wb-resize {
  position: absolute;
  left: -3px;
  top: 0;
  bottom: 0;
  width: 7px;
  cursor: col-resize;
}
.yp-wb-head, .yp-wb-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  flex: none;
}
.yp-wb-head { padding-bottom: 4px; }
.yp-wb-toolbar { padding-top: 0; border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16)); }
.yp-wb-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.yp-wb-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.24));
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-3, #fff);
  color: var(--dsw-alias-label-secondary, #555);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  padding: 5px 8px;
  cursor: pointer;
  white-space: nowrap;
}
.yp-wb-btn:hover { color: var(--dsw-alias-label-primary, #1f2329); border-color: var(--dsw-alias-label-dimmed, #999); }
.yp-wb-btn:disabled { opacity: .5; cursor: default; }
.yp-wb-status {
  flex: none;
  margin: 0;
  padding: 5px 12px;
  font-size: 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16));
  word-break: break-all;
  color: var(--dsw-alias-label-tertiary, #888);
}
.yp-wb-status[data-kind="error"] { color: var(--dsw-alias-label-error, #d54941); }
.yp-wb-newrow {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16));
  flex: none;
}
.yp-wb-input {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.3));
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-3, #fff);
  color: var(--dsw-alias-label-primary, #1f2329);
  font: inherit;
  font-size: 12px;
}
.yp-wb-input:focus { outline: none; border-color: var(--dsw-alias-brand-primary, #3370ff); }
.yp-wb-search { flex: 1 1 90px; }
.yp-wb-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.yp-wb-tree { flex: 1; overflow: auto; padding: 4px 0 12px; }
.yp-wb-tree[data-drop="true"] { outline: 2px dashed var(--dsw-alias-brand-primary, #3370ff); outline-offset: -4px; }
.yp-wb-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 8px 0 0;
  height: 26px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}
.yp-wb-row:hover { background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.08)); }
.yp-wb-row[data-selected="true"] { background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.12)); }
.yp-wb-row[data-droptarget="true"] { background: var(--dsw-alias-bg-layer-3, rgba(51,112,255,.14)); }
.yp-wb-arrow { flex: none; width: 14px; text-align: center; font-size: 9px; color: var(--dsw-alias-label-dimmed, #999); }
.yp-wb-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.yp-wb-row[data-hidden="true"] .yp-wb-name { opacity: .55; }
.yp-wb-row[data-broken="true"] .yp-wb-name { color: var(--dsw-alias-label-error, #d54941); }
.yp-wb-row[data-dir="true"] .yp-wb-name { font-weight: 500; }
.yp-wb-sub { flex: none; font-size: 11px; color: var(--dsw-alias-label-dimmed, #999); overflow: hidden; text-overflow: ellipsis; max-width: 45%; }
.yp-wb-size { flex: none; font-size: 11px; color: var(--dsw-alias-label-dimmed, #999); }
.yp-wb-row:hover .yp-wb-size { display: none; }
.yp-wb-act {
  flex: none;
  display: none;
  appearance: none;
  border: none;
  background: none;
  padding: 2px 5px;
  font-size: 12px;
  line-height: 1;
  color: var(--dsw-alias-label-dimmed, #999);
  cursor: pointer;
  border-radius: 4px;
}
.yp-wb-row:hover .yp-wb-act { display: block; }
.yp-wb-act:hover { color: var(--dsw-alias-label-primary, #1f2329); background: var(--dsw-alias-border-l2, rgba(128,128,128,.2)); }
.yp-wb-empty { padding: 18px 14px; font-size: 12px; color: var(--dsw-alias-label-tertiary, #888); }
.yp-wb-menu {
  position: fixed;
  z-index: 96;
  min-width: 168px;
  padding: 5px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.2));
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: 0 8px 28px rgba(0,0,0,.18);
}
.yp-wb-menuitem {
  display: block;
  width: 100%;
  appearance: none;
  border: none;
  background: none;
  text-align: left;
  font: inherit;
  font-size: 12.5px;
  padding: 6px 9px;
  border-radius: 6px;
  color: var(--dsw-alias-label-primary, #1f2329);
  cursor: pointer;
  white-space: nowrap;
}
.yp-wb-menuitem:hover { background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.1)); }
.yp-wb-menuitem[data-danger="true"] { color: var(--dsw-alias-label-error, #d54941); }
.yp-wb-menuitem[data-armed="true"] { background: var(--dsw-alias-label-error, #d54941); color: #fff; }
.yp-wb-view { flex: 1; min-height: 0; display: none; flex-direction: column; }
.yp-wb[data-mode="view"] .yp-wb-tree { display: none; }
.yp-wb[data-mode="view"] .yp-wb-view { display: flex; }
.yp-wb-viewbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.16));
  flex: none;
}
.yp-wb-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: left;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #555);
}
.yp-wb-dirty { flex: none; color: var(--dsw-alias-brand-primary, #3370ff); font-size: 16px; line-height: 1; display: none; }
.yp-wb[data-dirty="true"] .yp-wb-dirty { display: block; }
.yp-wb-editwrap { flex: 1; min-height: 0; display: flex; }
.yp-wb-gutter {
  flex: none;
  margin: 0;
  padding: 10px 6px 10px 10px;
  overflow: hidden;
  text-align: right;
  user-select: none;
  color: var(--dsw-alias-label-dimmed, rgba(128,128,128,.55));
  background: var(--dsw-alias-bg-layer-2, #fff);
  border-right: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.12));
}
.yp-wb-edithost { position: relative; flex: 1; min-width: 0; }
.yp-wb-gutter, .yp-wb-editor, .yp-wb-backdrop {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.6;
  tab-size: 4;
}
.yp-wb-editor {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  resize: none;
  border: none;
  outline: none;
  margin: 0;
  padding: 10px 12px;
  background: transparent;
  color: var(--dsw-alias-label-primary, #1f2329);
  caret-color: var(--dsw-alias-label-primary, #1f2329);
  white-space: pre;
  overflow: auto;
}
.yp-wb-backdrop {
  position: absolute;
  inset: 0;
  margin: 0;
  padding: 10px 12px;
  overflow: hidden;
  pointer-events: none;
  white-space: pre;
  color: var(--dsw-alias-label-primary, #1f2329);
  background: var(--dsw-alias-bg-layer-2, #fff);
}
.yp-wb-edithost[data-hl="true"] .yp-wb-editor { color: transparent; }
.yp-wb-edithost[data-hl="false"] .yp-wb-backdrop { display: none; }
.yp-wb-edithost[data-hl="false"] .yp-wb-editor { background: var(--dsw-alias-bg-layer-2, #fff); }
.yp-wb-backdrop .tk-c { color: var(--dsw-alias-label-dimmed, #8a919e); font-style: italic; }
.yp-wb-backdrop .tk-s { color: #47a04b; }
.yp-wb-backdrop .tk-n { color: #bd7205; }
.yp-wb-backdrop .tk-k { color: #b45ecc; }
.yp-wb-backdrop .tk-t { color: #3d78e8; }
.yp-wb-imgwrap {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: auto;
  padding: 12px;
  background:
    repeating-conic-gradient(rgba(128,128,128,.12) 0% 25%, transparent 0% 50%) 0 0 / 18px 18px;
}
.yp-wb-imgwrap img { max-width: 100%; max-height: 100%; object-fit: contain; }
.yp-wb-note { flex: 1; padding: 20px 14px; font-size: 12px; color: var(--dsw-alias-label-tertiary, #888); }
.yp-wb-md { flex: 1; min-height: 0; overflow: auto; padding: 12px 16px; font-size: 13px; line-height: 1.7; }
.yp-wb-md h1, .yp-wb-md h2, .yp-wb-md h3, .yp-wb-md h4, .yp-wb-md h5, .yp-wb-md h6 { margin: 14px 0 6px; line-height: 1.4; }
.yp-wb-md h1 { font-size: 19px; } .yp-wb-md h2 { font-size: 17px; } .yp-wb-md h3 { font-size: 15px; }
.yp-wb-md h4, .yp-wb-md h5, .yp-wb-md h6 { font-size: 13.5px; }
.yp-wb-md p { margin: 6px 0; }
.yp-wb-md pre {
  margin: 8px 0;
  padding: 9px 11px;
  border-radius: 8px;
  overflow: auto;
  background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.08));
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
}
.yp-wb-md code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .92em; background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.1)); border-radius: 4px; padding: 1px 4px; }
.yp-wb-md pre code { background: none; padding: 0; }
.yp-wb-md blockquote { margin: 8px 0; padding: 2px 12px; border-left: 3px solid var(--dsw-alias-border-l2, rgba(128,128,128,.3)); color: var(--dsw-alias-label-secondary, #555); }
.yp-wb-md ul, .yp-wb-md ol { margin: 6px 0; padding-left: 22px; }
.yp-wb-md li { margin: 2px 0; }
.yp-wb-md hr { border: none; border-top: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.25)); margin: 12px 0; }
.yp-wb-md table { border-collapse: collapse; margin: 8px 0; font-size: 12.5px; }
.yp-wb-md th, .yp-wb-md td { border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.28)); padding: 4px 9px; }
.yp-wb-md th { background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.08)); }
.yp-wb-md a { color: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #3370ff); }
.yp-wb-md .yp-md-img { color: var(--dsw-alias-label-tertiary, #888); }
`

// ---------- data helpers ----------

/** PUT one op to the workbench route; throws the host's error message. */
async function wput<T>(body: object): Promise<T> {
  const res = await fetch(WORKBENCH_ROUTE, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const payload = await res.json().catch(() => undefined) as (T & { error?: string }) | undefined
  if (!res.ok) throw new Error(payload?.error ?? `HTTP ${String(res.status)}`)
  if (payload === undefined) throw new Error('响应解析失败')
  return payload
}

/** Join a workspace-relative directory and a child name. */
function joinRel(dir: string, name: string): string {
  return dir === '' ? name : `${dir}/${name}`
}

/** Parent of a workspace-relative path ('' at the root). */
function parentRel(rel: string): string {
  const at = rel.lastIndexOf('/')
  return at < 0 ? '' : rel.slice(0, at)
}

/** A creatable entry name: one path segment, no separators or traversal. */
function validName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && !/[\\/\0]/.test(name) && name !== '.' && name !== '..'
}

/** A workspace-relative path (for move targets): every segment a valid name. */
function validRelPath(rel: string): boolean {
  return rel.length > 0 && rel.length <= 2048 && rel.split('/').every(validName)
}

/** Human-readable byte size. */
function fmtSize(bytes: number | undefined): string {
  if (bytes === undefined) return ''
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} K`
  return `${(bytes / 1024 / 1024).toFixed(1)} M`
}

/** Local-time stamp for tooltips. */
function fmtTime(ms: number | undefined): string {
  if (ms === undefined) return ''
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Base64 of a picked file's bytes (chunked so large files don't overflow the call stack). */
async function fileToB64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer())
  let bin = ''
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return btoa(bin)
}

// ---------- syntax highlighting (regex tokenizer, no dependencies) ----------

/** HTML-escape (everything the renderer or highlighter emits passes through this first). */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>
  )[ch] ?? ch)
}

/** One tokenizer rule: sticky regex, token class ('' = plain, 'i' = identifier → keyword lookup), optional line-start anchor. */
interface TkRule { re: RegExp; cls: string; bol?: boolean }

interface LangDef { rules: TkRule[]; keywords?: Set<string> }

const R = (source: string, cls: string, bol?: boolean): TkRule => ({ re: new RegExp(source, 'y'), cls, ...(bol === true ? { bol: true } : {}) })
const kw = (words: string): Set<string> => new Set(words.split(' '))

/** Shared building blocks. */
const NUM = R(String.raw`(?:0[xXbBoO][\w]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)`, 'n')
const IDENT = R(String.raw`[A-Za-z_$][\w$]*`, 'i')
const WS = R(String.raw`\s+`, '')
const DQ = R(String.raw`"(?:\\.|[^"\\\n])*"?`, 's')
const SQ = R(String.raw`'(?:\\.|[^'\\\n])*'?`, 's')

/** Everything that cannot begin a comment/string/word: consumed as one plain run. */
const PUNCT = R(String.raw`[^\sA-Za-z_$0-9"'\u0060/#<-]+|[-/<#]`, '')

const CLIKE_RULES = (lineComment: string): TkRule[] => [
  R(String.raw`/\*[\s\S]*?(?:\*/|$)`, 'c'),
  ...(lineComment.length > 0 ? [R(lineComment + String.raw`[^\n]*`, 'c')] : []),
  R('\u0060(?:\\\\[\\s\\S]|[^\u0060\\\\])*\u0060?', 's'),
  DQ, SQ, NUM, IDENT, WS, PUNCT,
]

const LANGS: Record<string, LangDef> = {
  js: {
    rules: CLIKE_RULES('//'),
    keywords: kw('const let var function return if else for while do switch case break continue new class extends super this typeof instanceof in of import export from default async await yield try catch finally throw delete void null undefined true false static get set interface type enum implements readonly namespace declare as satisfies keyof infer never unknown any string number boolean object symbol bigint public private protected abstract override'),
  },
  clike: {
    rules: CLIKE_RULES('//'),
    keywords: kw('if else for while do switch case break continue return new class struct enum union public private protected static const void int long short float double char bool unsigned signed auto template typename using namespace null nullptr true false this virtual override final try catch throw sizeof fn let mut impl trait pub use mod match loop ref move dyn async await crate self Self where type func var package import interface map chan go defer range select fallthrough val fun object companion data when is by lazy'),
  },
  py: {
    rules: [
      R(String.raw`#[^\n]*`, 'c'),
      R(String.raw`"""[\s\S]*?(?:"""|$)`, 's'),
      R(String.raw`'''[\s\S]*?(?:'''|$)`, 's'),
      DQ, SQ, NUM, IDENT, WS, PUNCT,
    ],
    keywords: kw('def return if elif else for while break continue pass import from as class try except finally raise with lambda yield global nonlocal del not and or in is None True False assert async await match case self'),
  },
  sh: {
    rules: [
      R(String.raw`#[^\n]*`, 'c'),
      DQ, SQ,
      R(String.raw`\$\{[^}\n]*\}?|\$[A-Za-z_]\w*|\$[#?@*$!-]`, 'n'),
      NUM, IDENT, WS, PUNCT,
    ],
    keywords: kw('if then elif else fi for while until do done case esac function in return exit break continue local export readonly declare echo printf cd test source alias set unset shift trap'),
  },
  json: {
    rules: [
      R(String.raw`"(?:\\.|[^"\\])*"(?=\s*:)`, 'k'),
      DQ, NUM, IDENT, WS, PUNCT,
    ],
    keywords: kw('true false null'),
  },
  yaml: {
    rules: [
      R(String.raw`#[^\n]*`, 'c'),
      R(String.raw`[\w.$-]+(?=\s*:(?:\s|$))`, 'k'),
      DQ, SQ, NUM, IDENT, WS, PUNCT,
    ],
    keywords: kw('true false null yes no on off'),
  },
  css: {
    rules: [
      R(String.raw`/\*[\s\S]*?(?:\*/|$)`, 'c'),
      DQ, SQ,
      R(String.raw`@[\w-]+`, 'k'),
      R(String.raw`#[0-9a-fA-F]{3,8}\b`, 'n'),
      R(String.raw`[a-zA-Z-]+(?=\s*:)`, 'k'),
      NUM, IDENT, WS, PUNCT,
    ],
  },
  html: {
    rules: [
      R(String.raw`<!--[\s\S]*?(?:-->|$)`, 'c'),
      R(String.raw`</?[A-Za-z][\w-]*`, 't'),
      DQ, SQ, NUM, IDENT, WS, PUNCT,
    ],
  },
  md: {
    rules: [
      R(String.raw`#{1,6}[^\n]*`, 't', true),
      R('\u0060\u0060\u0060[^\n]*', 's', true),
      R('\u0060[^\u0060\n]*\u0060?', 's'),
      R(String.raw`[A-Za-z_]\w*`, ''),
      WS, PUNCT, NUM,
    ],
  },
}

/** Editor language from a file name's extension ('' = no highlighting). */
function detectLang(name: string): string {
  const ext = name.toLowerCase().replace(/^.*\./, '.')
  const map: Record<string, string> = {
    '.js': 'js', '.jsx': 'js', '.ts': 'js', '.tsx': 'js', '.mjs': 'js', '.cjs': 'js', '.mts': 'js', '.cts': 'js',
    '.py': 'py', '.rs': 'clike', '.go': 'clike', '.c': 'clike', '.h': 'clike', '.cpp': 'clike', '.hpp': 'clike',
    '.java': 'clike', '.kt': 'clike', '.swift': 'clike', '.cs': 'clike',
    '.sh': 'sh', '.bash': 'sh', '.zsh': 'sh',
    '.json': 'json', '.yml': 'yaml', '.yaml': 'yaml', '.toml': 'yaml',
    '.css': 'css', '.scss': 'css', '.less': 'css',
    '.html': 'html', '.htm': 'html', '.xml': 'html', '.vue': 'html', '.svelte': 'html',
    '.md': 'md', '.markdown': 'md',
  }
  return map[ext] ?? ''
}

/**
 * Tokenize `src` under `lang` and return safe HTML with `tk-*` spans. Rules
 * run in declaration order at each position; identifiers consult the keyword
 * set; anything unmatched advances one character as plain text.
 */
function highlight(src: string, lang: string): string {
  const def = LANGS[lang]
  if (def === undefined) return escapeHtml(src)
  const out: string[] = []
  let i = 0
  let plainFrom = -1
  const flushPlain = (end: number): void => {
    if (plainFrom >= 0) { out.push(escapeHtml(src.slice(plainFrom, end))); plainFrom = -1 }
  }
  scan: while (i < src.length) {
    const atBol = i === 0 || src.charCodeAt(i - 1) === 10
    for (const rule of def.rules) {
      if (rule.bol === true && !atBol) continue
      rule.re.lastIndex = i
      const m = rule.re.exec(src)
      if (m === null || m[0].length === 0) continue
      const cls = rule.cls === 'i' ? (def.keywords?.has(m[0]) === true ? 'k' : '') : rule.cls
      if (cls === '') {
        if (plainFrom < 0) plainFrom = i
      } else {
        flushPlain(i)
        out.push(`<span class="tk-${cls}">${escapeHtml(m[0])}</span>`)
      }
      i += m[0].length
      continue scan
    }
    if (plainFrom < 0) plainFrom = i
    i++
  }
  flushPlain(src.length)
  return out.join('')
}

// ---------- markdown preview (escape-first, no raw HTML pass-through) ----------

/** Inline markdown on ALREADY-ESCAPED text: code spans, bold, italic, links (http(s) only), image placeholders. */
function inlineMd(escaped: string): string {
  const codes: string[] = []
  let s = escaped.replace(/\u0060([^\u0060]+)\u0060/g, (_m, code: string) => {
    codes.push(code)
    return `\u0000${String(codes.length - 1)}\u0000`
  })
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '<span class="yp-md-img">[图片 $1]</span>')
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
  s = s.replace(/\u0000(\d+)\u0000/g, (_m, at: string) => `<code>${codes[Number(at)] ?? ''}</code>`)
  return s
}

/** A markdown table separator line (only pipes, dashes, colons, spaces). */
const MD_TABLE_SEP = /^\s*\|?[\s:|-]+\|?\s*$/

/** Split one table line into escaped cells. */
function mdCells(line: string): string[] {
  return line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(cell => inlineMd(escapeHtml(cell.trim())))
}

/**
 * Render markdown to safe HTML: the source is HTML-escaped first, then only
 * this renderer's own tags are introduced. Raw HTML in the document therefore
 * shows as text; links are limited to http(s); images are never fetched.
 */
function renderMarkdown(md: string): string {
  const lines = md.split('\n')
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (/^\s*$/.test(line)) { i++; continue }
    const fence = /^\s*\u0060{3}/.exec(line)
    if (fence !== null) {
      const buf: string[] = []
      i++
      while (i < lines.length && !/^\s*\u0060{3}/.test(lines[i])) { buf.push(lines[i]); i++ }
      i++
      out.push(`<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>`)
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading !== null) {
      const level = heading[1].length
      out.push(`<h${String(level)}>${inlineMd(escapeHtml(heading[2]))}</h${String(level)}>`)
      i++
      continue
    }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push('<hr>'); i++; continue }
    if (/^>\s?/.test(line)) {
      const buf: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, '')); i++ }
      out.push(`<blockquote>${inlineMd(escapeHtml(buf.join(' ')))}</blockquote>`)
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && MD_TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const header = mdCells(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].includes('|')) { rows.push(mdCells(lines[i])); i++ }
      out.push('<table><thead><tr>' + header.map(cell => `<th>${cell}</th>`).join('')
        + '</tr></thead><tbody>'
        + rows.map(row => '<tr>' + row.map(cell => `<td>${cell}</td>`).join('') + '</tr>').join('')
        + '</tbody></table>')
      continue
    }
    const bullet = /^\s*[-*+]\s+/.test(line)
    const ordered = /^\s*\d+\.\s+/.test(line)
    if (bullet || ordered) {
      const tag = bullet ? 'ul' : 'ol'
      const pattern = bullet ? /^\s*[-*+]\s+/ : /^\s*\d+\.\s+/
      const items: string[] = []
      while (i < lines.length && pattern.test(lines[i])) { items.push(lines[i].replace(pattern, '')); i++ }
      out.push(`<${tag}>` + items.map(item => `<li>${inlineMd(escapeHtml(item))}</li>`).join('') + `</${tag}>`)
      continue
    }
    const buf: string[] = []
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,6})\s|^>\s?|^\s*[-*+]\s+|^\s*\d+\.\s+|^\s*\u0060{3}/.test(lines[i])) {
      buf.push(lines[i])
      i++
    }
    out.push(`<p>${inlineMd(escapeHtml(buf.join(' ')))}</p>`)
  }
  return out.join('\n')
}

// ---------- composer integration ----------

/**
 * Insert text into the DSH composer at the caret. Works for both textarea and
 * contenteditable composers via `insertText`; falls back to the native value
 * setter + input event (the React-controlled-textarea protocol).
 * @returns whether a composer was found.
 */
function insertIntoComposer(text: string, ownRoot: HTMLElement): boolean {
  const candidates = [
    ...Array.from(document.querySelectorAll<HTMLElement>('textarea')),
    ...Array.from(document.querySelectorAll<HTMLElement>('[contenteditable="true"]')),
  ].filter(el => el.offsetParent !== null && !ownRoot.contains(el))
  const target = candidates[candidates.length - 1]
  if (target === undefined) return false
  target.focus()
  if (document.execCommand('insertText', false, text)) return true
  if (target instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(target, target.value + text)
    target.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }
  return false
}

// ---------- the panel ----------

/**
 * Mount the file workbench: the right-edge handle plus the dock panel,
 * following the workbench toggle and the current session.
 * @param store - the shared settings store (workbenchEnabled gate).
 * @param sessions - current-session handle (id + change subscription).
 * @returns the disposer tearing everything down.
 */
export function installWorkbench(store: RemoteAccessStore, sessions: WorkbenchSessionSource): () => void {
  let styleEl: HTMLStyleElement | null = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (styleEl === null) {
    styleEl = document.createElement('style')
    styleEl.id = STYLE_ID
    styleEl.textContent = CSS
    document.head.appendChild(styleEl)
  }

  // --- static DOM ---
  const handle = document.createElement('button')
  handle.type = 'button'
  handle.className = 'yp-wb-handle'
  handle.textContent = '文件'
  handle.title = '打开文件工作台'
  handle.style.display = 'none'

  const panel = document.createElement('div')
  panel.className = 'yp-wb'
  panel.style.display = 'none'

  const resizer = document.createElement('div')
  resizer.className = 'yp-wb-resize'

  const mkBtn = (label: string, tip: string): HTMLButtonElement => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'yp-wb-btn'
    btn.textContent = label
    btn.title = tip
    return btn
  }

  const head = document.createElement('div')
  head.className = 'yp-wb-head'
  const title = document.createElement('span')
  title.className = 'yp-wb-title'
  const closeBtn = mkBtn('✕', '收起面板')
  head.append(title, closeBtn)

  const toolbar = document.createElement('div')
  toolbar.className = 'yp-wb-toolbar'
  const newFileBtn = mkBtn('+文件', '在所选目录新建文件')
  const newDirBtn = mkBtn('+目录', '在所选目录新建文件夹')
  const uploadBtn = mkBtn('↑上传', '上传文件到所选目录(也可直接拖拽进树)')
  const refreshBtn = mkBtn('刷新', '重新读取目录树')
  const searchInput = document.createElement('input')
  searchInput.className = 'yp-wb-input yp-wb-search'
  searchInput.placeholder = '搜索文件名…'
  toolbar.append(newFileBtn, newDirBtn, uploadBtn, refreshBtn, searchInput)

  const uploadInput = document.createElement('input')
  uploadInput.type = 'file'
  uploadInput.multiple = true
  uploadInput.style.display = 'none'

  const statusBar = document.createElement('p')
  statusBar.className = 'yp-wb-status'
  statusBar.style.display = 'none'

  const newRow = document.createElement('div')
  newRow.className = 'yp-wb-newrow'
  newRow.style.display = 'none'
  const newInput = document.createElement('input')
  newInput.className = 'yp-wb-input'
  const newOk = mkBtn('确定', '')
  const newCancel = mkBtn('取消', '')
  newRow.append(newInput, newOk, newCancel)

  const body = document.createElement('div')
  body.className = 'yp-wb-body'
  const tree = document.createElement('div')
  tree.className = 'yp-wb-tree'

  const view = document.createElement('div')
  view.className = 'yp-wb-view'
  const viewbar = document.createElement('div')
  viewbar.className = 'yp-wb-viewbar'
  const backBtn = mkBtn('◀ 目录', '返回目录树')
  const pathEl = document.createElement('span')
  pathEl.className = 'yp-wb-path'
  const dirtyDot = document.createElement('span')
  dirtyDot.className = 'yp-wb-dirty'
  dirtyDot.textContent = '●'
  const previewBtn = mkBtn('预览', 'Markdown 预览')
  const saveBtn = mkBtn('保存', 'Cmd/Ctrl+S')
  viewbar.append(backBtn, pathEl, dirtyDot, previewBtn, saveBtn)

  const editWrap = document.createElement('div')
  editWrap.className = 'yp-wb-editwrap'
  const gutter = document.createElement('pre')
  gutter.className = 'yp-wb-gutter'
  const editHost = document.createElement('div')
  editHost.className = 'yp-wb-edithost'
  editHost.dataset.hl = 'false'
  const backdrop = document.createElement('pre')
  backdrop.className = 'yp-wb-backdrop'
  const editor = document.createElement('textarea')
  editor.className = 'yp-wb-editor'
  editor.spellcheck = false
  editor.wrap = 'off'
  editHost.append(backdrop, editor)
  editWrap.append(gutter, editHost)

  const imgWrap = document.createElement('div')
  imgWrap.className = 'yp-wb-imgwrap'
  imgWrap.style.display = 'none'
  const viewNote = document.createElement('div')
  viewNote.className = 'yp-wb-note'
  viewNote.style.display = 'none'
  const mdView = document.createElement('div')
  mdView.className = 'yp-wb-md'
  mdView.style.display = 'none'
  view.append(viewbar, editWrap, imgWrap, viewNote, mdView)

  body.append(tree, view)
  panel.append(resizer, head, toolbar, statusBar, newRow, body)
  document.body.append(handle, panel, uploadInput)

  // --- state ---
  let mounted = false
  let open = false
  let sessionId: string | undefined
  let rootName = ''
  let rootPath = ''
  let hasRoot = false
  const levels = new Map<string, WbLevel>()
  const expanded = new Set<string>()
  let selectedDir = ''
  let selectedRow = ''
  /** rel being renamed inline ('' = none); `renameFull` renders the whole rel (move). */
  let renaming = ''
  let renameFull = false
  let createKind: 'file' | 'dir' | undefined
  let openFileRel = ''
  let openKind: WbRead['kind'] | '' = ''
  let mdPreview = false
  let hlLang = ''
  let dirty = false
  let busy = false
  let searchHits: WbHit[] | undefined
  let searchSeq = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let menuEl: HTMLDivElement | null = null

  const setStatus = (message: string, kind: 'info' | 'error' = 'error'): void => {
    statusBar.textContent = message
    statusBar.dataset.kind = kind
    statusBar.style.display = message.length > 0 ? '' : 'none'
  }
  const failWith = (err: unknown): void => { setStatus(err instanceof Error ? err.message : String(err)) }

  const setDirty = (next: boolean): void => {
    dirty = next
    panel.dataset.dirty = String(next)
  }

  /** The leave guard: true = go ahead (not dirty, or the user let go). */
  const confirmLeave = (): boolean => !dirty || window.confirm('有未保存的修改,离开将丢失。确定?')

  // --- context menu ---
  const closeMenu = (): void => {
    menuEl?.remove()
    menuEl = null
  }
  interface MenuItem { label: string; danger?: boolean; confirm?: boolean; action: () => void }
  const openMenu = (x: number, y: number, items: MenuItem[]): void => {
    closeMenu()
    const menu = document.createElement('div')
    menu.className = 'yp-wb-menu'
    for (const item of items) {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'yp-wb-menuitem'
      row.textContent = item.label
      if (item.danger === true) row.dataset.danger = 'true'
      row.addEventListener('click', (e) => {
        e.stopPropagation()
        if (item.confirm === true && row.dataset.armed !== 'true') {
          row.dataset.armed = 'true'
          row.textContent = '确认' + item.label + '?'
          return
        }
        closeMenu()
        item.action()
      })
      menu.appendChild(row)
    }
    document.body.appendChild(menu)
    const rect = menu.getBoundingClientRect()
    menu.style.left = `${String(Math.min(x, window.innerWidth - rect.width - 8))}px`
    menu.style.top = `${String(Math.min(y, window.innerHeight - rect.height - 8))}px`
    menuEl = menu
  }
  const onGlobalDown = (e: PointerEvent): void => {
    if (menuEl !== null && !(e.target instanceof Node && menuEl.contains(e.target))) closeMenu()
  }
  document.addEventListener('pointerdown', onGlobalDown, true)

  // --- downloads / uploads ---
  const downloadFile = async (rel: string): Promise<void> => {
    if (sessionId === undefined) return
    try {
      const res = await fetch(WORKBENCH_ROUTE, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op: 'download', sessionId, rel }),
      })
      if ((res.headers.get('content-type') ?? '').includes('json')) {
        const payload = await res.json().catch(() => undefined) as { error?: string } | undefined
        throw new Error(payload?.error ?? `HTTP ${String(res.status)}`)
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = rel.split('/').pop() ?? 'file'
      link.click()
      setTimeout(() => { URL.revokeObjectURL(url) }, 30_000)
    } catch (err) {
      failWith(err)
    }
  }

  const uploadFiles = async (files: readonly File[], targetDir: string): Promise<void> => {
    if (sessionId === undefined || files.length === 0) return
    busy = true
    let done = 0
    try {
      for (const file of files) {
        setStatus(`上传中 ${String(done + 1)}/${String(files.length)}:${file.name}`, 'info')
        if (file.size > UPLOAD_MAX_BYTES) { setStatus(`跳过 ${file.name}:超过 20MB 上限`); continue }
        if (!validName(file.name)) { setStatus(`跳过 ${file.name}:名称不合法`); continue }
        const rel = joinRel(targetDir, file.name)
        const dataB64 = await fileToB64(file)
        try {
          await wput({ op: 'upload', sessionId, rel, dataB64 })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (!msg.includes('已存在')) throw err
          if (!window.confirm(`${file.name} 已存在,覆盖?`)) continue
          await wput({ op: 'upload', sessionId, rel, dataB64, overwrite: true })
        }
        done++
      }
      setStatus(done > 0 ? `已上传 ${String(done)} 个文件` : '', 'info')
    } catch (err) {
      failWith(err)
    } finally {
      busy = false
    }
    await reloadTouched(targetDir)
    if (!expanded.has(targetDir) && targetDir !== '') { expanded.add(targetDir); renderTree() }
  }

  // --- tree rendering ---
  const rowMenuItems = (entry: WbEntry, rel: string): MenuItem[] => {
    const items: MenuItem[] = []
    if (!entry.dir && !entry.broken) items.push({ label: '打开', action: () => { void openFile(rel) } })
    items.push({
      label: '@ 引用到输入框',
      action: () => {
        if (!insertIntoComposer(`@${rel} `, panel)) setStatus('找不到输入框(先打开一个会话)')
      },
    })
    items.push({ label: '复制相对路径', action: () => { void navigator.clipboard.writeText(rel).catch(() => undefined) } })
    if (rootPath.length > 0) {
      items.push({ label: '复制绝对路径', action: () => { void navigator.clipboard.writeText(`${rootPath}/${rel}`).catch(() => undefined) } })
    }
    if (!entry.dir && !entry.broken) items.push({ label: '下载', action: () => { void downloadFile(rel) } })
    if (entry.dir) {
      items.push({ label: '上传到此目录', action: () => { selectedDir = rel; uploadInput.click() } })
      items.push({ label: '在此新建文件', action: () => { selectedDir = rel; openCreate('file') } })
    }
    items.push({ label: '重命名', action: () => { renaming = rel; renameFull = false; renderTree() } })
    items.push({ label: '移动(输入新路径)', action: () => { renaming = rel; renameFull = true; renderTree() } })
    items.push({
      label: entry.dir ? '删除目录' : '删除',
      danger: true,
      confirm: true,
      action: () => { void mutate({ op: 'remove', rel, recursive: entry.dir }, parentRel(rel)) },
    })
    return items
  }

  const buildRow = (entry: WbEntry, rel: string, depth: number): HTMLElement => {
    const row = document.createElement('div')
    row.className = 'yp-wb-row'
    row.dataset.rel = rel
    row.dataset.dir = String(entry.dir)
    row.dataset.hidden = String(entry.hidden)
    row.dataset.broken = String(entry.broken)
    row.dataset.selected = String(rel === selectedRow)
    row.style.paddingLeft = `${String(depth * 14 + 6)}px`
    const arrow = document.createElement('span')
    arrow.className = 'yp-wb-arrow'
    arrow.textContent = entry.dir ? (expanded.has(rel) ? '▾' : '▸') : ''
    const name = document.createElement('span')
    name.className = 'yp-wb-name'
    row.append(arrow, name)

    if (renaming === rel) {
      const input = document.createElement('input')
      input.className = 'yp-wb-input'
      input.value = renameFull ? rel : entry.name
      name.replaceWith(input)
      const commit = (): void => {
        const value = input.value.trim()
        const wasFull = renameFull
        renaming = ''
        const to = wasFull ? value : joinRel(parentRel(rel), value)
        if (to === rel || (wasFull ? !validRelPath(value) : !validName(value))) { renderTree(); return }
        void mutate({ op: 'rename', rel, to }, parentRel(rel)).then(async () => {
          const otherDir = parentRel(to)
          if (otherDir !== parentRel(rel)) await reloadTouched(otherDir)
        })
      }
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') { renaming = ''; renderTree() }
        e.stopPropagation()
      })
      input.addEventListener('click', (e) => { e.stopPropagation() })
      input.addEventListener('blur', () => { if (renaming === rel) { renaming = ''; renderTree() } })
      setTimeout(() => { input.focus(); input.select() }, 0)
      return row
    }

    name.textContent = entry.name
    row.title = `${rel}${entry.size !== undefined ? ` — ${fmtSize(entry.size)}` : ''}${entry.mtime !== undefined ? ` · ${fmtTime(entry.mtime)}` : ''}`
    if (entry.symlink) {
      const mark = document.createElement('span')
      mark.className = 'yp-wb-sub'
      mark.textContent = entry.broken ? '⤫链接' : '⤷链接'
      row.appendChild(mark)
    }
    if (!entry.dir && entry.size !== undefined) {
      const size = document.createElement('span')
      size.className = 'yp-wb-size'
      size.textContent = fmtSize(entry.size)
      row.appendChild(size)
    }
    const renameBtn = document.createElement('button')
    renameBtn.type = 'button'
    renameBtn.className = 'yp-wb-act'
    renameBtn.textContent = '✎'
    renameBtn.title = '重命名'
    const moreBtn = document.createElement('button')
    moreBtn.type = 'button'
    moreBtn.className = 'yp-wb-act'
    moreBtn.textContent = '⋯'
    moreBtn.title = '更多操作'
    row.append(renameBtn, moreBtn)

    row.addEventListener('click', () => {
      if (busy) return
      closeMenu()
      selectedRow = rel
      if (entry.dir) {
        // In search results a directory hit NAVIGATES the tree to it.
        if (searchHits !== undefined) {
          exitSearch()
          void expandTo(rel)
          return
        }
        selectedDir = rel
        if (expanded.has(rel)) { expanded.delete(rel); renderTree(); return }
        expanded.add(rel)
        if (levels.has(rel)) { renderTree(); return }
        void loadLevel(rel)
        return
      }
      selectedDir = parentRel(rel)
      renderTree()
      if (!entry.broken) void openFile(rel)
    })
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      selectedRow = rel
      renderTree()
      openMenu(e.clientX, e.clientY, rowMenuItems(entry, rel))
    })
    renameBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      if (busy) return
      renaming = rel
      renameFull = false
      renderTree()
    })
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      const rect = moreBtn.getBoundingClientRect()
      openMenu(rect.left - 140, rect.bottom + 4, rowMenuItems(entry, rel))
    })
    return row
  }

  const renderLevelInto = (host: HTMLElement, rel: string, depth: number): void => {
    const level = levels.get(rel)
    if (level === undefined) return
    if (rel === '' && level.entries.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'yp-wb-empty'
      empty.textContent = '工作区是空的。拖拽文件到这里上传。'
      host.appendChild(empty)
      return
    }
    for (const entry of level.entries) {
      const entryRel = joinRel(rel, entry.name)
      host.appendChild(buildRow(entry, entryRel, depth))
      if (entry.dir && expanded.has(entryRel)) renderLevelInto(host, entryRel, depth + 1)
    }
    if (level.truncated) {
      const more = document.createElement('div')
      more.className = 'yp-wb-empty'
      more.style.paddingLeft = `${String(depth * 14 + 22)}px`
      more.textContent = '(目录过大,仅显示前 500 项)'
      host.appendChild(more)
    }
  }

  const renderSearch = (): void => {
    tree.textContent = ''
    const hits = searchHits ?? []
    if (hits.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'yp-wb-empty'
      empty.textContent = '没有匹配的文件。'
      tree.appendChild(empty)
      return
    }
    for (const hit of hits) {
      const name = hit.rel.split('/').pop() ?? hit.rel
      const entry: WbEntry = { name, dir: hit.dir, hidden: name.startsWith('.'), symlink: false, broken: false }
      const row = buildRow(entry, hit.rel, 0)
      const parent = parentRel(hit.rel)
      if (parent !== '') {
        const sub = document.createElement('span')
        sub.className = 'yp-wb-sub'
        sub.textContent = parent
        const nameEl = row.querySelector('.yp-wb-name')
        nameEl?.after(sub)
      }
      tree.appendChild(row)
    }
  }

  const renderTree = (): void => {
    if (searchHits !== undefined) { renderSearch(); return }
    tree.textContent = ''
    if (sessionId === undefined) {
      const note = document.createElement('div')
      note.className = 'yp-wb-empty'
      note.textContent = '没有活跃会话。'
      tree.appendChild(note)
      return
    }
    if (!hasRoot) {
      const note = document.createElement('div')
      note.className = 'yp-wb-empty'
      note.textContent = '当前会话没有工作区目录。'
      tree.appendChild(note)
      return
    }
    renderLevelInto(tree, '', 0)
  }

  // --- data ---
  const loadLevel = async (rel: string): Promise<void> => {
    if (sessionId === undefined) return
    try {
      const level = await wput<{ root: boolean; name?: string; rootPath?: string } & WbLevel>({ op: 'list', sessionId, rel })
      if (!level.root) {
        hasRoot = false
        renderTree()
        return
      }
      hasRoot = true
      if (rel === '') {
        if (typeof level.name === 'string') { rootName = level.name; title.textContent = rootName; title.title = rootName }
        if (typeof level.rootPath === 'string') rootPath = level.rootPath
      }
      levels.set(rel, { entries: level.entries, truncated: level.truncated })
      setStatus('')
    } catch (err) {
      failWith(err)
      if (rel !== '') expanded.delete(rel)
    }
    renderTree()
  }

  /** Re-fetch the mutated directory level (stale subtree caches render only through their parent listing). */
  const reloadTouched = async (dirRel: string): Promise<void> => {
    levels.delete(dirRel)
    await loadLevel(dirRel)
  }

  const mutate = async (payload: object, touchedDir: string): Promise<void> => {
    if (sessionId === undefined) return
    busy = true
    try {
      await wput({ ...payload, sessionId })
      setStatus('')
    } catch (err) {
      failWith(err)
    } finally {
      busy = false
    }
    await reloadTouched(touchedDir)
  }

  /** Expand the tree down to `rel` (loading levels as needed) and select it. */
  const expandTo = async (rel: string): Promise<void> => {
    const segments = rel.split('/')
    let at = ''
    for (const segment of segments) {
      at = joinRel(at, segment)
      expanded.add(at)
      if (!levels.has(at)) await loadLevel(at)
    }
    selectedRow = rel
    selectedDir = rel
    renderTree()
    Array.from(tree.querySelectorAll<HTMLElement>('[data-rel]'))
      .find(el => el.dataset.rel === rel)
      ?.scrollIntoView({ block: 'center' })
  }

  const loadRoot = async (): Promise<void> => {
    levels.clear()
    expanded.clear()
    selectedDir = ''
    selectedRow = ''
    renaming = ''
    exitSearch(true)
    title.textContent = '文件工作台'
    hasRoot = false
    renderTree()
    await loadLevel('')
  }

  // --- search ---
  const exitSearch = (silent = false): void => {
    searchHits = undefined
    searchSeq++
    if (!silent) {
      searchInput.value = ''
      renderTree()
    }
  }
  const runSearch = (query: string): void => {
    if (sessionId === undefined) return
    const seq = ++searchSeq
    wput<{ results: WbHit[]; truncated: boolean }>({ op: 'search', sessionId, q: query })
      .then((res) => {
        if (seq !== searchSeq) return
        searchHits = res.results
        setStatus(res.truncated ? '结果过多,仅展示部分匹配' : '', 'info')
        renderTree()
      })
      .catch((err: unknown) => { if (seq === searchSeq) failWith(err) })
  }
  searchInput.addEventListener('input', () => {
    if (searchTimer !== undefined) clearTimeout(searchTimer)
    const query = searchInput.value.trim()
    if (query.length === 0) { exitSearch(true); renderTree(); return }
    searchTimer = setTimeout(() => { runSearch(query) }, 300)
  })
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') exitSearch()
  })

  // --- file view ---
  const showView = (mode: 'editor' | 'image' | 'note' | 'md'): void => {
    panel.dataset.mode = 'view'
    editWrap.style.display = mode === 'editor' ? '' : 'none'
    imgWrap.style.display = mode === 'image' ? '' : 'none'
    viewNote.style.display = mode === 'note' ? '' : 'none'
    mdView.style.display = mode === 'md' ? '' : 'none'
  }

  const closeView = (): void => {
    panel.dataset.mode = ''
    openFileRel = ''
    openKind = ''
    mdPreview = false
    setDirty(false)
    editor.value = ''
    backdrop.textContent = ''
    imgWrap.textContent = ''
  }

  /** Refresh gutter numbers and the highlight backdrop from the editor value. */
  let hlRaf: number | undefined
  let gutterLines = -1
  const syncEditorDecor = (): void => {
    const value = editor.value
    const lineCount = value.length === 0 ? 1 : value.split('\n').length
    if (lineCount !== gutterLines) {
      gutterLines = lineCount
      const parts: string[] = []
      for (let n = 1; n <= lineCount; n++) parts.push(String(n))
      gutter.textContent = parts.join('\n') + '\n'
    }
    if (hlLang.length > 0 && value.length <= HIGHLIGHT_MAX_CHARS) {
      editHost.dataset.hl = 'true'
      // A trailing newline needs a phantom line so backdrop and textarea heights match.
      backdrop.innerHTML = highlight(value, hlLang) + '\n'
    } else {
      editHost.dataset.hl = 'false'
    }
    syncScroll()
  }
  const scheduleDecor = (): void => {
    if (hlRaf !== undefined) return
    hlRaf = requestAnimationFrame(() => {
      hlRaf = undefined
      syncEditorDecor()
    })
  }
  const syncScroll = (): void => {
    backdrop.scrollTop = editor.scrollTop
    backdrop.scrollLeft = editor.scrollLeft
    gutter.scrollTop = editor.scrollTop
  }
  editor.addEventListener('scroll', syncScroll, { passive: true })

  const isMarkdown = (rel: string): boolean => /\.(?:md|markdown)$/i.test(rel)

  const applyPreviewMode = (): void => {
    previewBtn.style.display = openKind === 'text' && isMarkdown(openFileRel) ? '' : 'none'
    previewBtn.textContent = mdPreview ? '编辑' : '预览'
    if (openKind !== 'text') return
    if (mdPreview) {
      mdView.innerHTML = renderMarkdown(editor.value)
      showView('md')
    } else {
      showView('editor')
      scheduleDecor()
    }
  }

  const openFile = async (rel: string): Promise<void> => {
    if (sessionId === undefined) return
    if (openFileRel !== '' && !confirmLeave()) return
    setDirty(false)
    openFileRel = rel
    mdPreview = false
    pathEl.textContent = rel
    pathEl.title = rel
    try {
      const data = await wput<WbRead>({ op: 'read', sessionId, rel })
      if (openFileRel !== rel) return
      setStatus('')
      openKind = data.kind
      if (data.kind === 'text') {
        editor.value = data.content
        hlLang = detectLang(rel)
        gutterLines = -1
        saveBtn.style.display = ''
        applyPreviewMode()
        syncEditorDecor()
        editor.scrollTop = 0
        editor.scrollLeft = 0
      } else if (data.kind === 'image') {
        imgWrap.textContent = ''
        const img = document.createElement('img')
        img.src = data.dataUrl
        img.alt = rel
        imgWrap.appendChild(img)
        saveBtn.style.display = 'none'
        previewBtn.style.display = 'none'
        showView('image')
      } else {
        viewNote.textContent = data.kind === 'binary'
          ? `二进制文件(${String(Math.round(data.size / 1024))} KB),不支持预览,可通过右键菜单下载。`
          : `文件过大(${String(Math.round(data.size / 1024))} KB),超出预览上限,可通过右键菜单下载。`
        saveBtn.style.display = 'none'
        previewBtn.style.display = 'none'
        showView('note')
      }
    } catch (err) {
      failWith(err)
      closeView()
    }
  }

  const saveFile = async (): Promise<void> => {
    if (sessionId === undefined || openFileRel === '' || openKind !== 'text') return
    saveBtn.disabled = true
    try {
      await wput({ op: 'write', sessionId, rel: openFileRel, content: editor.value })
      setDirty(false)
      setStatus('')
      saveBtn.textContent = '已保存'
      setTimeout(() => { saveBtn.textContent = '保存' }, 1200)
    } catch (err) {
      failWith(err)
    } finally {
      saveBtn.disabled = false
    }
  }

  // --- create flow ---
  const openCreate = (kind: 'file' | 'dir'): void => {
    createKind = kind
    newRow.style.display = ''
    newInput.value = ''
    newInput.placeholder = `${kind === 'file' ? '新文件名' : '新目录名'} — 位于 ${selectedDir === '' ? rootName || '根目录' : selectedDir}`
    newInput.focus()
  }
  const closeCreate = (): void => {
    createKind = undefined
    newRow.style.display = 'none'
  }
  const commitCreate = (): void => {
    if (createKind === undefined) return
    const name = newInput.value.trim()
    if (!validName(name)) { setStatus('名称不能为空,且不能包含斜杠'); return }
    const rel = joinRel(selectedDir, name)
    const dir = createKind === 'dir'
    closeCreate()
    if (!expanded.has(selectedDir) && selectedDir !== '') expanded.add(selectedDir)
    void mutate({ op: 'create', rel, dir }, selectedDir).then(() => {
      if (!dir) void openFile(rel)
    })
  }

  // --- drag & drop upload ---
  let dropRow: HTMLElement | null = null
  const clearDropRow = (): void => {
    dropRow?.removeAttribute('data-droptarget')
    dropRow = null
  }
  tree.addEventListener('dragover', (e) => {
    if (e.dataTransfer === null || !Array.from(e.dataTransfer.types).includes('Files')) return
    e.preventDefault()
    tree.dataset.drop = 'true'
    clearDropRow()
    const row = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-rel]') : null
    if (row !== null && row.dataset.dir === 'true') {
      row.dataset.droptarget = 'true'
      dropRow = row
    }
  })
  tree.addEventListener('dragleave', (e) => {
    if (e.target === tree) { tree.dataset.drop = 'false'; clearDropRow() }
  })
  tree.addEventListener('drop', (e) => {
    e.preventDefault()
    tree.dataset.drop = 'false'
    const row = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-rel]') : null
    clearDropRow()
    let target = selectedDir
    if (row !== null && typeof row.dataset.rel === 'string') {
      target = row.dataset.dir === 'true' ? row.dataset.rel : parentRel(row.dataset.rel)
    }
    const files = Array.from(e.dataTransfer?.files ?? [])
    void uploadFiles(files, target)
  })

  // --- panel open/close + resize ---
  const applyWidth = (width: number): void => {
    const max = Math.min(900, Math.round(window.innerWidth * 0.85))
    const clamped = Math.max(300, Math.min(max, Math.round(width)))
    panel.style.width = `${String(clamped)}px`
  }

  const setOpen = (next: boolean): void => {
    if (next === open) return
    if (!next && !confirmLeave()) return
    open = next
    panel.style.display = next ? '' : 'none'
    handle.style.display = next || !mounted ? 'none' : ''
    try { localStorage.setItem(OPEN_KEY, next ? '1' : '0') } catch { /* storage may be blocked */ }
    if (next) {
      closeView()
      void loadRoot()
    } else {
      closeMenu()
    }
  }

  handle.addEventListener('click', () => { setOpen(true) })
  closeBtn.addEventListener('click', () => { setOpen(false) })
  refreshBtn.addEventListener('click', () => { if (!busy) void loadRoot() })
  newFileBtn.addEventListener('click', () => { openCreate('file') })
  newDirBtn.addEventListener('click', () => { openCreate('dir') })
  uploadBtn.addEventListener('click', () => { uploadInput.click() })
  uploadInput.addEventListener('change', () => {
    const files = Array.from(uploadInput.files ?? [])
    uploadInput.value = ''
    void uploadFiles(files, selectedDir)
  })
  newOk.addEventListener('click', commitCreate)
  newCancel.addEventListener('click', closeCreate)
  newInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commitCreate()
    if (e.key === 'Escape') closeCreate()
  })
  backBtn.addEventListener('click', () => { if (confirmLeave()) closeView() })
  previewBtn.addEventListener('click', () => {
    mdPreview = !mdPreview
    applyPreviewMode()
  })
  saveBtn.addEventListener('click', () => { void saveFile() })
  editor.addEventListener('input', () => {
    setDirty(true)
    scheduleDecor()
  })
  editor.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      void saveFile()
      return
    }
    // Tab inserts a literal tab instead of moving focus (Shift+Tab still leaves).
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault()
      document.execCommand('insertText', false, '\t')
    }
  })

  resizer.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    resizer.setPointerCapture(e.pointerId)
    const onMove = (ev: PointerEvent): void => { applyWidth(window.innerWidth - ev.clientX) }
    const onUp = (): void => {
      resizer.removeEventListener('pointermove', onMove)
      resizer.removeEventListener('pointerup', onUp)
      try { localStorage.setItem(WIDTH_KEY, String(panel.offsetWidth)) } catch { /* storage may be blocked */ }
    }
    resizer.addEventListener('pointermove', onMove)
    resizer.addEventListener('pointerup', onUp)
  })

  // --- feature gate + session follow ---
  const syncSession = (): void => {
    const next = sessions.get()
    if (next === sessionId) return
    if (dirty && !window.confirm('切换会话:有未保存的修改,离开将丢失。确定?')) {
      // The session already switched underneath; the guard only protects the
      // buffer — keep showing it, the next explicit action re-asks.
      return
    }
    sessionId = next
    setDirty(false)
    closeView()
    if (open) void loadRoot()
  }
  const unsubscribeSessions = sessions.subscribe(syncSession)

  const syncEnabled = (): void => {
    const on = store.getSnapshot().value?.workbenchEnabled === true
    if (on === mounted) return
    mounted = on
    if (on) {
      sessionId = sessions.get()
      let width = 380
      let wasOpen = false
      try {
        width = Number(localStorage.getItem(WIDTH_KEY) ?? '380') || 380
        wasOpen = localStorage.getItem(OPEN_KEY) === '1'
      } catch { /* storage may be blocked */ }
      applyWidth(width)
      handle.style.display = ''
      if (wasOpen) setOpen(true)
    } else {
      open = false
      panel.style.display = 'none'
      handle.style.display = 'none'
      closeMenu()
      closeView()
    }
  }
  const unsubscribeStore = store.subscribe(syncEnabled)
  syncEnabled()

  return () => {
    unsubscribeStore()
    unsubscribeSessions()
    if (searchTimer !== undefined) clearTimeout(searchTimer)
    if (hlRaf !== undefined) cancelAnimationFrame(hlRaf)
    document.removeEventListener('pointerdown', onGlobalDown, true)
    closeMenu()
    handle.remove()
    panel.remove()
    uploadInput.remove()
    styleEl.remove()
  }
}
