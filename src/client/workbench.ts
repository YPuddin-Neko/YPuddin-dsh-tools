/**
 * 文件工作台 — the dock on the window's right edge, now a four-page workbench:
 *
 *  - 文件: workspace tree (type badges, sizes, indent guides), multi-tab
 *    editor (syntax highlight, line numbers, find bar, Ln/Col, auto-indent,
 *    bracket close), markdown/HTML preview, image/PDF/video/audio viewers,
 *    name AND content search, upload (button + drag-drop) and download,
 *    row menus (reference into composer, copy paths, rename, move, delete);
 *  - Git: working-tree panel (stage/unstage/discard, colored diffs, commit);
 *  - 浏览器: sandboxed embedded browser;
 *  - 终端: real shells over the plugin's pty route (bundled xterm).
 *
 * Everything is session-scoped: the browser names only the sessionId and
 * workspace-relative paths; the host resolves directories. Open tabs persist
 * per session; panel width and openness persist globally. Every color rides
 * the `--dsw-alias-*` tokens (theme-flipping), with only elevation-consistent
 * fallbacks — the panel is legible in dark mode by construction.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench
 */

import type { RemoteAccessStore } from './store.ts'
import { HIGHLIGHT_MAX_CHARS, detectLang, highlight, renderMarkdown, typeBadge } from './workbench-hl.ts'
import { buildGitPanel } from './workbench-git.ts'
import type { GitPanel } from './workbench-git.ts'
import { buildWebPanel } from './workbench-web.ts'
import type { WebPanel } from './workbench-web.ts'
import { buildTermPanel } from './workbench-term.ts'
import { buildJobPanel } from './workbench-job.ts'
import type { TermPanel } from './workbench-term.ts'
import { buildDeliverablesPanel } from './workbench-deliverables.ts'
import type { DeliverablesPanel } from './workbench-deliverables.ts'
import { renderMermaidBlocks } from './workbench-mermaid.ts'

/** Route the files page talks to (PUT ops + GET serve, session-scoped). */
const WORKBENCH_ROUTE = '/ypuddin/workbench'

/** The sessions handle the panel follows (same face the git bar reads). */
export interface WorkbenchSessionSource {
  directory?(): string | undefined
  get(): string | undefined
  subscribe(callback: () => void): () => void
  /**
   * 0.1.5 原生右侧栏的导航控制器(`ctx.sidebarRight`,惰性读:它在插件 apply 之后
   * 才 provide)。工作台顶替的是它的位置,打开工作台时若它展开着就把它收起,否则
   * 两层右栏把对话挤成一条竖线。0.1.3 及更早返回 undefined。
   */
  sidebarRight?(): { isExpanded(): boolean; toggleExpanded(): void } | undefined
}

interface WbEntry { name: string; dir: boolean; hidden: boolean; symlink: boolean; broken: boolean; size?: number; mtime?: number }
interface WbLevel { entries: WbEntry[]; truncated: boolean }
interface WbHit { rel: string; dir: boolean }
interface WbGrepHit { rel: string; line: number; text: string }
type WbRead = { rootPath: string } & (
  | { kind: 'text'; content: string; size: number }
  | { kind: 'image'; dataUrl: string; size: number }
  | { kind: 'binary' | 'too-large'; size: number })

/** How one open tab renders. */
type TabKind = 'text' | 'image' | 'pdf' | 'video' | 'audio' | 'binary' | 'too-large' | 'loading'

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%3A/gi, ':')
}

/** DSH 0.4 workspaceFiles resolves a session address from its absolute path. */
export function sessionFileAddress(sessionId: string, absolutePath: string): string {
  const normalized = absolutePath.replace(/\\/g, '/')
  return `dsh-resource://file/session/${encodeSegment(sessionId)}/${normalized.split('/').map(encodeSegment).join('/')}`
}

interface TabRec {
  rel: string
  rootPath: string
  kind: TabKind
  /** Text tabs only: the buffer (authoritative while the tab is active). */
  content: string
  dirty: boolean
  lang: string
  mdPreview: boolean
  htmlPreview: boolean
  scrollTop: number
  /** Pending jump target (from content search) applied on next activation. */
  gotoLine?: number
  size?: number
}

const STYLE_ID = 'ypuddin-workbench-style'
const WIDTH_KEY = 'yp-wb-width'
const OPEN_KEY = 'yp-wb-open'
/** Window event the 工作台设置 page dispatches to reset the remembered panel width. */
export const WB_WIDTH_RESET_EVENT = 'ypuddin-wb-width-reset'
/** Window event the header 工作台 button dispatches to toggle the panel. */
export const WB_TOGGLE_EVENT = 'ypuddin-wb-toggle'
/** Window event the diff pill dispatches to open the panel straight onto one page. */
export const WB_OPEN_PAGE_EVENT = 'ypuddin-wb-open-page'

/** Inject workbench sub-panel styles (shared by native sidebar-right tabs and legacy drawer). */
export function ensureWorkbenchStyles(): () => void {
  document.getElementById(STYLE_ID)?.remove()
  const styleEl = document.createElement('style')
  styleEl.id = STYLE_ID
  styleEl.textContent = PANEL_CSS
  document.head.appendChild(styleEl)
  return () => { if (styleEl.isConnected) styleEl.remove() }
}
const UPLOAD_MAX_BYTES = 20 * 1024 * 1024

const PANEL_CSS = `
.yp-wb {
  position: fixed;
  top: var(--dsh-frame-chrome-top, 0px);
  right: 0;
  bottom: 0;
  z-index: 92;
  display: flex;
  flex-direction: column;
  background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1, #fff));
  border-left: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.22));
  color: var(--dsw-alias-label-primary, #1f2329);
  font-size: 13px;
  /* Slide on the AppFrame sidebar's own collapse curve (ui-theme base.css tokens). */
  transition: transform var(--ds-transition-duration-slow, .3s) var(--ds-ease-in-out, cubic-bezier(.4,0,.2,1));
  will-change: transform;
}
.yp-wb-cap { display: none; }
html[data-windows-titlebar]:not([data-fullscreen]) .yp-wb-cap[data-open="true"] {
  display: block;
  position: fixed;
  top: 0;
  right: 0;
  height: var(--dsh-frame-chrome-top, var(--dsh-windows-titlebar-height, 40px));
  z-index: 91;
  background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1, #fff));
  -webkit-app-region: drag;
}
.yp-wb[data-open="false"] { transform: translateX(calc(100% + 2px)); pointer-events: none; }
.yp-wb[data-open="true"] { transform: translateX(0); }
/* Dragging writes widths at pointer cadence; easing would detach the edge from the handle. */
.yp-wb[data-dragging] { transition: none; }
/* While open, the app content yields the panel's exact width: body padding
   shrinks the AppFrame's own measured box, so DSH's column solver reflows the
   三列 layout and nothing is ever covered — the header row with the 工作台
   button included. Same curve as the slide, so panel and content move as one
   (the native left sidebar's content-push, mirrored). */
body { transition: padding-right var(--ds-transition-duration-slow, .3s) var(--ds-ease-in-out, cubic-bezier(.4,0,.2,1)); }
body[data-yp-wb-dragging] { transition: none; }
@media (prefers-reduced-motion: reduce) { .yp-wb, body { transition: none; } }
.yp-wb-resize { position: absolute; left: -3px; top: 0; bottom: 0; width: 7px; cursor: col-resize; z-index: 2; }

.yp-wb-head {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 8px 0 12px;
  flex: none;
}
.yp-wb-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; font-size: 12.5px; }
.yp-wb-nav {
  display: flex;
  align-items: stretch;
  gap: 0;
  padding: 0;
  height: 34px;
  overflow-x: auto;
  scrollbar-width: none;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12));
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12));
  flex: none;
}
.yp-wb-navtab {
  appearance: none;
  border: none;
  border-right: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12));
  background: transparent;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: inherit;
  font-size: 12px;
  padding: 0 12px;
  color: var(--dsw-alias-label-secondary, #666);
  cursor: pointer;
  user-select: none;
  flex: none;
}
.yp-wb-navtab:hover { color: var(--dsw-alias-label-primary, #1f2329); background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.08)); }
.yp-wb-navtab[data-active="true"] {
  color: var(--dsw-alias-label-primary, #1f2329);
  background: var(--dsw-alias-interactive-bg-active, rgba(128,128,128,.13));
}
.yp-wb-page { flex: 1; min-height: 0; display: none; flex-direction: column; }
.yp-wb-page[data-active="true"] { display: flex; }

.yp-wb-btn {
  appearance: none;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5a5f66);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  height: 26px;
  padding: 0 9px;
  cursor: pointer;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.yp-wb-btn:hover { color: var(--dsw-alias-label-primary, #1f2329); background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.08)); }
.yp-wb-btn:disabled { opacity: .45; cursor: default; }
.yp-wb-btn:not(.yp-wb-btn-primary):disabled { background: none; }
.yp-wb-btn-primary {
  background: var(--dsw-alias-button-primary-fill, #3b6ad4);
  color: var(--dsw-alias-label-primary-foreground, #fff);
  height: 30px;
  padding: 0 14px;
  border-radius: 8px;
}
.yp-wb-btn-primary:hover:not(:disabled) { color: var(--dsw-alias-label-primary-foreground, #fff); background: var(--dsw-alias-button-primary-fill, #3b6ad4); opacity: .88; }
.yp-wb-icon { width: 26px; height: 26px; padding: 0; justify-content: center; border-radius: 50%; }
.yp-wb-icon svg { display: block; }

.yp-wb-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px;
  flex: none;
}
.yp-wb-input {
  min-width: 0;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.18));
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, #1f2329);
  font: inherit;
  font-size: 12px;
}
.yp-wb-input::placeholder { color: var(--dsw-alias-label-tertiary, #888); }
.yp-wb-input:focus { outline: none; border-color: var(--dsw-alias-border-l2, rgba(128,128,128,.34)); }
.yp-wb-search { flex: 1 1 80px; }
.yp-wb-seg {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,.07));
  flex: none;
}
.yp-wb-seg button {
  appearance: none;
  border: none;
  background: none;
  font: inherit;
  font-size: 11.5px;
  padding: 3px 9px;
  border-radius: 5px;
  color: var(--dsw-alias-label-secondary, #888);
  cursor: pointer;
}
.yp-wb-seg button:hover { color: var(--dsw-alias-label-primary, #1f2329); }
.yp-wb-seg button[data-active="true"] { background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #1f2329); font-weight: 600; box-shadow: 0 1px 4px rgba(0,0,0,.1); }

.yp-wb-status {
  flex: none;
  margin: 0;
  padding: 4px 12px;
  font-size: 11px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12));
  word-break: break-all;
  color: var(--dsw-alias-label-secondary, #5a5f66);
}
.yp-wb-status[data-kind="error"] { color: var(--dsw-alias-state-error-primary, #e5534b); }
.yp-wb-newrow {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12));
  flex: none;
}
.yp-wb-newrow .yp-wb-input { flex: 1; }

.yp-wb-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.yp-wb-tree { flex: 1; overflow: auto; padding: 4px 0 14px; }
.yp-wb-tree[data-drop="true"] { outline: 2px dashed var(--dsw-alias-brand-primary-new-colorprimary-new-color, #3370ff); outline-offset: -4px; }
.yp-wb-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px 0 0;
  height: 30px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  position: relative;
}
.yp-wb-row:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.07)); }
.yp-wb-row[data-selected="true"] { background: var(--dsw-alias-interactive-bg-active, rgba(128,128,128,.13)); }
.yp-wb-row[data-droptarget="true"] { background: color-mix(in srgb, var(--dsw-alias-brand-primary-new-colorprimary-new-color, #3370ff) 14%, transparent); }
.yp-wb-arrow { flex: none; width: 15px; text-align: center; font-size: 9px; color: var(--dsw-alias-label-tertiary, #999); }
.yp-wb-badge {
  flex: none;
  min-width: 21px;
  height: 14px;
  padding: 0 3px;
  border-radius: 4px;
  font-size: 8.5px;
  font-weight: 700;
  line-height: 14px;
  text-align: center;
  color: #fff;
  letter-spacing: .3px;
}
.yp-wb-foldericon { flex: none; width: 15px; height: 12px; position: relative; }
.yp-wb-foldericon::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 2.5px;
  background: var(--dsw-alias-label-tertiary, #8a919e);
  opacity: .8;
  clip-path: polygon(0 12%, 38% 12%, 50% 30%, 100% 30%, 100% 100%, 0 100%);
}
.yp-wb-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-size: 12.5px; }
.yp-wb-row[data-hidden="true"] .yp-wb-name { opacity: .58; }
.yp-wb-row[data-broken="true"] .yp-wb-name { color: var(--dsw-alias-label-error, #e5534b); }
.yp-wb-row[data-dir="true"] .yp-wb-name { font-weight: 500; }
.yp-wb-sub { flex: none; font-size: 11px; color: var(--dsw-alias-label-tertiary, #8a919e); overflow: hidden; text-overflow: ellipsis; max-width: 42%; }
.yp-wb-size { flex: none; font-size: 11px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-tertiary, #8a919e); }
.yp-wb-row:hover .yp-wb-size { display: none; }
.yp-wb-act {
  flex: none;
  display: none;
  appearance: none;
  border: none;
  background: none;
  padding: 3px 5px;
  font-size: 12px;
  line-height: 1;
  color: var(--dsw-alias-label-tertiary, #8a919e);
  cursor: pointer;
  border-radius: 5px;
}
.yp-wb-row:hover .yp-wb-act { display: inline-flex; }
.yp-wb-act:hover { color: var(--dsw-alias-label-primary, #1f2329); background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.16)); }
.yp-wb-act[data-armed="true"] { display: inline-flex; color: #fff; background: var(--dsw-alias-label-error, #e5534b); }
.yp-wb-empty { padding: 20px 16px; font-size: 12px; line-height: 1.7; color: var(--dsw-alias-label-tertiary, #8a919e); }
.yp-wb-menu {
  position: fixed;
  z-index: 96;
  min-width: 176px;
  padding: 4px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.16));
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: 0 8px 28px rgba(0,0,0,.16);
}
.yp-wb-menuitem {
  display: block;
  width: 100%;
  appearance: none;
  border: none;
  background: none;
  text-align: left;
  font: inherit;
  font-size: 12px;
  padding: 6px 10px;
  border-radius: 6px;
  color: var(--dsw-alias-label-primary, #1f2329);
  cursor: pointer;
  white-space: nowrap;
}
.yp-wb-menuitem:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.08)); }
.yp-wb-menuitem[data-danger="true"] { color: var(--dsw-alias-label-error, #e5534b); }
.yp-wb-menuitem[data-armed="true"] { background: var(--dsw-alias-label-error, #e5534b); color: #fff; }

.yp-wb-tabsbar {
  display: flex;
  align-items: stretch;
  gap: 0;
  padding: 0;
  height: 32px;
  overflow-x: auto;
  scrollbar-width: none;
  flex: none;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12));
}
.yp-wb-tab {
  appearance: none;
  border: none;
  border-right: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12));
  background: transparent;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: inherit;
  font-size: 12px;
  padding: 0 5px 0 10px;
  color: var(--dsw-alias-label-secondary, #8a919e);
  cursor: pointer;
  white-space: nowrap;
  min-width: 56px;
  max-width: 160px;
  flex: none;
  user-select: none;
}
.yp-wb-tab:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.07)); }
.yp-wb-tab[data-active="true"] { color: var(--dsw-alias-label-primary, #1f2329); background: var(--dsw-alias-interactive-bg-active, rgba(128,128,128,.13)); }
.yp-wb-tab-name { overflow: hidden; text-overflow: ellipsis; }
.yp-wb-tab-dirty { color: var(--dsw-alias-state-warn-primary, #e0a020); font-size: 14px; line-height: 1; }
.yp-wb-tab-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border-radius: 4px;
  color: var(--dsw-alias-label-tertiary, #8a919e);
}
.yp-wb-tab-close:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.16)); color: var(--dsw-alias-label-primary, #1f2329); }

.yp-wb-view { flex: 1; min-height: 0; display: none; flex-direction: column; }
.yp-wb[data-mode="view"] .yp-wb-tree { display: none; }
.yp-wb[data-mode="view"] .yp-wb-view { display: flex; }
.yp-wb-viewbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12));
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
  color: var(--dsw-alias-label-secondary, #5a5f66);
}
.yp-wb-lncol { flex: none; font-size: 11px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-tertiary, #8a919e); }
.yp-wb-dirty { flex: none; color: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #3370ff); font-size: 16px; line-height: 1; display: none; }
.yp-wb[data-dirty="true"] .yp-wb-dirty { display: block; }
.yp-wb-editwrap { flex: 1; min-height: 0; display: flex; position: relative; }
.yp-wb-gutter {
  flex: none;
  margin: 0;
  padding: 10px 7px 10px 11px;
  overflow: hidden;
  text-align: right;
  user-select: none;
  color: var(--dsw-alias-label-tertiary, rgba(128,128,128,.6));
  background: var(--dsw-alias-bg-layer-1, #fff);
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
  background: var(--dsw-alias-bg-layer-1, #fff);
}
.yp-wb-edithost[data-hl="true"] .yp-wb-editor { color: transparent; }
.yp-wb-edithost[data-hl="false"] .yp-wb-backdrop { display: none; }
.yp-wb-edithost[data-hl="false"] .yp-wb-editor { background: var(--dsw-alias-bg-layer-1, #fff); }
.yp-wb-backdrop .tk-c { color: var(--dsw-alias-label-tertiary, #8a919e); font-style: italic; }
.yp-wb-backdrop .tk-s { color: #4fae54; }
.yp-wb-backdrop .tk-n { color: #c98212; }
.yp-wb-backdrop .tk-k { color: #bd6bd6; }
.yp-wb-backdrop .tk-t { color: #4a86f0; }
.yp-wb-findbar {
  position: absolute;
  top: 6px;
  right: 14px;
  z-index: 3;
  display: none;
  align-items: center;
  gap: 5px;
  padding: 5px 7px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.24));
  background: var(--dsw-alias-bg-layer-2, #f6f7f8);
  box-shadow: 0 4px 16px rgba(0,0,0,.14);
}
.yp-wb-findbar[data-open="true"] { display: inline-flex; }
.yp-wb-findbar .yp-wb-input { width: 150px; height: 24px; }
.yp-wb-findcount { font-size: 11px; color: var(--dsw-alias-label-tertiary, #8a919e); min-width: 42px; text-align: center; }

.yp-wb-imgwrap {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: auto;
  padding: 12px;
  background: repeating-conic-gradient(rgba(128,128,128,.13) 0% 25%, transparent 0% 50%) 0 0 / 18px 18px;
}
.yp-wb-imgwrap img { max-width: 100%; max-height: 100%; object-fit: contain; }
.yp-wb-note { flex: 1; padding: 22px 16px; font-size: 12px; line-height: 1.7; color: var(--dsw-alias-label-tertiary, #8a919e); }
.yp-wb-framehost { flex: 1; min-height: 0; background: var(--dsw-alias-bg-layer-2, #f2f3f5); }
.yp-wb-framehost iframe { display: block; width: 100%; height: 100%; border: none; background: #fff; }
.yp-wb-mediahost { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 14px; background: var(--dsw-alias-bg-layer-2, #101215); }
.yp-wb-mediahost video { max-width: 100%; max-height: 100%; }
.yp-wb-mediahost audio { width: 90%; }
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
  background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.09));
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
}
.yp-wb-md code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .92em; background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.11)); border-radius: 4px; padding: 1px 4px; }
.yp-wb-md pre code { background: none; padding: 0; }
.yp-wb-md blockquote { margin: 8px 0; padding: 2px 12px; border-left: 3px solid var(--dsw-alias-border-l2, rgba(128,128,128,.32)); color: var(--dsw-alias-label-secondary, #5a5f66); }
.yp-wb-md ul, .yp-wb-md ol { margin: 6px 0; padding-left: 22px; }
.yp-wb-md li { margin: 2px 0; }
.yp-wb-md hr { border: none; border-top: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.26)); margin: 12px 0; }
.yp-wb-md table { border-collapse: collapse; margin: 8px 0; font-size: 12.5px; }
.yp-wb-md th, .yp-wb-md td { border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.3)); padding: 4px 9px; }
.yp-wb-md th { background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.09)); }
.yp-wb-md a { color: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #3370ff); }
.yp-wb-md .yp-md-img { color: var(--dsw-alias-label-tertiary, #8a919e); }
.yp-wb-md .yp-md-mermaid {
  margin: 8px 0;
  padding: 10px 12px;
  border-radius: 8px;
  overflow: auto;
  background: var(--dsw-alias-bg-layer-3, rgba(128,128,128,.07));
  white-space: pre-wrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary, #8a919e);
}
.yp-wb-md .yp-md-mermaid[data-done="true"] { white-space: normal; text-align: center; color: inherit; }
.yp-wb-md .yp-md-mermaid[data-done="true"] svg { max-width: 100%; height: auto; }
.yp-wb-md .yp-md-mermaid[data-error="true"] { border: 1px dashed var(--dsw-alias-label-error, #e5534b); }

.yp-wb-gitpanel { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.yp-wb-gitcommit { display: flex; gap: 6px; padding: 6px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12)); flex: none; }
.yp-wb-gitcommit .yp-wb-input { flex: 1; }
.yp-wb-gitlists { flex: 1; overflow: auto; padding-bottom: 12px; }
.yp-wb-gitsection { border-top: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.1)); margin-top: 6px; }
.yp-wb-gitsection:first-child { border-top: none; }
.yp-wb-gitsechead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 30px;
  padding: 0 12px;
  font-size: 11px;
  font-weight: 600;
  color: var(--dsw-alias-label-tertiary, #8a919e);
}
.yp-wb-gitsechead .yp-wb-act { display: inline-flex; }

/* 历史 tab: shared lane-graph SVG next to two-line commit rows (heights must
   match HIST_ROW_H exactly or dots drift off their rows). */
.yp-wb-gitbody { display: flex; align-items: flex-start; padding: 4px 8px 0 6px; }
.yp-wb-gitbody > svg { flex: 0 0 auto; display: block; }
.yp-wb-githrows { flex: 1; min-width: 0; }
.yp-wb-githrow {
  height: 38px; box-sizing: border-box; min-width: 0;
  display: flex; flex-direction: column; justify-content: center; gap: 1px;
  padding: 0 8px 0 4px; border-radius: 6px; cursor: pointer;
}
.yp-wb-githrow:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.07)); }
.yp-wb-githrow-line1 { display: flex; align-items: center; gap: 5px; min-width: 0; }
.yp-wb-githrow-subject {
  flex: 1; min-width: 0; font-size: 12.5px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--dsw-alias-label-primary, #1f2329);
}
.yp-wb-githrow[data-merge] .yp-wb-githrow-subject { color: var(--dsw-alias-label-tertiary, #8a919e); }
.yp-wb-githrow-meta {
  font-size: 11px; color: var(--dsw-alias-label-tertiary, #8a919e);
  font-variant-numeric: tabular-nums;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.yp-wb-githrow-sha { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.yp-wb-gitbadge {
  flex: 0 0 auto; font-size: 10px; font-weight: 500; padding: 1.5px 8px;
  border-radius: 999px; white-space: nowrap; max-width: 110px;
  overflow: hidden; text-overflow: ellipsis;
}
.yp-wb-gitbadge[data-kind="head"] { background: var(--dsw-alias-button-primary-fill, #3b6ad4); color: var(--dsw-alias-label-primary-foreground, #fff); }
.yp-wb-gitbadge[data-kind="tag"] { background: rgba(232,163,61,.16); color: #a2740f; }
.yp-wb-gitbadge[data-kind="branch"] { background: rgba(100,116,139,.13); color: var(--dsw-alias-label-secondary, #5a5f66); }
.yp-wb-githfoot { padding: 8px 12px 4px; font-size: 11px; opacity: .5; text-align: center; }
.yp-wb-gitrow { margin: 0 6px; padding-left: 6px; border-radius: 8px; }
.yp-wb-gitcode {
  flex: none;
  width: 15px;
  text-align: center;
  font-size: 11px;
  font-weight: 700;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.yp-wb-gitcode[data-code="M"] { color: #c98212; }
.yp-wb-gitcode[data-code="A"] { color: #4fae54; }
.yp-wb-gitcode[data-code="D"] { color: #e5534b; }
.yp-wb-gitcode[data-code="R"] { color: #4a86f0; }
.yp-wb-gitcode[data-code="?"] { color: #4fae54; }
.yp-wb-gitpath { direction: rtl; text-align: left; }
.yp-wb-gitdiffview { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.yp-gitdiff {
  flex: 1;
  overflow: auto;
  padding: 8px 0 14px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
}
.yp-gitdiff-line { padding: 0 12px; white-space: pre; }
.yp-gitdiff-add { background: color-mix(in srgb, #2ea043 16%, transparent); color: var(--dsw-alias-label-primary, inherit); }
.yp-gitdiff-del { background: color-mix(in srgb, #e5534b 15%, transparent); color: var(--dsw-alias-label-primary, inherit); }
.yp-gitdiff-hunk { color: #4a86f0; background: color-mix(in srgb, #4a86f0 8%, transparent); }
.yp-gitdiff-meta { color: var(--dsw-alias-label-tertiary, #8a919e); }

.yp-wb-webpanel { container-type: inline-size; flex: 1; min-height: 0; display: flex; flex-direction: column; }
.yp-wb-webtabs {
  display: flex;
  align-items: stretch;
  gap: 0;
  padding: 0;
  height: 32px;
  overflow-x: auto;
  scrollbar-width: none;
  flex: none;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12));
}
.yp-wb-webtab {
  appearance: none;
  border: none;
  border-right: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12));
  background: transparent;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: inherit;
  font-size: 12px;
  padding: 0 5px 0 10px;
  color: var(--dsw-alias-label-secondary, #8a919e);
  cursor: pointer;
  white-space: nowrap;
  min-width: 56px;
  max-width: 160px;
  flex: none;
  user-select: none;
}
.yp-wb-webtab:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.07)); }
.yp-wb-webtab[data-active="true"] { color: var(--dsw-alias-label-primary, #1f2329); background: var(--dsw-alias-interactive-bg-active, rgba(128,128,128,.13)); }
.yp-wb-webtab-name { overflow: hidden; text-overflow: ellipsis; }
.yp-wb-webtab-close { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 4px; color: var(--dsw-alias-label-tertiary, #8a919e); }
.yp-wb-webtab-close:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.16)); color: var(--dsw-alias-label-primary, #1f2329); }
.yp-wb-webtab-add {
  border-right: none;
  min-width: 0;
  align-self: center;
  width: 22px;
  height: 22px;
  margin: 0 6px;
  padding: 0;
  justify-content: center;
  border-radius: 5px;
  position: sticky;
  right: 6px;
  color: var(--dsw-alias-label-secondary, #8a919e);
  font-size: 15px;
  background: var(--dsw-alias-bg-layer-1, #fff);
}
.yp-wb-webtab-add:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.1)); color: var(--dsw-alias-label-primary, #1f2329); }
.yp-wb-webbar { display: flex; align-items: center; gap: 4px; padding: 6px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12)); flex: none; }
.yp-wb-webbar .yp-wb-input { flex: 1; }
@container (max-width: 475px) {
  .yp-wb-webbar { flex-wrap: wrap; }
  .yp-wb-webbar .yp-wb-input { flex: 1 0 calc(100% - 158px); box-sizing: border-box; }
}
.yp-wb-zoomlabel { min-width: 46px; padding: 0 6px; font-variant-numeric: tabular-nums; text-align: center; }
/* White ground so any transient sliver never flashes the panel's dark layer. */
.yp-wb-webscreen { flex: 1; min-height: 0; position: relative; overflow: hidden; background: #fff; outline: none; }
.yp-wb-webscreen:focus-visible { box-shadow: inset 0 0 0 2px var(--dsw-alias-button-primary-fill, #3b6ad4); }
/* object-fit contain NEVER distorts the page — a frame whose aspect differs
   from the box (e.g. a scrollbar shaved 15px off the width) letterboxes on
   white instead of stretching. The host viewport tracks the panel's shape, so
   bands are usually ~0; pointer mapping reverses any that appear (contentBox). */
.yp-wb-webshot { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #fff; user-select: none; -webkit-user-drag: none; }
.yp-wb-agentcursor { position: absolute; z-index: 6; width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%; background: rgba(37, 99, 235, 0.9); box-shadow: 0 0 0 2px #fff, 0 1px 5px rgba(0, 0, 0, 0.45); pointer-events: none; transition: left 0.16s ease, top 0.16s ease; }
.yp-wb-agentcursor::after { content: ''; position: absolute; inset: -4px; border-radius: 50%; border: 2px solid rgba(37, 99, 235, 0.6); opacity: 0; }
.yp-wb-agentcursor-click::after { animation: yp-wb-ripple 0.5s ease-out; }
@keyframes yp-wb-ripple { 0% { transform: scale(0.4); opacity: 0.9; } 100% { transform: scale(2.4); opacity: 0; } }

.yp-wb-termpanel { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.yp-wb-termstrip {
  display: flex;
  align-items: stretch;
  gap: 0;
  padding: 0;
  height: 32px;
  overflow-x: auto;
  scrollbar-width: none;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12));
  flex: none;
}
.yp-wb-termstrip > .yp-wb-btn { align-self: center; height: 24px; margin: 0 6px; position: sticky; right: 6px; background: var(--dsw-alias-bg-layer-1, #fff); }
.yp-wb-termstrip > .yp-wb-btn:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.1)); }
.yp-wb-termtab {
  appearance: none;
  border: none;
  border-right: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12));
  background: transparent;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: inherit;
  font-size: 12px;
  padding: 0 5px 0 10px;
  color: var(--dsw-alias-label-secondary, #5a5f66);
  cursor: pointer;
  flex: none;
  user-select: none;
}
.yp-wb-termtab:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.07)); }
.yp-wb-termtab[data-active="true"] { background: var(--dsw-alias-interactive-bg-active, rgba(128,128,128,.13)); color: var(--dsw-alias-label-primary, #1f2329); }
.yp-wb-termclose { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 4px; color: var(--dsw-alias-label-tertiary, #8a919e); }
.yp-wb-termclose:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.16)); color: var(--dsw-alias-label-primary, #1f2329); }
.yp-wb-termpanel { position: relative; }
.yp-wb-termmenu {
  position: absolute; top: 34px; right: 6px; z-index: 5;
  display: flex; flex-direction: column; min-width: 150px; padding: 4px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.2)); border-radius: 8px;
  background: var(--dsw-alias-bg-layer-3, #fff); box-shadow: 0 6px 18px rgba(0,0,0,.18);
}
.yp-wb-termmenu[hidden] { display: none; }
.yp-wb-termmenu-item {
  appearance: none; border: none; background: transparent; text-align: left; cursor: pointer;
  font: inherit; font-size: 12px; padding: 6px 10px; border-radius: 5px;
  color: var(--dsw-alias-label-primary, #1f2329); font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.yp-wb-termmenu-item:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.1)); }
.yp-wb-termrename {
  width: 96px; font: inherit; font-size: 12px; padding: 1px 4px; border-radius: 4px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,.35)); background: var(--dsw-alias-bg-layer-3, #fff);
  color: var(--dsw-alias-label-primary, #1f2329); outline: none;
}
.yp-wb-termbody { flex: 1; min-height: 0; position: relative; background: var(--dsw-alias-bg-layer-1, #111418); }
.yp-wb-termhost { position: absolute; inset: 0; padding: 6px 4px 6px 8px; }

.yp-wb-dlvpanel { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.yp-wb-dlvhint { font-size: 12px; color: var(--dsw-alias-label-tertiary, #8a919e); margin-right: auto; align-self: center; }
.yp-wb-dlvscroll { flex: 1; overflow: auto; padding: 4px 6px 14px; }
.yp-wb-dlvrow {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
  padding: 6px 8px;
  border-radius: 8px;
  cursor: pointer;
  color: inherit;
}
.yp-wb-dlvrow:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.07)); }
.yp-wb-dlvrow:disabled { cursor: default; opacity: .55; }
.yp-wb-dlvrow:disabled:hover { background: transparent; }
.yp-wb-dlvrow[data-gone="true"] .yp-wb-dlvname { text-decoration: line-through; }
.yp-wb-dlvname { font-size: 12.5px; font-weight: 600; color: var(--dsw-alias-label-primary, #1f2329); white-space: nowrap; }
.yp-wb-dlvdir { font-size: 11.5px; color: var(--dsw-alias-label-tertiary, #8a919e); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: left; }
.yp-wb-dlvmeta { font-size: 11px; color: var(--dsw-alias-label-tertiary, #8a919e); white-space: nowrap; font-variant-numeric: tabular-nums; }
`

// ---------- small helpers ----------

async function workbenchRequest<T>(body: object): Promise<T> {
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

function joinRel(dir: string, name: string): string {
  return dir === '' ? name : `${dir}/${name}`
}

function parentRel(rel: string): string {
  const at = rel.lastIndexOf('/')
  return at < 0 ? '' : rel.slice(0, at)
}

function validName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && !/[\\/\0]/.test(name) && name !== '.' && name !== '..'
}

function validRelPath(rel: string): boolean {
  return rel.length > 0 && rel.length <= 2048 && rel.split('/').every(validName)
}

function fmtSize(bytes: number | undefined): string {
  if (bytes === undefined) return ''
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} K`
  return `${(bytes / 1024 / 1024).toFixed(1)} M`
}

function fmtTime(ms: number | undefined): string {
  if (ms === undefined) return ''
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function fileToB64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer())
  let bin = ''
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** Inline stroke icon. */
function svgIcon(paths: string[], size = 15): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    path.setAttribute('fill', 'none')
    path.setAttribute('stroke', 'currentColor')
    path.setAttribute('stroke-width', '1.4')
    path.setAttribute('stroke-linecap', 'round')
    path.setAttribute('stroke-linejoin', 'round')
    svg.appendChild(path)
  }
  return svg
}

const ICONS = {
  newFile: ['M9 1.5H4.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V5z', 'M9 1.5V5h3.5', 'M8 7.5v4M6 9.5h4'],
  newFolder: ['M1.5 4a1 1 0 0 1 1-1h3l1.5 2h6.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z', 'M8 7.2v4M6 9.2h4'],
  upload: ['M8 10.5V3', 'M5 5.5 8 2.5l3 3', 'M2.5 13h11'],
  uploadDir: ['M1.5 4a1 1 0 0 1 1-1h3l1.5 2h6.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z', 'M8 11V6.8', 'M6 8.6 8 6.6l2 2'],
  refresh: ['M13.2 8a5.2 5.2 0 1 1-1.6-3.8', 'M13.4 2.6v2.8h-2.8'],
  close: ['M4 4l8 8M12 4l-8 8'],
  back: ['M9.8 3.5 5.3 8l4.5 4.5'],
  pencil: ['M11.3 2.6l2.1 2.1L6 12.1l-2.9.8.8-2.9z'],
  download: ['M8 3v7', 'M5 7.5 8 10.5l3-3', 'M2.5 13h11'],
  files: ['M5.5 2.5h5l2 2v9h-7z', 'M3.5 5v9h7'],
  git: ['M4.2 5.6v5', 'M4.2 5.6a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2z', 'M4.2 13.8a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2z', 'M11.8 7.4a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2z', 'M11.8 7.4c0 3.4-4.6 2.6-7 3.6'],
  globe: ['M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12z', 'M2 8h12', 'M8 2c2.3 2.6 2.3 9.4 0 12c-2.3-2.6-2.3-9.4 0-12z'],
  term: ['M2.5 3.5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z', 'M4.5 6l2 2-2 2', 'M8 10.5h3.5'],
  box: ['M2.5 5.2 8 2.5l5.5 2.7v5.6L8 13.5l-5.5-2.7z', 'M2.5 5.2 8 7.9l5.5-2.7', 'M8 7.9v5.6'],
}

/** Compose one icon button. */
function iconBtn(paths: string[], tip: string): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'yp-wb-btn yp-wb-icon'
  btn.title = tip
  btn.appendChild(svgIcon(paths))
  return btn
}

/**
 * Insert text into the DSH composer at the caret (textarea or contenteditable).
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

const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i
const PDF_EXT = /\.pdf$/i
const VIDEO_EXT = /\.(?:mp4|webm|mov|m4v|mkv)$/i
const AUDIO_EXT = /\.(?:mp3|wav|m4a|flac|ogg)$/i
const MD_EXT = /\.(?:md|markdown)$/i
const HTML_EXT = /\.(?:html?|svg)$/i

/**
 * Mount the file workbench: a right-hand sidebar-styled dock, slid in and out
 * (on the AppFrame sidebar's own animation curve) by the header 工作台 button
 * dispatching {@link WB_TOGGLE_EVENT}.
 * @param store - the shared settings store (workbenchEnabled gate).
 * @param sessions - current-session handle (id + change subscription).
 * @returns the disposer tearing everything down.
 */
export function installWorkbench(store: RemoteAccessStore, sessions: WorkbenchSessionSource): () => void {
  let styleEl: HTMLStyleElement | null = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (styleEl === null) {
    styleEl = document.createElement('style')
    styleEl.id = STYLE_ID
    styleEl.textContent = PANEL_CSS
    document.head.appendChild(styleEl)
  }

  // ---------- static DOM ----------
  const cap = document.createElement('div')
  cap.className = 'yp-wb-cap'
  cap.dataset.open = 'false'
  const panel = document.createElement('div')
  panel.className = 'yp-wb'
  panel.style.display = 'none'
  panel.dataset.open = 'false'

  const resizer = document.createElement('div')
  resizer.className = 'yp-wb-resize'

  const head = document.createElement('div')
  head.className = 'yp-wb-head'
  const title = document.createElement('span')
  title.className = 'yp-wb-title'
  title.textContent = '工作台'
  const closeBtn = iconBtn(ICONS.close, '收起面板')
  head.append(title, closeBtn)

  const nav = document.createElement('div')
  nav.className = 'yp-wb-nav'
  const mkNav = (page: string, label: string, icon: string[]): HTMLButtonElement => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'yp-wb-navtab'
    btn.dataset.page = page
    btn.appendChild(svgIcon(icon, 13))
    btn.appendChild(document.createTextNode(label))
    nav.appendChild(btn)
    return btn
  }
  const navFiles = mkNav('files', '文件', ICONS.files)
  const navGit = mkNav('git', 'Git', ICONS.git)
  const navWeb = mkNav('web', '浏览器', ICONS.globe)
  const navTerm = mkNav('term', '终端', ICONS.term)
  const navDlv = mkNav('dlv', '产物', ICONS.box)

  const pages = document.createElement('div')
  pages.style.cssText = 'flex:1;min-height:0;display:flex;flex-direction:column'
  const filesPage = document.createElement('div')
  filesPage.className = 'yp-wb-page'
  const gitPage = document.createElement('div')
  gitPage.className = 'yp-wb-page'
  const webPage = document.createElement('div')
  webPage.className = 'yp-wb-page'
  const termPage = document.createElement('div')
  termPage.className = 'yp-wb-page'
  const dlvPage = document.createElement('div')
  dlvPage.className = 'yp-wb-page'
  pages.append(filesPage, gitPage, webPage, termPage, dlvPage)

  const statusBar = document.createElement('p')
  statusBar.className = 'yp-wb-status'
  statusBar.style.display = 'none'

  // ---------- files page DOM ----------
  const toolbar = document.createElement('div')
  toolbar.className = 'yp-wb-toolbar'
  const newFileBtn = iconBtn(ICONS.newFile, '在所选目录新建文件')
  const newDirBtn = iconBtn(ICONS.newFolder, '在所选目录新建文件夹')
  const uploadBtn = iconBtn(ICONS.upload, '上传文件到所选目录(也可拖拽进树)')
  const uploadDirBtn = iconBtn(ICONS.uploadDir, '上传整个文件夹到所选目录(保留目录结构)')
  const refreshBtn = iconBtn(ICONS.refresh, '重新读取目录树')
  const searchInput = document.createElement('input')
  searchInput.className = 'yp-wb-input yp-wb-search'
  searchInput.placeholder = '搜索…'
  const seg = document.createElement('div')
  seg.className = 'yp-wb-seg'
  const segName = document.createElement('button')
  segName.type = 'button'
  segName.textContent = '文件名'
  segName.dataset.active = 'true'
  const segContent = document.createElement('button')
  segContent.type = 'button'
  segContent.textContent = '内容'
  seg.append(segName, segContent)
  toolbar.append(newFileBtn, newDirBtn, uploadBtn, uploadDirBtn, refreshBtn, searchInput, seg)

  const uploadInput = document.createElement('input')
  uploadInput.type = 'file'
  uploadInput.multiple = true
  uploadInput.style.display = 'none'
  const uploadDirInput = document.createElement('input')
  uploadDirInput.type = 'file'
  uploadDirInput.multiple = true
  uploadDirInput.setAttribute('webkitdirectory', '')
  uploadDirInput.style.display = 'none'

  const newRow = document.createElement('div')
  newRow.className = 'yp-wb-newrow'
  newRow.style.display = 'none'
  const newInput = document.createElement('input')
  newInput.className = 'yp-wb-input'
  const newOk = document.createElement('button')
  newOk.type = 'button'
  newOk.className = 'yp-wb-btn yp-wb-btn-primary'
  newOk.textContent = '确定'
  const newCancel = document.createElement('button')
  newCancel.type = 'button'
  newCancel.className = 'yp-wb-btn'
  newCancel.textContent = '取消'
  newRow.append(newInput, newOk, newCancel)

  const tabsbar = document.createElement('div')
  tabsbar.className = 'yp-wb-tabsbar'
  tabsbar.style.display = 'none'

  const body = document.createElement('div')
  body.className = 'yp-wb-body'
  const tree = document.createElement('div')
  tree.className = 'yp-wb-tree'

  const view = document.createElement('div')
  view.className = 'yp-wb-view'
  const viewbar = document.createElement('div')
  viewbar.className = 'yp-wb-viewbar'
  const backBtn = iconBtn(ICONS.back, '返回目录树')
  const pathEl = document.createElement('span')
  pathEl.className = 'yp-wb-path'
  const lnCol = document.createElement('span')
  lnCol.className = 'yp-wb-lncol'
  const dirtyDot = document.createElement('span')
  dirtyDot.className = 'yp-wb-dirty'
  dirtyDot.textContent = '●'
  const previewBtn = document.createElement('button')
  previewBtn.type = 'button'
  previewBtn.className = 'yp-wb-btn'
  previewBtn.textContent = '预览'
  const downloadBtn = iconBtn(ICONS.download, '下载当前文件')
  const saveBtn = document.createElement('button')
  saveBtn.type = 'button'
  saveBtn.className = 'yp-wb-btn yp-wb-btn-primary'
  saveBtn.textContent = '保存'
  saveBtn.title = 'Cmd/Ctrl+S'
  viewbar.append(backBtn, pathEl, lnCol, dirtyDot, previewBtn, downloadBtn, saveBtn)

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
  const findbar = document.createElement('div')
  findbar.className = 'yp-wb-findbar'
  const findInput = document.createElement('input')
  findInput.className = 'yp-wb-input'
  findInput.placeholder = '查找…'
  const findCount = document.createElement('span')
  findCount.className = 'yp-wb-findcount'
  const findPrev = document.createElement('button')
  findPrev.type = 'button'
  findPrev.className = 'yp-wb-btn'
  findPrev.textContent = '↑'
  const findNext = document.createElement('button')
  findNext.type = 'button'
  findNext.className = 'yp-wb-btn'
  findNext.textContent = '↓'
  const findClose = iconBtn(ICONS.close, '关闭查找')
  findbar.append(findInput, findCount, findPrev, findNext, findClose)
  editWrap.append(gutter, editHost, findbar)

  const imgWrap = document.createElement('div')
  imgWrap.className = 'yp-wb-imgwrap'
  imgWrap.style.display = 'none'
  const viewNote = document.createElement('div')
  viewNote.className = 'yp-wb-note'
  viewNote.style.display = 'none'
  const mdView = document.createElement('div')
  mdView.className = 'yp-wb-md'
  mdView.style.display = 'none'
  const frameHost = document.createElement('div')
  frameHost.className = 'yp-wb-framehost'
  frameHost.style.display = 'none'
  const mediaHost = document.createElement('div')
  mediaHost.className = 'yp-wb-mediahost'
  mediaHost.style.display = 'none'
  view.append(viewbar, editWrap, imgWrap, viewNote, mdView, frameHost, mediaHost)

  body.append(tree, view)
  filesPage.append(toolbar, newRow, tabsbar, body)
  panel.append(resizer, head, nav, pages, statusBar)
  document.body.append(cap, panel, uploadInput, uploadDirInput)

  // ---------- state ----------
  let mounted = false
  let open = false
  let sessionId: string | undefined
  let rootName = ''
  let rootPath = ''
  let legacyTabsAllowed = false
  let directory = sessions.directory?.()
  let workspaceGeneration = 0
  const wput = <T>(body: { op?: unknown; rel?: unknown; expectedRoot?: string; [key: string]: unknown }): Promise<T> =>
    workbenchRequest<T>({
      ...(rootPath && !(body.op === 'list' && body.rel === '') ? { expectedRoot: rootPath } : {}),
      ...body,
    })
  let hasRoot = false
  const levels = new Map<string, WbLevel>()
  const expanded = new Set<string>()
  let selectedDir = ''
  let selectedRow = ''
  let renaming = ''
  let renameFull = false
  let createKind: 'file' | 'dir' | undefined
  let busy = false
  let searchHits: WbHit[] | undefined
  let grepHits: WbGrepHit[] | undefined
  let searchMode: 'name' | 'content' = 'name'
  let searchSeq = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let menuEl: HTMLDivElement | null = null
  const tabs: TabRec[] = []
  let activeTab: TabRec | undefined
  // Unsaved buffers remain owned by their original session when navigation changes.
  const sessionDrafts = new Map<string, { tabs: TabRec[]; active?: TabRec }>()
  let saving = false
  let activePage: 'files' | 'git' | 'web' | 'term' | 'dlv' = 'files'
  let gitPanel: GitPanel | undefined
  let webPanel: WebPanel | undefined
  let termPanel: TermPanel | undefined
  let jobPanel: ReturnType<typeof buildJobPanel> | undefined
  let dlvPanel: DeliverablesPanel | undefined

  const setStatus = (message: string, kind: 'info' | 'error' = 'error'): void => {
    statusBar.textContent = message
    statusBar.dataset.kind = kind
    statusBar.style.display = message.length > 0 ? '' : 'none'
  }
  const failWith = (err: unknown): void => { setStatus(err instanceof Error ? err.message : String(err)) }

  // Configured knobs, falling back to the pre-setting hardcoded values so an
  // old host that predates the fields keeps today's behavior.
  const termFontSize = (): number => {
    const value = store.getSnapshot().value?.workbenchTermFontSize
    return typeof value === 'number' && Number.isFinite(value) ? Math.min(22, Math.max(9, value)) : 12.5
  }

  const serveUrl = (rel: string): string =>
    `${WORKBENCH_ROUTE}?op=serve&sessionId=${encodeURIComponent(sessionId ?? '')}&rel=${encodeURIComponent(rel)}&expectedRoot=${encodeURIComponent(rootPath)}`

  // ---------- page switching ----------
  const showPage = (page: 'files' | 'git' | 'web' | 'term' | 'dlv'): void => {
    activePage = page
    filesPage.dataset.active = String(page === 'files')
    gitPage.dataset.active = String(page === 'git')
    webPage.dataset.active = String(page === 'web')
    termPage.dataset.active = String(page === 'term')
    dlvPage.dataset.active = String(page === 'dlv')
    navFiles.dataset.active = String(page === 'files')
    navGit.dataset.active = String(page === 'git')
    navWeb.dataset.active = String(page === 'web')
    navTerm.dataset.active = String(page === 'term')
    navDlv.dataset.active = String(page === 'dlv')
    if (page === 'git') {
      if (gitPanel === undefined) {
        gitPanel = buildGitPanel({ getSessionId: () => sessionId, getDirectory: () => directory, setStatus })
        gitPage.appendChild(gitPanel.el)
      }
      gitPanel.refresh()
    }
    if (page === 'web' && webPanel === undefined) {
      webPanel = buildWebPanel()
      webPage.appendChild(webPanel.el)
    }
    // The frame poll runs only while the 浏览器 page is the visible one.
    webPanel?.setActive(page === 'web' && open)
    jobPanel?.setActive(page === 'term' && open)
    if (page === 'term' && jobPanel === undefined) {
      if (termPanel === undefined) {
        termPanel = buildTermPanel({ getSessionId: () => sessionId, setStatus, getFontSize: termFontSize })
        termPage.appendChild(termPanel.el)
      }
      termPanel.el.style.display = ''
      termPanel.onShow()
    }
    if (page === 'dlv') {
      if (dlvPanel === undefined) {
        dlvPanel = buildDeliverablesPanel({
          getSessionId: () => sessionId,
          // Opening a produced file lands in the 文件 editor — switch there so
          // the tab that just opened is actually visible.
          openFile: (rel) => { void openFile(rel); showPage('files') },
          setStatus,
        })
        dlvPage.appendChild(dlvPanel.el)
      }
      dlvPanel.onShow()
    }
  }
  navFiles.addEventListener('click', () => { showPage('files') })
  navGit.addEventListener('click', () => { showPage('git') })
  navWeb.addEventListener('click', () => { showPage('web') })
  navTerm.addEventListener('click', () => { showPage('term') })
  navDlv.addEventListener('click', () => { showPage('dlv') })

  // ---------- context menu ----------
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

  // ---------- downloads / uploads ----------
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
    const uploadSession = sessionId
    const uploadRoot = rootPath
    busy = true
    let done = 0
    try {
      for (const file of files) {
        // Folder uploads carry webkitRelativePath — keep the directory
        // structure (the upload op mkdirs parents); plain picks use the name.
        const pathInPick = (file as File & { webkitRelativePath?: string }).webkitRelativePath
        const relName = pathInPick !== undefined && pathInPick.length > 0 ? pathInPick : file.name
        setStatus(`上传中 ${String(done + 1)}/${String(files.length)}:${relName}`, 'info')
        if (file.size > UPLOAD_MAX_BYTES) { setStatus(`跳过 ${relName}:超过 20MB 上限`); continue }
        if (!validRelPath(relName)) { setStatus(`跳过 ${relName}:路径不合法`); continue }
        const rel = joinRel(targetDir, relName)
        const dataB64 = await fileToB64(file)
        try {
          await wput({ op: 'upload', sessionId: uploadSession, expectedRoot: uploadRoot, rel, dataB64 })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (!msg.includes('已存在')) throw err
          if (!window.confirm(`${relName} 已存在,覆盖?`)) continue
          await wput({ op: 'upload', sessionId: uploadSession, expectedRoot: uploadRoot, rel, dataB64, overwrite: true })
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

  // ---------- tabs ----------
  const tabsKey = (): string => `yp-wb-tabs:${sessionId ?? ''}${directory === undefined ? '' : `:${directory}`}`
  const persistTabs = (): void => {
    try {
      localStorage.setItem(tabsKey(), JSON.stringify({ open: tabs.map(tab => tab.rel), active: activeTab?.rel ?? '' }))
    } catch { /* storage may be blocked */ }
  }

  const renderTabs = (): void => {
    tabsbar.textContent = ''
    tabsbar.style.display = tabs.length > 0 ? '' : 'none'
    for (const tab of tabs) {
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = 'yp-wb-tab'
      chip.dataset.active = String(tab === activeTab && panel.dataset.mode === 'view')
      const badge = document.createElement('span')
      const info = typeBadge(tab.rel.split('/').pop() ?? tab.rel, false)
      badge.className = 'yp-wb-badge'
      badge.textContent = info.code
      badge.style.background = info.color
      const name = document.createElement('span')
      name.className = 'yp-wb-tab-name'
      name.textContent = tab.rel.split('/').pop() ?? tab.rel
      chip.title = tab.rel
      const dirty = document.createElement('span')
      dirty.className = 'yp-wb-tab-dirty'
      dirty.textContent = '•'
      dirty.style.display = tab.dirty ? '' : 'none'
      const close = document.createElement('span')
      close.className = 'yp-wb-tab-close'
      close.textContent = '×'
      chip.append(badge, name, dirty, close)
      chip.addEventListener('click', (e) => {
        if (e.target === close) { closeTab(tab); return }
        activateTab(tab)
      })
      chip.addEventListener('auxclick', (e) => {
        if (e.button === 1) closeTab(tab)
      })
      tabsbar.appendChild(chip)
    }
  }

  const syncActiveIntoTab = (): void => {
    if (activeTab === undefined || activeTab.kind !== 'text') return
    activeTab.content = editor.value
    activeTab.scrollTop = editor.scrollTop
  }

  const closeTab = (tab: TabRec): void => {
    if (tab.dirty && !window.confirm(`${tab.rel} 有未保存的修改,关闭将丢失。确定?`)) return
    const at = tabs.indexOf(tab)
    if (at >= 0) tabs.splice(at, 1)
    if (activeTab === tab) {
      activeTab = tabs[Math.min(at, tabs.length - 1)]
      if (activeTab !== undefined) presentTab(activeTab)
      else backToTree()
    }
    renderTabs()
    persistTabs()
  }

  const anyDirty = (): boolean => tabs.some(tab => tab.dirty)
  const confirmLeaveAll = (): boolean => !anyDirty() || window.confirm('有未保存的修改,离开将丢失。确定?')

  const setDirty = (tab: TabRec, next: boolean): void => {
    tab.dirty = next
    if (tab === activeTab) panel.dataset.dirty = String(next)
    renderTabs()
  }

  const showView = (mode: 'editor' | 'image' | 'note' | 'md' | 'frame' | 'media'): void => {
    panel.dataset.mode = 'view'
    editWrap.style.display = mode === 'editor' ? '' : 'none'
    imgWrap.style.display = mode === 'image' ? '' : 'none'
    viewNote.style.display = mode === 'note' ? '' : 'none'
    mdView.style.display = mode === 'md' ? '' : 'none'
    frameHost.style.display = mode === 'frame' ? '' : 'none'
    mediaHost.style.display = mode === 'media' ? '' : 'none'
    renderTabs()
  }

  const backToTree = (): void => {
    panel.dataset.mode = ''
    panel.dataset.dirty = 'false'
    renderTabs()
  }
  backBtn.addEventListener('click', () => {
    syncActiveIntoTab()
    backToTree()
  })

  /** Render one tab's content into the shared view area. */
  const presentTab = (tab: TabRec): void => {
    activeTab = tab
    pathEl.textContent = tab.rel
    pathEl.title = tab.rel
    panel.dataset.dirty = String(tab.dirty)
    previewBtn.style.display = 'none'
    saveBtn.style.display = 'none'
    lnCol.textContent = ''
    frameHost.textContent = ''
    mediaHost.textContent = ''
    if (tab.kind === 'loading') {
      viewNote.textContent = '正在读取…'
      showView('note')
      return
    }
    if (tab.kind === 'text') {
      editor.value = tab.content
      saveBtn.style.display = ''
      const md = MD_EXT.test(tab.rel)
      const html = HTML_EXT.test(tab.rel)
      if (md || html) {
        previewBtn.style.display = ''
        previewBtn.textContent = (md ? tab.mdPreview : tab.htmlPreview) ? '编辑' : '预览'
      }
      if (md && tab.mdPreview) {
        mdView.innerHTML = renderMarkdown(tab.content)
        void renderMermaidBlocks(mdView)
        showView('md')
        return
      }
      if (html && tab.htmlPreview) {
        const frame = document.createElement('iframe')
        frame.setAttribute('sandbox', 'allow-scripts')
        frame.setAttribute('referrerpolicy', 'no-referrer')
        frame.src = serveUrl(tab.rel)
        frameHost.appendChild(frame)
        showView('frame')
        return
      }
      gutterLines = -1
      showView('editor')
      syncEditorDecor()
      editor.scrollTop = tab.scrollTop
      if (tab.gotoLine !== undefined) {
        const line = tab.gotoLine
        tab.gotoLine = undefined
        jumpToLine(line)
      }
      updateLnCol()
      return
    }
    if (tab.kind === 'image') {
      imgWrap.textContent = ''
      const img = document.createElement('img')
      img.src = serveUrl(tab.rel)
      img.alt = tab.rel
      imgWrap.appendChild(img)
      showView('image')
      return
    }
    if (tab.kind === 'pdf') {
      const frame = document.createElement('iframe')
      frame.src = serveUrl(tab.rel)
      frameHost.appendChild(frame)
      showView('frame')
      return
    }
    if (tab.kind === 'video' || tab.kind === 'audio') {
      const media = document.createElement(tab.kind)
      media.controls = true
      media.src = serveUrl(tab.rel)
      mediaHost.appendChild(media)
      showView('media')
      return
    }
    viewNote.textContent = tab.kind === 'binary'
      ? `二进制文件(${String(Math.round((tab.size ?? 0) / 1024))} KB),不支持预览,可用下载按钮取回。`
      : `文件过大(${String(Math.round((tab.size ?? 0) / 1024))} KB),超出预览上限,可用下载按钮取回。`
    showView('note')
  }

  const activateTab = (tab: TabRec): void => {
    if (tab === activeTab && panel.dataset.mode === 'view') return
    syncActiveIntoTab()
    presentTab(tab)
    persistTabs()
  }

  /** Open (or focus) one file as a tab; text loads through the read op. */
  const openFile = async (rel: string, gotoLine?: number): Promise<void> => {
    if (sessionId === undefined) return
    const existing = tabs.find(tab => tab.rel === rel)
    if (existing !== undefined) {
      if (gotoLine !== undefined) existing.gotoLine = gotoLine
      activateTab(existing)
      return
    }
    const base: TabRec = {
      rel,
      rootPath,
      kind: 'loading',
      content: '',
      dirty: false,
      lang: detectLang(rel),
      mdPreview: false,
      htmlPreview: false,
      scrollTop: 0,
      ...(gotoLine !== undefined ? { gotoLine } : {}),
    }
    if (IMAGE_EXT.test(rel)) base.kind = 'image'
    else if (PDF_EXT.test(rel)) base.kind = 'pdf'
    else if (VIDEO_EXT.test(rel)) base.kind = 'video'
    else if (AUDIO_EXT.test(rel)) base.kind = 'audio'
    tabs.push(base)
    syncActiveIntoTab()
    presentTab(base)
    renderTabs()
    persistTabs()
    if (base.kind !== 'loading') return
    try {
      const data = await wput<WbRead>({ op: 'read', sessionId, rel })
      if (!tabs.includes(base)) return
      base.rootPath = data.rootPath
      if (data.kind === 'text') {
        base.kind = 'text'
        base.content = data.content
      } else if (data.kind === 'image') {
        base.kind = 'image'
      } else {
        base.kind = data.kind === 'binary' ? 'binary' : 'too-large'
        base.size = data.size
      }
      if (activeTab === base) presentTab(base)
      renderTabs()
    } catch (err) {
      if (!mounted || !tabs.includes(base)) return
      failWith(err)
      closeTabSilently(base)
    }
  }

  const closeTabSilently = (tab: TabRec): void => {
    const at = tabs.indexOf(tab)
    if (at >= 0) tabs.splice(at, 1)
    if (activeTab === tab) {
      activeTab = tabs[tabs.length - 1]
      if (activeTab !== undefined) presentTab(activeTab)
      else backToTree()
    }
    renderTabs()
  }

  previewBtn.addEventListener('click', () => {
    const tab = activeTab
    if (tab === undefined || tab.kind !== 'text') return
    syncActiveIntoTab()
    if (MD_EXT.test(tab.rel)) tab.mdPreview = !tab.mdPreview
    else if (HTML_EXT.test(tab.rel)) tab.htmlPreview = !tab.htmlPreview
    presentTab(tab)
  })
  downloadBtn.addEventListener('click', () => {
    if (activeTab !== undefined) void downloadFile(activeTab.rel)
  })

  const saveFile = async (): Promise<void> => {
    const tab = activeTab
    if (sessionId === undefined || tab === undefined || tab.kind !== 'text' || saving) return
    syncActiveIntoTab()
    const owner = sessionId, written = tab.content
    saving = true
    saveBtn.disabled = true
    try {
      await wput({ op: 'write', sessionId: owner, expectedRoot: tab.rootPath, rel: tab.rel, content: written })
      if (!mounted || sessionId !== owner || !tabs.includes(tab)) return
      syncActiveIntoTab()
      setDirty(tab, tab.content !== written)
      setStatus('')
      saveBtn.textContent = tab.dirty ? '保存' : '已保存'
      setTimeout(() => { saveBtn.textContent = '保存' }, 1200)
    } catch (err) {
      if (mounted && sessionId === owner) failWith(err)
    } finally {
      saving = false
      saveBtn.disabled = false
    }
  }
  saveBtn.addEventListener('click', () => { void saveFile() })

  // ---------- editor decor: gutter + highlight + Ln/Col ----------
  let hlRaf: number | undefined
  let gutterLines = -1
  const syncEditorDecor = (): void => {
    const tab = activeTab
    const value = editor.value
    const lineCount = value.length === 0 ? 1 : value.split('\n').length
    if (lineCount !== gutterLines) {
      gutterLines = lineCount
      const parts: string[] = []
      for (let n = 1; n <= lineCount; n++) parts.push(String(n))
      gutter.textContent = parts.join('\n') + '\n'
    }
    if (tab !== undefined && tab.lang.length > 0 && value.length <= HIGHLIGHT_MAX_CHARS) {
      editHost.dataset.hl = 'true'
      backdrop.innerHTML = highlight(value, tab.lang) + '\n'
    } else {
      editHost.dataset.hl = 'false'
    }
    syncScroll()
  }
  const scheduleDecor = (): void => {
    hlRaf ??= requestAnimationFrame(() => {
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

  const updateLnCol = (): void => {
    const at = editor.selectionStart
    const before = editor.value.slice(0, at)
    const line = (before.match(/\n/g)?.length ?? 0) + 1
    const col = at - before.lastIndexOf('\n')
    lnCol.textContent = `${String(line)}:${String(col)}`
  }
  editor.addEventListener('keyup', updateLnCol)
  editor.addEventListener('click', updateLnCol)

  const LINE_HEIGHT = 20
  const jumpToLine = (line: number): void => {
    const lines = editor.value.split('\n')
    const target = Math.max(1, Math.min(line, lines.length))
    let offset = 0
    for (let i = 0; i < target - 1; i++) offset += lines[i].length + 1
    editor.focus()
    editor.setSelectionRange(offset, offset + (lines[target - 1]?.length ?? 0))
    editor.scrollTop = Math.max(0, (target - 1) * LINE_HEIGHT - editor.clientHeight / 3)
    updateLnCol()
  }

  editor.addEventListener('input', () => {
    if (activeTab !== undefined && activeTab.kind === 'text') setDirty(activeTab, true)
    scheduleDecor()
  })

  const CLOSERS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' }
  editor.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      void saveFile()
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      openFind()
      return
    }
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault()
      document.execCommand('insertText', false, '\t')
      return
    }
    if (e.key === 'Enter' && !e.isComposing) {
      // Auto-indent: carry the current line's leading whitespace.
      const at = editor.selectionStart
      const lineStart = editor.value.lastIndexOf('\n', at - 1) + 1
      const indent = /^[ \t]*/.exec(editor.value.slice(lineStart, at))?.[0] ?? ''
      if (indent.length > 0) {
        e.preventDefault()
        document.execCommand('insertText', false, '\n' + indent)
      }
      return
    }
    const closer = CLOSERS[e.key]
    if (closer !== undefined && editor.selectionStart === editor.selectionEnd) {
      const next = editor.value[editor.selectionStart] ?? ''
      // Only pair when the caret sits before a boundary — typing quotes inside
      // words must not double them.
      if (next === '' || /[\s)\]}.,;:]/.test(next)) {
        e.preventDefault()
        const at = editor.selectionStart
        document.execCommand('insertText', false, e.key + closer)
        editor.setSelectionRange(at + 1, at + 1)
      }
    }
  })

  // ---------- find bar ----------
  let findMatches: number[] = []
  let findAt = -1
  const openFind = (): void => {
    findbar.dataset.open = 'true'
    const selected = editor.value.slice(editor.selectionStart, editor.selectionEnd)
    if (selected.length > 0 && selected.length < 100 && !selected.includes('\n')) findInput.value = selected
    findInput.focus()
    findInput.select()
    runFind()
  }
  const closeFind = (): void => {
    findbar.dataset.open = 'false'
    findMatches = []
    findAt = -1
    findCount.textContent = ''
    editor.focus()
  }
  const runFind = (): void => {
    const needle = findInput.value.toLowerCase()
    findMatches = []
    findAt = -1
    if (needle.length === 0) { findCount.textContent = ''; return }
    const hay = editor.value.toLowerCase()
    let at = hay.indexOf(needle)
    while (at >= 0 && findMatches.length < 5000) {
      findMatches.push(at)
      at = hay.indexOf(needle, at + needle.length)
    }
    findCount.textContent = `${String(findMatches.length)} 项`
    if (findMatches.length > 0) stepFind(1)
  }
  const stepFind = (dir: 1 | -1): void => {
    if (findMatches.length === 0) return
    findAt = (findAt + dir + findMatches.length) % findMatches.length
    const start = findMatches[findAt]
    const length = findInput.value.length
    editor.focus()
    editor.setSelectionRange(start, start + length)
    const line = (editor.value.slice(0, start).match(/\n/g)?.length ?? 0)
    editor.scrollTop = Math.max(0, line * LINE_HEIGHT - editor.clientHeight / 3)
    findCount.textContent = `${String(findAt + 1)}/${String(findMatches.length)}`
    updateLnCol()
  }
  findInput.addEventListener('input', runFind)
  findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') stepFind(e.shiftKey ? -1 : 1)
    if (e.key === 'Escape') closeFind()
  })
  findPrev.addEventListener('click', () => { stepFind(-1) })
  findNext.addEventListener('click', () => { stepFind(1) })
  findClose.addEventListener('click', closeFind)

  // ---------- tree ----------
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
      items.push({ label: '上传文件夹到此', action: () => { selectedDir = rel; uploadDirInput.click() } })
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
    row.style.paddingLeft = `${String(depth * 14 + 8)}px`
    const arrow = document.createElement('span')
    arrow.className = 'yp-wb-arrow'
    arrow.textContent = entry.dir ? (expanded.has(rel) ? '▾' : '▸') : ''
    row.appendChild(arrow)
    if (entry.dir) {
      const folder = document.createElement('span')
      folder.className = 'yp-wb-foldericon'
      row.appendChild(folder)
    } else {
      const info = typeBadge(entry.name, false)
      const badge = document.createElement('span')
      badge.className = 'yp-wb-badge'
      badge.textContent = info.code
      badge.style.background = info.color
      row.appendChild(badge)
    }
    const name = document.createElement('span')
    name.className = 'yp-wb-name'
    row.appendChild(name)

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
    renameBtn.appendChild(svgIcon(ICONS.pencil, 12))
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
        if (searchHits !== undefined || grepHits !== undefined) {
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
      openMenu(rect.left - 150, rect.bottom + 4, rowMenuItems(entry, rel))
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
      more.style.paddingLeft = `${String(depth * 14 + 24)}px`
      more.textContent = '(目录过大,仅显示前 500 项)'
      host.appendChild(more)
    }
  }

  const renderSearch = (): void => {
    tree.textContent = ''
    if (grepHits !== undefined) {
      if (grepHits.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'yp-wb-empty'
        empty.textContent = '没有匹配的内容。'
        tree.appendChild(empty)
        return
      }
      for (const hit of grepHits) {
        const row = document.createElement('div')
        row.className = 'yp-wb-row'
        row.style.paddingLeft = '8px'
        row.style.height = 'auto'
        row.style.padding = '4px 10px 4px 8px'
        const name = document.createElement('span')
        name.className = 'yp-wb-name'
        name.style.whiteSpace = 'normal'
        const head = document.createElement('div')
        head.style.cssText = 'font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a919e)'
        head.textContent = `${hit.rel}:${String(hit.line)}`
        const bodyLine = document.createElement('div')
        bodyLine.style.cssText = 'font-family:ui-monospace,Menlo,monospace;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
        bodyLine.textContent = hit.text
        name.append(head, bodyLine)
        row.appendChild(name)
        row.addEventListener('click', () => { void openFile(hit.rel, hit.line) })
        tree.appendChild(row)
      }
      return
    }
    const hits = searchHits ?? []
    if (hits.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'yp-wb-empty'
      empty.textContent = '没有匹配的文件。'
      tree.appendChild(empty)
      return
    }
    for (const hit of hits) {
      const nameOnly = hit.rel.split('/').pop() ?? hit.rel
      const entry: WbEntry = { name: nameOnly, dir: hit.dir, hidden: nameOnly.startsWith('.'), symlink: false, broken: false }
      const row = buildRow(entry, hit.rel, 0)
      const parent = parentRel(hit.rel)
      if (parent !== '') {
        const sub = document.createElement('span')
        sub.className = 'yp-wb-sub'
        sub.textContent = parent
        row.querySelector('.yp-wb-name')?.after(sub)
      }
      tree.appendChild(row)
    }
  }

  const renderTree = (): void => {
    if (searchHits !== undefined || grepHits !== undefined) { renderSearch(); return }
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

  // ---------- data ----------
  const loadLevel = async (rel: string): Promise<void> => {
    if (sessionId === undefined) return
    const requestedSession = sessionId
    const generation = workspaceGeneration
    try {
      const level = await wput<{ root: boolean; name?: string; rootPath?: string; projectPath?: string } & WbLevel>({ op: 'list', sessionId, rel })
      if (!mounted || requestedSession !== sessionId || generation !== workspaceGeneration) return
      if (!level.root) {
        hasRoot = false
        renderTree()
        return
      }
      hasRoot = true
      if (rel === '') {
        if (typeof level.name === 'string') { rootName = level.name; title.textContent = rootName; title.title = rootName }
        if (typeof level.rootPath === 'string') rootPath = level.rootPath
        legacyTabsAllowed = level.rootPath !== undefined && level.rootPath === level.projectPath
      }
      levels.set(rel, { entries: level.entries, truncated: level.truncated })
      setStatus('')
    } catch (err) {
      if (!mounted || requestedSession !== sessionId || generation !== workspaceGeneration) return
      failWith(err)
      if (rel !== '') expanded.delete(rel)
    }
    renderTree()
  }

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

  const restoreTabs = (): void => {
    try {
      const raw = localStorage.getItem(tabsKey())
        ?? (legacyTabsAllowed ? localStorage.getItem(`yp-wb-tabs:${sessionId ?? ''}`) : null)
      if (raw === null) return
      const saved = JSON.parse(raw) as { open?: string[]; active?: string }
      for (const rel of (saved.open ?? []).slice(0, 12)) {
        if (validRelPath(rel)) void openFile(rel)
      }
    } catch { /* malformed persistence is ignorable */ }
  }

  const loadRoot = async (): Promise<void> => {
    levels.clear()
    expanded.clear()
    selectedDir = ''
    selectedRow = ''
    renaming = ''
    exitSearch(true)
    title.textContent = '工作台'
    hasRoot = false
    renderTree()
    await loadLevel('')
    if (hasRoot && tabs.length === 0) restoreTabs()
  }

  // ---------- search ----------
  const exitSearch = (silent = false): void => {
    searchHits = undefined
    grepHits = undefined
    searchSeq++
    if (!silent) {
      searchInput.value = ''
      renderTree()
    }
  }
  const runSearch = (query: string): void => {
    if (sessionId === undefined) return
    const seq = ++searchSeq
    if (searchMode === 'content') {
      wput<{ results: WbGrepHit[]; truncated: boolean }>({ op: 'search', sessionId, q: query, mode: 'content' })
        .then((res) => {
          if (seq !== searchSeq) return
          grepHits = res.results
          searchHits = undefined
          setStatus(res.truncated ? '匹配较多,仅展示部分结果' : '', 'info')
          renderTree()
        })
        .catch((err: unknown) => { if (seq === searchSeq) failWith(err) })
      return
    }
    wput<{ results: WbHit[]; truncated: boolean }>({ op: 'search', sessionId, q: query })
      .then((res) => {
        if (seq !== searchSeq) return
        searchHits = res.results
        grepHits = undefined
        setStatus(res.truncated ? '结果过多,仅展示部分匹配' : '', 'info')
        renderTree()
      })
      .catch((err: unknown) => { if (seq === searchSeq) failWith(err) })
  }
  const kickSearch = (): void => {
    if (searchTimer !== undefined) clearTimeout(searchTimer)
    const query = searchInput.value.trim()
    if (query.length === 0) { exitSearch(true); renderTree(); return }
    searchTimer = setTimeout(() => { runSearch(query) }, 300)
  }
  searchInput.addEventListener('input', kickSearch)
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') exitSearch()
  })
  segName.addEventListener('click', () => {
    searchMode = 'name'
    segName.dataset.active = 'true'
    segContent.dataset.active = 'false'
    kickSearch()
  })
  segContent.addEventListener('click', () => {
    searchMode = 'content'
    segName.dataset.active = 'false'
    segContent.dataset.active = 'true'
    kickSearch()
  })

  // ---------- create flow ----------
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
  newFileBtn.addEventListener('click', () => { openCreate('file') })
  newDirBtn.addEventListener('click', () => { openCreate('dir') })
  newOk.addEventListener('click', commitCreate)
  newCancel.addEventListener('click', closeCreate)
  newInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commitCreate()
    if (e.key === 'Escape') closeCreate()
  })
  uploadBtn.addEventListener('click', () => { uploadInput.click() })
  uploadDirBtn.addEventListener('click', () => { uploadDirInput.click() })
  uploadInput.addEventListener('change', () => {
    const files = Array.from(uploadInput.files ?? [])
    uploadInput.value = ''
    void uploadFiles(files, selectedDir)
  })
  uploadDirInput.addEventListener('change', () => {
    const files = Array.from(uploadDirInput.files ?? [])
    uploadDirInput.value = ''
    void uploadFiles(files, selectedDir)
  })
  refreshBtn.addEventListener('click', () => { if (!busy) void loadRoot() })

  // ---------- drag & drop upload ----------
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
    void uploadFiles(Array.from(e.dataTransfer?.files ?? []), target)
  })

  // ---------- panel open/close + resize ----------
  // The app yields exactly the open panel's width: body padding shrinks the
  // AppFrame's own measured box (it tracks its element, not the window), so
  // DSH's column solver reflows and nothing is ever covered — the header row
  // with the 工作台 button included. Closed or feature-off clears the reserve.
  const syncReserve = (): void => {
    const active = mounted && open
    document.body.style.paddingRight = active ? panel.style.width : ''
    cap.dataset.open = String(active)
    cap.style.width = active ? panel.style.width : ''
  }
  const applyWidth = (width: number): void => {
    const max = Math.min(980, Math.round(window.innerWidth * 0.9))
    const clamped = Math.max(320, Math.min(max, Math.round(width)))
    panel.style.width = `${String(clamped)}px`
    syncReserve()
  }
  // Window resizes re-clamp the width (and with it the reserve).
  const onPanelResize = (): void => { if (open) applyWidth(panel.offsetWidth) }
  window.addEventListener('resize', onPanelResize)

  const isNativeRightOpen = (): boolean => {
    const rightbar = sessions.sidebarRight?.()
    if (rightbar !== undefined) return rightbar.isExpanded()
    return Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar-right-panel][data-sidebar-right-open]'))
      .some(el => el.closest('[hidden]') === null)
  }
  const collapseNativeRight = (): void => {
    try {
      const rightbar = sessions.sidebarRight?.()
      if (rightbar?.isExpanded() === true) rightbar.toggleExpanded()
    } catch { /* session not mounted yet */ }
  }
  let lastNativeRightOpen = isNativeRightOpen()
  const nativeRightObserver = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(() => {
    const nowOpen = isNativeRightOpen()
    if (mounted && open && !lastNativeRightOpen && nowOpen) {
      // 用户在工作台展开状态下打开了原生右侧栏(例如点击子智能体或文件链接):
      // 自动收起工作台,避免双右栏把主对话区挤成竖条。
      setOpen(false)
    }
    lastNativeRightOpen = nowOpen
  })
  nativeRightObserver?.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden', 'data-sidebar-right-open', 'data-sidebar-right-session'],
  })

  const setOpen = (next: boolean): void => {
    if (next === open) return
    if (!next && !confirmLeaveAll()) return
    open = next
    // The panel stays mounted; data-open drives the sidebar-curve slide and
    // the body reserve pushes the app content aside on the same curve.
    panel.dataset.open = String(next)
    syncReserve()
    try { localStorage.setItem(OPEN_KEY, next ? '1' : '0') } catch { /* storage may be blocked */ }
    if (next) {
      // 0.1.5 起有原生右侧栏:工作台顶替的是它的位置,同时开着就成了两层右栏——
      // 打开工作台时走它自己的控制器把它收起。点它的收起钮不可靠(时序上那颗钮
      // 可能还没渲染),控制器是公开 API 且同步。
      collapseNativeRight()
      lastNativeRightOpen = isNativeRightOpen()
      showPage('files')
      backToTree()
      void loadRoot()
    } else {
      closeMenu()
      // Stop the browser frame poll while the panel is closed.
      webPanel?.setActive(false)
      jobPanel?.setActive(false)
    }
  }
  const onToggle = (): void => { if (mounted) setOpen(!open) }
  window.addEventListener(WB_TOGGLE_EVENT, onToggle)
  // The diff pill / activity panel open the panel STRAIGHT onto a page
  // (setOpen(true) lands on 文件 first, so the page call must follow it).
  // detail: 'git'(旧形)或 {page, rel?}——files+rel 时直接把那个文件开成页签。
  const onOpenPage = (e: Event): void => {
    if (!mounted) return
    const detail = (e as CustomEvent<{ page?: unknown; rel?: unknown; sessionId?: unknown; jobId?: unknown; callId?: unknown } | string>).detail
    const page = typeof detail === 'string' ? detail : typeof detail?.page === 'string' ? detail.page : undefined
    const rel = typeof detail === 'string' ? undefined : typeof detail?.rel === 'string' ? detail.rel : undefined
    if (page === 'files' || page === 'git' || page === 'term' || page === 'dlv' || page === 'web') {
      const job = typeof detail !== 'string' && page === 'term' && typeof detail?.jobId === 'string' ? detail.jobId : undefined
      if (job !== undefined && (typeof detail === 'string' || detail.sessionId !== sessionId || sessionId === undefined)) return
      if (!open) setOpen(true)
      if (job !== undefined && sessionId !== undefined) {
        if (typeof detail === 'string' || typeof detail.callId !== 'string') return
        jobPanel?.dispose()
        jobPanel = buildJobPanel(sessionId, job, detail.callId, () => {
          jobPanel?.dispose(); jobPanel = undefined; showPage('term')
        })
        if (termPanel !== undefined) termPanel.el.style.display = 'none'
        termPage.appendChild(jobPanel.el)
      }
      showPage(page)
      if (page === 'git') gitPanel?.refresh()
      if (page === 'files' && rel !== undefined && rel.length > 0) void openFile(rel)
    }
  }
  window.addEventListener(WB_OPEN_PAGE_EVENT, onOpenPage)
  closeBtn.addEventListener('click', () => { setOpen(false) })

  resizer.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    resizer.setPointerCapture(e.pointerId)
    // Both the panel and the body reserve follow the pointer raw — easing
    // would detach the content edge from the drag handle.
    panel.dataset.dragging = ''
    document.body.dataset.ypWbDragging = ''
    const onMove = (ev: PointerEvent): void => { applyWidth(window.innerWidth - ev.clientX) }
    const onUp = (): void => {
      resizer.removeEventListener('pointermove', onMove)
      resizer.removeEventListener('pointerup', onUp)
      delete panel.dataset.dragging
      delete document.body.dataset.ypWbDragging
      try { localStorage.setItem(WIDTH_KEY, String(panel.offsetWidth)) } catch { /* storage may be blocked */ }
    }
    resizer.addEventListener('pointermove', onMove)
    resizer.addEventListener('pointerup', onUp)
  })
  const onWidthReset = (): void => {
    try { localStorage.removeItem(WIDTH_KEY) } catch { /* storage may be blocked */ }
    applyWidth(420)
  }
  window.addEventListener(WB_WIDTH_RESET_EVENT, onWidthReset)

  // ---------- feature gate + session follow ----------
  const resetForSession = (): void => {
    workspaceGeneration++
    rootPath = ''; rootName = ''
    legacyTabsAllowed = false
    closeMenu()
    jobPanel?.dispose(); jobPanel = undefined
    if (activePage === 'term') showPage('files')
    exitSearch()
    if (searchTimer !== undefined) clearTimeout(searchTimer)
    levels.clear(); expanded.clear(); hasRoot = false
    tabs.splice(0)
    activeTab = undefined
    backToTree()
    renderTabs()
    if (open) void loadRoot()
    gitPanel?.refresh()
    if (activePage === 'dlv') dlvPanel?.onShow()
  }
  const syncSession = (): void => {
    const next = sessions.get()
    const nextDirectory = sessions.directory?.()
    if (next === sessionId && nextDirectory === directory) return
    const draftKey = JSON.stringify([sessionId, directory])
    syncActiveIntoTab()
    if (sessionId !== undefined && anyDirty()) {
      sessionDrafts.set(draftKey, { tabs: [...tabs], active: activeTab })
    } else if (sessionId !== undefined) sessionDrafts.delete(draftKey)
    sessionId = next
    directory = nextDirectory
    resetForSession()
    if (open) {
      collapseNativeRight()
      lastNativeRightOpen = isNativeRightOpen()
    } else {
      lastNativeRightOpen = isNativeRightOpen()
    }
    const draft = next === undefined ? undefined : sessionDrafts.get(JSON.stringify([next, directory]))
    if (draft !== undefined) {
      tabs.push(...draft.tabs)
      if (draft.active !== undefined) presentTab(draft.active)
      renderTabs()
    }
  }
  const unsubscribeSessions = sessions.subscribe(syncSession)

  let lastTermFont = 0
  const syncEnabled = (): void => {
    // Live-apply the configured terminal font size when it changes (existing
    // shells included); other settings publishes skip the refit.
    const font = termFontSize()
    if (font !== lastTermFont) {
      lastTermFont = font
      termPanel?.setFontSize(font)
    }
    const on = store.getSnapshot().value?.workbenchEnabled === true
    if (on === mounted) return
    mounted = on
    if (on) {
      sessionId = sessions.get()
      let width = 420
      let wasOpen = false
      try {
        width = Number(localStorage.getItem(WIDTH_KEY) ?? '420') || 420
        wasOpen = localStorage.getItem(OPEN_KEY) === '1'
      } catch { /* storage may be blocked */ }
      applyWidth(width)
      // Render (still slid out); restoring a remembered open state slides in.
      panel.style.display = ''
      if (wasOpen) setOpen(true)
    } else {
      open = false
      panel.dataset.open = 'false'
      panel.style.display = 'none'
      jobPanel?.setActive(false)
      syncReserve()
      closeMenu()
    }
  }
  const unsubscribeStore = store.subscribe(syncEnabled)
  syncEnabled()

  return () => {
    mounted = false
    sessionId = undefined
    unsubscribeStore()
    unsubscribeSessions()
    nativeRightObserver?.disconnect()
    document.body.style.paddingRight = ''
    delete document.body.dataset.ypWbDragging
    window.removeEventListener(WB_WIDTH_RESET_EVENT, onWidthReset)
    window.removeEventListener(WB_TOGGLE_EVENT, onToggle)
    window.removeEventListener(WB_OPEN_PAGE_EVENT, onOpenPage)
    window.removeEventListener('resize', onPanelResize)
    if (searchTimer !== undefined) clearTimeout(searchTimer)
    if (hlRaf !== undefined) cancelAnimationFrame(hlRaf)
    document.removeEventListener('pointerdown', onGlobalDown, true)
    closeMenu()
    gitPanel?.dispose()
    webPanel?.dispose()
    termPanel?.dispose()
    jobPanel?.dispose()
    dlvPanel?.dispose()
    cap.remove()
    panel.remove()
    uploadInput.remove()
    uploadDirInput.remove()
    styleEl.remove()
  }
}
