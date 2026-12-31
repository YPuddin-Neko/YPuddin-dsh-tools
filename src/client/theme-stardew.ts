/**
 * 星露谷主题 — the first theme pack: a whole-panel Stardew Valley skin.
 * Two cooperating halves:
 *
 *  - **Token layer**: a `ctx.theme.overrideTokens()` override registered with
 *    DSH's own theme service, so the palette rides the official presenter
 *    (inline variables on `<body>`, always winning) and the native
 *    light/dark/system preference keeps working — light is the farm by day,
 *    dark is the valley at night.
 *  - **Companion stylesheet**: everything tokens cannot express — the game's
 *    nine-slice frames (border-image over pre-upscaled crops; browsers ignore
 *    `image-rendering` for border-image, hence the 8x nearest-neighbor
 *    assets), the CJK pixel font, cursors, scrollbars. Scoped under
 *    `body[data-yp-stardew]` so removing the attribute removes the skin.
 *
 * Frames carry the game's fixed warm colors, so dark mode drops their `fill`
 * keyword (edges only, token background shows through) except the user
 * bubble, which stays the cream dialogue box in both modes — exactly like
 * talking to someone at night in game.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/theme-stardew
 */

import type { RemoteAccessStore } from './store.ts'
import { installStardewIcons } from './stardew-icons.ts'

/** Minimal structural face of DSH's client theme service (`ctx.theme`). */
export interface StardewThemeService {
  overrideTokens(source: string, tokens: Record<string, { light: string; dark: string }>): () => void
}

/** Host route prefix the skin loads its art and font through (per-theme subdir). */
const ASSET = '/ypuddin/theme-asset/stardew'
/**
 * Asset cache-buster: bump whenever the crop recipe regenerates any png.
 * Same-name assets otherwise stay pinned in the browser's image cache across
 * normal reloads — v3 grass under v2 cache made "did you even look at it"
 * literally true for the user while tests (fresh profiles) looked perfect.
 */
const ASSET_VERSION = 32
/** Body attribute the companion stylesheet is scoped under. */
const ATTR = 'data-yp-stardew'
const FONT_ATTR = 'data-yp-stardew-font'
const CURSOR_ATTR = 'data-yp-stardew-cursor'
const STYLE_ID = 'yp-stardew-style'
const FONT_LINK_ID = 'yp-stardew-font'
/** Override-layer identity handed to the theme service. */
const SOURCE = 'ypuddin-dsh-tools:stardew'

/**
 * The palette, anchored on pixels sampled from the game sheets: frame orange
 * `#FA9305→#853605`, outline maroon `#44121C`, dialogue cream `#FFD284`,
 * letter parchment `#FFDEA6`, textbox brown `#5B2B2A`. Light = day farm
 * (parchment surfaces, dark-wood primary buttons, junimo-green info), dark =
 * night valley (dusk-indigo base, lamplit wood surfaces, amber primary).
 */
export const STARDEW_TOKENS: Record<string, { light: string; dark: string }> = {
  '--dsw-alias-appearance-selected-border': { light: '#A0622F', dark: '#E8A33D' },
  '--dsw-alias-appearance-selected-fill': { light: '#F3DCA4', dark: '#453525' },
  '--dsw-alias-bg-base': { light: '#EFD9A7', dark: '#191420' },
  '--dsw-alias-bg-document-preview': { light: '#F7E8C6', dark: '#241C13' },
  '--dsw-alias-bg-document-selection': { light: 'rgba(250, 147, 5, 0.35)', dark: 'rgba(232, 179, 106, 0.38)' },
  '--dsw-alias-bg-layer-1': { light: '#FCEBC5', dark: '#2A2018' },
  '--dsw-alias-bg-layer-2': { light: '#F7E2B2', dark: '#33281D' },
  '--dsw-alias-bg-layer-3': { light: '#FAE9C2', dark: '#413324' },
  '--dsw-alias-bg-mask-1': { light: 'rgba(68, 18, 28, 0.3)', dark: 'rgba(0, 0, 0, 0.55)' },
  '--dsw-alias-bg-mask-2': { light: 'rgba(68, 18, 28, 0.16)', dark: 'rgba(0, 0, 0, 0.25)' },
  '--dsw-alias-bg-mask-3': { light: 'rgba(68, 18, 28, 0.5)', dark: 'rgba(0, 0, 0, 0.55)' },
  '--dsw-alias-bg-mask-photo': { light: 'rgba(30, 8, 10, 0.88)', dark: 'rgba(0, 0, 0, 0.9)' },
  '--dsw-alias-bg-mask-drop': { light: 'rgba(255, 233, 190, 0.72)', dark: 'rgba(42, 32, 24, 0.72)' },
  '--dsw-alias-bg-module-platform': { light: '#F7E5BC', dark: '#2E241A' },
  '--dsw-alias-bg-multi-select': { light: '#F7E5BC', dark: '#33281D' },
  '--dsw-alias-bg-overlay': { light: '#F3DCA4', dark: '#4A3A28' },
  '--dsw-alias-bg-presentation-stage': { light: '#2A1812', dark: '#140F1A' },
  '--dsw-alias-bg-skeleton': { light: 'rgba(91, 43, 42, 0.06)', dark: 'rgba(255, 222, 166, 0.07)' },
  '--dsw-alias-border-inverted': { light: 'rgba(91, 43, 42, 0.14)', dark: 'rgba(255, 222, 166, 0.12)' },
  '--dsw-alias-border-inverted2': { light: 'rgba(91, 43, 42, 0.18)', dark: 'rgba(255, 222, 166, 0.16)' },
  '--dsw-alias-border-l1': { light: 'rgba(91, 43, 42, 0.1)', dark: 'rgba(255, 222, 166, 0.08)' },
  '--dsw-alias-border-l2-darkmode-thin': { light: 'rgba(91, 43, 42, 0.22)', dark: 'rgba(255, 222, 166, 0.1)' },
  '--dsw-alias-border-l2': { light: 'rgba(91, 43, 42, 0.22)', dark: 'rgba(255, 222, 166, 0.16)' },
  '--dsw-alias-border-l3': { light: 'rgba(91, 43, 42, 0.32)', dark: 'rgba(255, 222, 166, 0.22)' },
  '--dsw-alias-border-l4': { light: 'rgba(91, 43, 42, 0.44)', dark: 'rgba(255, 222, 166, 0.3)' },
  '--dsw-alias-border-selected': { light: '#A0622F', dark: '#E8A33D' },
  '--dsw-alias-brand-primary-invert': { light: '#44121C', dark: '#FFE9C0' },
  '--dsw-alias-brand-primary-new-colorprimary-new-color': { light: '#B4652A', dark: '#E8A33D' },
  '--dsw-alias-brand-primary': { light: '#5B2B2A', dark: '#FFB84D' },
  '--dsw-alias-brand-text': { light: '#44121C', dark: '#FFE9C0' },
  '--dsw-alias-button-contrast-fill': { light: '#6E3A2E', dark: '#FFE9C0' },
  '--dsw-alias-button-elevated-fill': { light: '#F9E6BA', dark: '#4A3A28' },
  '--dsw-alias-button-floating-fill': { light: '#FCEBC5', dark: '#33281D' },
  '--dsw-alias-button-floating-hover': { light: '#F3DCA4', dark: '#413324' },
  '--dsw-alias-button-ghost-active-border': { light: '#A0622F', dark: '#8A6A40' },
  '--dsw-alias-button-ghost-active-fill': { light: '#F3DCA4', dark: '#453525' },
  '--dsw-alias-button-ghost-active-hover': { light: '#EDD194', dark: '#52402C' },
  '--dsw-alias-button-info-fill': { light: '#3E8E49', dark: '#4E9455' },
  '--dsw-alias-button-info-hover': { light: '#4DA65A', dark: '#5FAB66' },
  '--dsw-alias-button-primary-dimmed': { light: '#EBD39C', dark: '#4A3A28' },
  '--dsw-alias-button-primary-fill': { light: '#5B2B2A', dark: '#FFB84D' },
  '--dsw-alias-button-primary-hover': { light: '#74423A', dark: '#FFC96E' },
  '--dsw-alias-button-tool-bar-fill-invisible': { light: 'rgba(60, 25, 20, 0.36)', dark: 'rgba(20, 14, 10, 0.4)' },
  '--dsw-alias-button-tool-bar-fill': { light: 'rgba(91, 43, 42, 0.5)', dark: 'rgba(74, 58, 40, 0.55)' },
  '--dsw-alias-button-tool-bar-hover': { light: 'rgba(91, 43, 42, 0.62)', dark: 'rgba(74, 58, 40, 0.7)' },
  '--dsw-alias-card-fill': { light: '#FBF0D2', dark: '#2E241A' },
  '--dsw-alias-card-fill-hover': { light: '#F5E3B8', dark: '#3A2D1F' },
  '--dsw-alias-card-tile-fill': { light: 'rgba(255, 245, 218, 0.55)', dark: 'rgba(255, 222, 166, 0.06)' },
  '--dsw-alias-chart-messages': { light: '#B4652A', dark: '#E8A33D' },
  '--dsw-alias-chart-system': { light: '#A9825A', dark: '#9A7E5C' },
  '--dsw-alias-chart-tools': { light: '#7A4C8A', dark: '#C08BE0' },
  '--dsw-alias-hovercard-bg': { light: '#4A2B24', dark: '#3A2B1D' },
  '--dsw-alias-hovercard-label-primary': { light: '#FFF0D2', dark: '#FFE9C0' },
  '--dsw-alias-hovercard-label-secondary': { light: '#E6C896', dark: '#DFC298' },
  '--dsw-alias-hovercard-label-tertiary': { light: '#C8A373', dark: '#BE9C6E' },
  '--dsw-alias-hovercard-state-done': { light: '#D4A5FF', dark: '#C08BE0' },
  '--dsw-alias-hovercard-state-error': { light: '#F2695C', dark: '#F2695C' },
  '--dsw-alias-illustration-background': { light: '#F9ECCA', dark: '#2A2018' },
  '--dsw-alias-illustration-backing': { light: '#D9BC84', dark: '#4A3A28' },
  '--dsw-alias-illustration-detail': { light: '#C49F62', dark: '#6E5537' },
  '--dsw-alias-illustration-inset': { light: '#F3DFB0', dark: '#4A3A28' },
  '--dsw-alias-illustration-shadow': { light: '#F3DFB0', dark: '#4A3A28' },
  '--dsw-alias-illustration-surface': { light: '#F3DFB0', dark: '#3A2D1F' },
  '--dsw-alias-interactive-bg-active': { light: 'rgba(139, 69, 19, 0.14)', dark: 'rgba(255, 222, 166, 0.13)' },
  '--dsw-alias-interactive-bg-hover-accent': { light: 'rgba(139, 69, 19, 0.18)', dark: 'rgba(255, 222, 166, 0.2)' },
  '--dsw-alias-interactive-bg-hover-danger': { light: 'rgba(200, 40, 30, 0.08)', dark: 'rgba(242, 105, 92, 0.14)' },
  '--dsw-alias-interactive-bg-hover-solid': { light: '#F3DFAF', dark: '#3A2D1F' },
  '--dsw-alias-interactive-bg-hover': { light: 'rgba(139, 69, 19, 0.09)', dark: 'rgba(255, 222, 166, 0.08)' },
  '--dsw-alias-json-tree-hover': { light: 'rgba(139, 69, 19, 0.06)', dark: 'rgba(255, 222, 166, 0.06)' },
  '--dsw-alias-json-tree-icon': { light: '#7A4632', dark: '#BE9C6E' },
  '--dsw-alias-json-tree-keyword': { light: '#853605', dark: '#FFB84D' },
  '--dsw-alias-json-tree-number': { light: '#2D6E3E', dark: '#8AD48E' },
  '--dsw-alias-json-tree-property': { light: '#6B2A4A', dark: '#E2A4D8' },
  '--dsw-alias-json-tree-punctuation': { light: '#5B2B2A', dark: '#DFC298' },
  '--dsw-alias-json-tree-string': { light: '#B0341A', dark: '#F28B82' },
  '--dsw-alias-label-caption': { light: '#A9825A', dark: '#9A7E5C' },
  '--dsw-alias-label-deep-diving': { light: '#8A5A3C', dark: '#E8B36A' },
  '--dsw-alias-label-deep-diving-shimmer': { light: '#E08914', dark: '#FFE9C0' },
  '--dsw-alias-label-document-preview': { light: '#5B2B2A', dark: '#E8D3A8' },
  '--dsw-alias-label-dimmed': { light: '#E2C48D', dark: '#5A462E' },
  '--dsw-alias-label-on-color': { light: '#FFF4DA', dark: '#FFE9C0' },
  '--dsw-alias-label-primary-bluish': { light: '#44121C', dark: '#FFE9C0' },
  '--dsw-alias-label-primary-dimmed': { light: '#3A1512', dark: '#F7DFB4' },
  '--dsw-alias-label-primary-foreground': { light: '#FFEBC4', dark: '#34200F' },
  '--dsw-alias-label-primary-inverted': { light: '#FFF4DA', dark: '#2A2018' },
  '--dsw-alias-label-primary': { light: '#44121C', dark: '#FFE9C0' },
  '--dsw-alias-label-secondary': { light: '#7A4632', dark: '#DFC298' },
  '--dsw-alias-label-shimmer': { light: 'rgba(224, 137, 20, 0.55)', dark: 'rgba(255, 233, 192, 0.5)' },
  '--dsw-alias-label-tertiary': { light: '#96603F', dark: '#BE9C6E' },
  '--dsw-alias-markdown-citation': { light: '#F3DCA4', dark: '#3A2D1E' },
  '--dsw-alias-markdown-code-block-banner': { light: '#F0DAAB', dark: '#2E241A' },
  '--dsw-alias-markdown-code-block': { light: '#F6E6BD', dark: '#241C13' },
  '--dsw-alias-markdown-code-segment-selected': { light: '#FFF0CC', dark: '#453525' },
  '--dsw-alias-markdown-code-segment-unselected': { light: '#F0DAAB', dark: '#241C13' },
  '--dsw-alias-markdown-inline-code': { light: '#F3D89F', dark: '#3A2D1E' },
  '--dsw-alias-markdown-placeholder': { light: '#F7E8C6', dark: '#2E241A' },
  '--dsw-alias-markdown-tag': { light: '#F3DCA4', dark: '#3A2D1E' },
  '--dsw-alias-menu-group-header-fill': { light: 'rgba(247, 226, 178, 0.96)', dark: 'rgba(51, 40, 29, 0.96)' },
  '--dsw-alias-menu-icon': { light: '#7A4632', dark: '#DFC298' },
  '--dsw-alias-scrollbar-bg-l1': { light: '#C08542', dark: '#6E4E2A' },
  '--dsw-alias-scrollbar-bg-l2': { light: '#B4712F', dark: '#7E5A33' },
  '--dsw-alias-scrollbar-hover-l1': { light: '#A9691F', dark: '#84603A' },
  '--dsw-alias-scrollbar-hover-l2': { light: '#9C5E20', dark: '#946E42' },
  '--dsw-alias-state-business-primary': { light: '#B4652A', dark: '#E8A33D' },
  '--dsw-alias-state-business-tertiary': { light: '#F3DFB0', dark: '#4A3826' },
  '--dsw-alias-state-done-primary': { light: '#7A4C8A', dark: '#C08BE0' },
  '--dsw-alias-state-error-primary': { light: '#C23217', dark: '#F2695C' },
  '--dsw-alias-state-error-secondary': { light: '#E25B44', dark: '#E25B44' },
  '--dsw-alias-state-success-primary': { light: '#3E8E49', dark: '#63C177' },
  '--dsw-alias-state-success-secondary': { light: '#55B368', dark: '#55B368' },
  '--dsw-alias-state-success-tertiary': { light: '#DCEDCA', dark: '#2E4A2C' },
  '--dsw-alias-state-warn-label': { light: '#A96214', dark: '#E08914' },
  '--dsw-alias-state-warn-primary': { light: '#E08914', dark: '#F7AD31' },
  '--dsw-alias-state-warn-secondary': { light: '#F0A63C', dark: '#FFC96E' },
  '--dsw-alias-state-warn-tertiary': { light: '#FBECC8', dark: '#3E2F1A' },
  '--dsw-alias-switch-thumb': { light: '#FFF4DA', dark: '#E8D3A8' },
  '--dsw-alias-toast-action': { light: '#FFD284', dark: '#FFB84D' },
  '--dsw-alias-toast-bg': { light: '#4A2B24', dark: '#4E3B28' },
  '--dsw-alias-toast-label': { light: '#FFF0D2', dark: '#FFE9C0' },
  '--dsw-alias-tooltip-bg': { light: '#4A2F37', dark: '#4E3B28' },
  '--dsw-alias-tooltip-label': { light: '#FFF0D2', dark: '#FFE9C0' },
  '--dsw-alias-trajectory-accent': { light: '#B4652A', dark: '#E8A33D' },
  '--dsw-alias-file-diff-added-bg': { light: 'rgba(62, 142, 73, 0.16)', dark: 'rgba(62, 142, 73, 0.22)' },
  '--dsw-alias-file-diff-added-gutter': { light: 'rgba(62, 142, 73, 0.22)', dark: 'rgba(62, 142, 73, 0.14)' },
  '--dsw-alias-file-diff-added-marker': { light: '#2F7A1E', dark: '#7BD86A' },
  '--dsw-alias-file-diff-deleted-bg': { light: 'rgba(194, 50, 23, 0.14)', dark: 'rgba(226, 91, 68, 0.22)' },
  '--dsw-alias-file-diff-deleted-gutter': { light: 'rgba(194, 50, 23, 0.2)', dark: 'rgba(226, 91, 68, 0.14)' },
  '--dsw-alias-file-diff-deleted-marker': { light: '#B3402E', dark: '#F2695C' },
  '--dsw-alias-onboarding-accent': { light: '#B4652A', dark: '#E8A33D' },
  '--dsw-alias-onboarding-card-fill': { light: 'rgba(252, 235, 197, 0.92)', dark: 'rgba(42, 32, 24, 0.92)' },
  '--dsw-alias-onboarding-checkbox-border': { light: 'rgba(91, 43, 42, 0.35)', dark: 'rgba(255, 222, 166, 0.26)' },
  '--dsw-alias-onboarding-secondary-fill': { light: '#F3DCA4', dark: '#413324' },
  '--dsw-linear-gradient-think': {
    light: 'linear-gradient(180deg, #EFD9A7 20.19%, rgba(239, 217, 167, 0) 100%)',
    dark: 'linear-gradient(180deg, #191420 20.19%, rgba(25, 20, 32, 0) 100%)',
  },
  '--dsw-linear-think-select': {
    light: 'linear-gradient(180deg, #E8CE96 20.19%, rgba(232, 206, 150, 0) 100%)',
    dark: 'linear-gradient(180deg, #241C2A 20.19%, rgba(36, 28, 42, 0) 100%)',
  },
  '--dsw-menu-surface-fill': { light: 'rgba(252, 235, 197, 0.98)', dark: 'rgba(65, 51, 36, 0.98)' },
  '--dsw-specific-bubble-highlight': { light: '#F7C061', dark: '#5A462E' },
  '--dsw-specific-bubble': { light: '#FFD284', dark: '#4A3826' },
  '--dsw-specific-guide-hero': { light: '#D5B87B', dark: '#3B2D21' },
  '--dsw-specific-input-major': { light: '#FBF0CE', dark: '#33281D' },
  '--dsw-specific-login-input': { light: '#F9E6BA', dark: '#241C13' },
  '--dsw-specific-menu': { light: '#FCEBC5', dark: '#413324' },
  '--dsw-specific-selector': { light: '#F7E5BC', dark: '#3A2D1F' },
  '--dsw-specific-sidebar-fill': { light: '#F2DCA6', dark: '#221A12' },
  '--dsw-specific-sidebar-glass-collapsed-fill': { light: 'transparent', dark: 'rgba(42, 32, 24, 0.72)' },
  '--dsw-specific-sidebar-glass-collapsed-hover': { light: 'rgba(139, 69, 19, 0.09)', dark: 'rgba(65, 51, 36, 0.85)' },
  '--dsw-specific-sidebar-glass-fill': { light: 'rgba(252, 235, 197, 0.78)', dark: 'rgba(42, 32, 24, 0.72)' },
  '--dsw-specific-sidebar-glass-hover': { light: 'rgba(243, 220, 164, 0.85)', dark: 'rgba(65, 51, 36, 0.85)' },
  '--dsw-specific-sidebar-nav-item-active-accent': { light: '#FFD284', dark: '#5A462E' },
  '--dsw-specific-sidebar-nav-item-active': { light: '#F0D290', dark: '#453425' },
  '--dsw-specific-sidebar-nav-item-hover': { light: '#F7E5BC', dark: '#2E241A' },
  '--dsw-specific-sidebar-right-flash': { light: '#B4652A', dark: '#E8A33D' },
  '--dsw-specific-sidebar-tint': { light: 'rgba(242, 220, 166, 0.65)', dark: 'rgba(34, 26, 18, 0.65)' },
  '--dsw-specific-sidebar-wash-bottom': { light: 'rgba(139, 69, 19, 0.08)', dark: 'rgba(255, 222, 166, 0.05)' },
  '--dsw-specific-sidebar-wash-bottom-clear': { light: 'rgba(139, 69, 19, 0)', dark: 'rgba(255, 222, 166, 0)' },
  '--dsw-specific-sidebar-wash-top': { light: 'rgba(250, 147, 5, 0.08)', dark: 'rgba(255, 184, 77, 0.06)' },
  '--dsw-specific-sidebar-wash-top-clear': { light: 'rgba(250, 147, 5, 0)', dark: 'rgba(255, 184, 77, 0)' },
  '--dsw-specific-tip': { light: '#F9ECCA', dark: '#2E241A' },
}

const failures = new Set<string>()
const status = new EventTarget()

export function subscribeStardewAssets(notify: () => void): () => void {
  status.addEventListener('change', notify)
  return () => status.removeEventListener('change', notify)
}

export function stardewAssetError(): string {
  return [...failures].join('、')
}

function setFailure(path: string, failed: boolean): void {
  if (failed) failures.add(path)
  else failures.delete(path)
  status.dispatchEvent(new Event('change'))
}

async function loadAsset(path: string, signal: AbortSignal, load: (url: string) => Promise<void>): Promise<void> {
  const attempts = [[0, ''], [200, '&retry=1'], [600, '&bundled=1']] as const
  for (const [delay, suffix] of attempts) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay))
    signal.throwIfAborted()
    let timer: number | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error(`Timed out loading ${path}`)), 8000)
    })
    try {
      await Promise.race([load(`${path}?v=${ASSET_VERSION}${suffix}`), timeout])
      return
    } catch (error) {
      signal.throwIfAborted()
      if (suffix === '&bundled=1') {
        setFailure(path.slice(ASSET.length + 1), true)
        throw error
      }
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * Everything the token layer cannot express. Class hooks target the stable
 * local-name half of DSH's CSS-module names — the app build emits
 * `<hash>_<local>` (`A6tv6a_sessionRow`), so hooks match `_local` with NO
 * trailing underscore (which also covers the `_local_<hash>_<line>` shape
 * other pipelines emit); the user bubble is disambiguated from the tooltip
 * bubble by its `_userStack` parent.
 */
async function companionCss(images: Map<string, HTMLImageElement>, signal: AbortSignal): Promise<string> {
  const css = buildCss()
  const png = new RegExp(`${ASSET}/[\\w.-]+\\.png`, 'g')
  // Use the same decoded URLs for CSS, including retries. A failed CSS background
  // otherwise hides its native glyph even after the server becomes available.
  const paths = new Set(css.match(png))
  await Promise.all(Array.from(paths, async path => {
    const image = new Image()
    images.set(path, image)
    await loadAsset(path, signal, url => {
      image.src = url
      return image.decode()
    })
  }))
  signal.throwIfAborted()
  return css.replace(png, path => images.get(path)!.src)
}

const recommendationIcons = {
  dailyBrief: 'coffee', weeklyReview: 'mail', issueScan: 'search', pluginCompat: 'gear',
  topicTracking: 'command', branchCleanup: 'hammer', weather: 'star', workout: 'nav-1',
}

const pluginIcons = {
  subagent: 'team', 'web-search': 'search', 'agent-loop': 'coffee', shell: 'terminal',
  'ui-cua': 'hammer', 'auxiliary-model:session-title': 'command',
  '@ypuddin-neko/ypuddin-dsh-tools': 'junimo',
  '@deepseek-ai/dsh-experimental-voice-input-bundle': 'nav-1',
  '@deepseek-ai/dsh-read-aloud-bundle': 'command',
  '@deepseek-ai/dsh-experimental-plugin-market-bundle': 'chest-open',
  '@deepseek-ai/dsh-experimental-auto-review': 'star',
  '@deepseek-ai/dsh-experimental-forge-bundle': 'hammer',
  '@deepseek-ai/dsh-client-ui-connectors': 'mail',
  '@deepseek-ai/dsh-experimental-inspector-profile': 'gear',
  '@deepseek-ai/dsh-timeline': 'coffee',
  '@deepseek-ai/dsh-experimental-terminal-bundle': 'terminal',
  '@deepseek-ai/dsh-experimental-cot-translation-bundle': 'attach',
  '@deepseek-ai/dsh-experimental-session-search': 'search',
  '@deepseek-ai/dsh-experimental-session-titles-bundle': 'command',
  '@deepseek-ai/dsh-experimental-badge-skill-bundle': 'star',
  '@deepseek-ai/dsh-session-auto-resume': 'chest-open',
  '@deepseek-ai/dsh-subagent-codex': 'team',
  '@deepseek-ai/dsh-subagent-claude-code': 'team',
}

const viewOption = "[role='menu'][class*='_viewOptionsMenu'] [class*='_itemIcon']"
const contextAction = "[data-context-menu] [class*='_itemIcon']:not([data-yp-sv-icon])"
const folderAction = ":is([data-files-entry='directory'], [data-files-navigator-toggle], [role='dialog'] [role='listitem'])"
const rowIcon = "[data-disclosure-row] > [class*='_leading']"
const disclosureIcon = `:is(${rowIcon}, [data-step-process-icon])`
const terminalRowIcon = `:is([data-tool^='terminal_'], [data-tool^='user_terminal_'], [data-tool='exec_command'], [data-tool='write_stdin']) ${rowIcon}`
const triggerIcon = '[data-turn-trigger] > button'
const actionIcons = [
  [":is([data-testid='task-manager-page'], [data-plugin-panel], [role='dialog']:has([class*='_navList']))", 'plus', 'plus'],
  ["[data-testid='task-manager-page']", 'search', 'search'],
  ["[data-testid='task-manager-page']", 'clock', 'coffee'],
  ["button[class*='_launcher']", 'gauge', 'sliders'],
  ['[data-session-panel-environment]', 'cube', 'workspace'],
  ['[data-session-panel-environment]', 'settings', 'gear'],
  ["[role='dialog']:has([data-project-folder]) [class*='_addFolder']", 'plus', 'plus'],
  ['[data-project-folder]', 'close', 'stop'],
  ['[data-agent-preset-id]', 'browse', 'command'],
  ['[data-plugin-panel]', 'info', 'excl'],
  ['[data-plugin-panel]', 'refresh', 'sliders'],
  ['[data-plugin-panel]', 'search', 'search'],
  [viewOption, 'folder-close', 'chest', 'regular'],
  [viewOption, 'workspace-tree', 'chest-open'],
  [viewOption, 'flat-list', 'command'],
  [viewOption, 'chevrons-up-down', 'sliders'],
  [viewOption, 'clock', 'coffee'],
  [viewOption, 'archive-off', 'stop'],
  [viewOption, 'queue', 'attach'],
  [viewOption, 'archive-check', 'chest'],
  [contextAction, 'edit', 'edit'],
  [contextAction, 'folder-open', 'chest-open'],
  [contextAction, 'archive', 'chest'],
  [folderAction, 'folder-open', 'chest-open', 'regular'],
  [folderAction, 'folder-close', 'chest', 'regular'],
  ['[data-sidebar-opener]', 'panel-left', 'panel'],
  [":is([data-shell-leading], [data-row-key^='workspace:'])", 'new-chat', 'plus'],
  [":is([data-row-key^='session:'], [class*='_searchResultRow'], [class*='_panelUnpin'])", 'pin', 'star', 'fill-regular'],
  [":is([data-row-key^='session:'], [class*='_searchResultRow'])", 'unarchive', 'chest-open'],
  ['[data-clock]', 'copy', 'attach'],
  ['[data-clock]', 'branch', 'team'],
  ['[data-clock]', 'database', 'tokens'],
  [disclosureIcon, 'browse', 'command'],
  [disclosureIcon, 'context-injection', 'mail'],
  [disclosureIcon, 'think', 'think'],
  [disclosureIcon, 'edit', 'edit'],
  // RC2 的命令行用 api，终端详情用 code，terminal_send 等通用行用 sparkle。
  [disclosureIcon, 'api', 'terminal'],
  [disclosureIcon, 'code', 'code'],
  [terminalRowIcon, 'code', 'terminal'],
  [terminalRowIcon, 'sparkle', 'terminal', 'regular'],
  [disclosureIcon, 'terminal', 'terminal'],
  [triggerIcon, 'terminal', 'terminal'],
  [disclosureIcon, 'search', 'search'],
  [disclosureIcon, 'agents', 'team'],
  [disclosureIcon, 'checklist', 'attach'],
  [disclosureIcon, 'question', 'excl'],
  [disclosureIcon, 'clock', 'coffee'],
  [disclosureIcon, 'skill', 'star'],
  [disclosureIcon, 'cordis-plugin', 'gear'],
  [disclosureIcon, 'hub', 'code'],
  [disclosureIcon, 'deliver-doc', 'attach', 'regular'],
  [disclosureIcon, 'globe', 'search'],
  [disclosureIcon, 'plan', 'attach'],
  [disclosureIcon, 'sparkle', 'tool', 'regular'],
  [disclosureIcon, 'info', 'unknown'],
  ["[data-row-key^='session:']", 'archive', 'chest'],
  ["[data-row-key^='session:']", 'pin', 'star'],
]

function buildCss(): string {
  return `
/* ---- Windows 桌面版标题栏与内容角:像素主题下取消左上 16px 圆角,保持方角木框一致 ---- */
html[data-windows-titlebar]:has(body[${ATTR}]) { --dsh-windows-content-radius: 0px; }
html[data-windows-titlebar] body[${ATTR}] .yp-wb-cap { background: var(--dsw-specific-sidebar-fill); }

/* ---- 像素字体(仅换 UI 字体变量;代码字体保持等宽可读) ---- */
body[${ATTR}][${FONT_ATTR}] {
  --dsw-font-family: 'Fusion Pixel 12px Proportional SC', -apple-system, BlinkMacSystemFont,
    'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', Helvetica, Arial, sans-serif;
}

/* ---- 游戏光标:箭头默认、手型点按、输入区还原文本卡尺 ---- */
body[${ATTR}][${CURSOR_ATTR}] { cursor: url('${ASSET}/cursor-default.png') 2 2, auto; }
body[${ATTR}][${CURSOR_ATTR}] :is(a, button, [role='button'], [role='menuitem'], [role='option'], [role='tab'], label, select, summary) {
  cursor: url('${ASSET}/cursor-pointer.png') 12 2, pointer;
}
body[${ATTR}][${CURSOR_ATTR}] :is(input:not([type='checkbox']):not([type='radio']):not([type='range']), textarea, [contenteditable='true']) {
  cursor: text;
}

/* ---- 滚动条:方角木条(同步 --dsh-scrollbar-width 与透明轨道/角落,避免 Windows 下出现白色滚动条角) ---- */
body[${ATTR}] { --dsh-scrollbar-width: 10px; }
body[${ATTR}]::-webkit-scrollbar, body[${ATTR}] ::-webkit-scrollbar { width: 10px; height: 10px; }
body[${ATTR}]::-webkit-scrollbar-track, body[${ATTR}] ::-webkit-scrollbar-track,
body[${ATTR}]::-webkit-scrollbar-corner, body[${ATTR}] ::-webkit-scrollbar-corner { background: transparent; }
body[${ATTR}]::-webkit-scrollbar-thumb, body[${ATTR}] ::-webkit-scrollbar-thumb {
  border-radius: 0;
  border: 2px solid rgba(68, 18, 28, 0.35);
}

/* ---- 用户气泡 = 游戏对话框(两种模式都保留奶油底,文字压深) ---- */
body[${ATTR}] [class*='_userStack'] [class*='_bubble'] {
  border: 12px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 48 fill / 12px stretch;
  border-radius: 0;
  background: none;
  color: #44121C;
}

/* ---- 输入框 = 游戏 textBox(上缘切片按原图上沿 48 取,越界 64 会把木纹截成橙线并带出左侧阴影;
   双模式裁到 padding-box 防止底色渗出透明角) ---- */
body[${ATTR}] [data-composer-card] {
  border: 10px solid transparent;
  border-image: url('${ASSET}/textbox.png') 48 64 48 / 10px 10px 8px stretch;
  border-radius: 0;
  background-clip: padding-box;
  box-shadow: none;
}
body[${ATTR}]:not([data-ds-dark-theme]) [data-composer-card] {
  background: #FFEFC6;
  background-clip: padding-box;
}
body[${ATTR}]:not([data-ds-dark-theme]) [data-composer-card] [class*='_placeholder'] {
  color: #A97E4F;
}

/* ---- 弹层:DSH 0.3.0 的 MenuSurface([data-menu-material='translucent'])把
   role=listbox/menu 挪进了内层 viewport,直接把木框挂到外层 MenuSurface 并收掉原生
   _material 磨砂圆角壳,彻底消除外圈白边与嵌套双框;暗色用 40 32 32 32 裁掉素材内缘的
   浅奶油高亮像素(#ffe5ba/#ffd284),避免暗底出现刺眼白内边 ---- */
body[${ATTR}] [data-menu-material='translucent'] > [class*='_material'] { display: none; }
body[${ATTR}] [data-menu-backing] { border-radius: 0; }
body[${ATTR}] :is(
  [data-menu-material='translucent']:not([role='dialog']),
  :is([role='menu'], [role='listbox']):not([data-menu-material]):not([data-menu-material] *):not([role='dialog'] *)
) {
  border: 8px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 8px stretch;
  border-radius: 0;
  background: var(--dsw-specific-menu);
  background-clip: padding-box;
  box-shadow: none;
}
body[${ATTR}]:not([data-ds-dark-theme]) :is(
  [data-menu-material='translucent']:not([role='dialog']),
  :is([role='menu'], [role='listbox']):not([data-menu-material]):not([data-menu-material] *):not([role='dialog'] *)
) {
  border-image: url('${ASSET}/frame-menu.png') 48 fill / 8px stretch;
  background: #FCEBC5;
  background-clip: padding-box;
}
body[${ATTR}] [data-menu-material='translucent'] :is([role='menu'], [role='listbox']),
body[${ATTR}] [role='dialog'] [role='listbox'] {
  border: 0;
  border-image: none;
  box-shadow: none;
  background: transparent;
}
body[${ATTR}] [data-shortcut-modal='settings'] { box-sizing: border-box; }
body[${ATTR}] [role='dialog']:not(:has(> [class*='_stage'] > [class*='_mask'])):not([class*='_overlay']) {
  border: 12px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 12px stretch;
  border-radius: 0;
  background-clip: padding-box;
  box-shadow: none;
}
body[${ATTR}]:not([data-ds-dark-theme]) [role='dialog']:not(:has(> [class*='_stage'] > [class*='_mask'])):not([class*='_overlay']) {
  border-image: url('${ASSET}/frame-menu.png') 48 fill / 12px stretch;
  background: #FCEBC5;
  background-clip: padding-box;
}
/* ---- 原图预览弹层(ImageLightbox):外层 _backdrop 必须保持全透明且无边框，
   让 Windows/macOS 桌面端标题栏(var(--dsh-frame-chrome-top))保持原样不被木框和底色覆盖；
   仅对 _stage 内的预览图与关闭钮应用星露谷边框 ---- */
body[${ATTR}] [role='dialog']:has(> [class*='_stage'] > [class*='_mask']) {
  border: 0;
  border-image: none;
  background: transparent;
  box-shadow: none;
}
body[${ATTR}] [role='dialog']:has(> [class*='_stage'] > [class*='_mask']) > [class*='_stage'] > img[class*='_image'] {
  box-sizing: border-box;
  border: 8px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 8px stretch;
  border-radius: 0;
  background-clip: padding-box;
  box-shadow: 0 12px 36px rgba(30, 8, 10, 0.45);
}
body[${ATTR}] [role='dialog']:has(> [class*='_stage'] > [class*='_mask']) > [class*='_stage'] > button[class*='_close'] {
  box-sizing: border-box;
  border: 5px solid transparent;
  border-image: url('${ASSET}/frame-mini.png') 40 fill / 5px stretch;
  border-radius: 0;
  corner-shape: initial;
  background: #FCEBC5;
  background-clip: padding-box;
  color: #5B2B2A;
}
body[${ATTR}] [role='dialog']:has(> [class*='_stage'] > [class*='_mask']) > [class*='_stage'] > button[class*='_close']:hover {
  filter: brightness(1.06);
}
body[${ATTR}][data-ds-dark-theme] [role='dialog']:has(> [class*='_stage'] > [class*='_mask']) > [class*='_stage'] > button[class*='_close'] {
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 5px stretch;
  background: #33281D;
  background-clip: padding-box;
  color: #FFE9C0;
}

/* ---- 背景:羊皮纸纹理垫底(亮色;multiply 让 token 底色透出纹路)。
   挂 body:布局根的类名在打包后并不稳定,body 永远在 ---- */
body[${ATTR}]:not([data-ds-dark-theme]) {
  background-image: url('${ASSET}/parchment-tile.png');
  background-size: 560px;
  background-blend-mode: multiply;
}

/* ---- 空态:全景铺满整个内容区。中列自己被它的 overlay 子层完全盖住
   (实测:给中列上色只能透出来一层雾),所以中列与该子层一起上同一张背景,
   谁在上面画都是同一个效果;「里面有 hero」= 空态,会话视图自动还原 ---- */
/* 全景取中上段山景视野,底部不再放任何地面装饰(草地/草甸七版皆废,
   用户定案:去掉)。羊皮纸雾罩往下渐收,远景朦胧近景清晰 */
body[${ATTR}] [class*='_centerCol']:has([class*='_hero']) {
  background-image: linear-gradient(rgba(252, 235, 197, 0.42), rgba(239, 217, 167, 0.56) 55%, rgba(239, 217, 167, 0.6) 82%, rgba(239, 217, 167, 0.18) 97%), url('${ASSET}/panorama.png');
  background-size: auto, cover;
  background-position: center, center 30%;
  background-repeat: no-repeat;
  image-rendering: pixelated;
}
/* 夜=游戏式的蓝月色,不是黑蒙版——近黑的蒙版把白天的画压成一滩泥,
   蓝紫罩才让山谷读成"夜里的山谷"(太阳透出来正好像月亮) */
body[${ATTR}][data-ds-dark-theme] [class*='_centerCol']:has([class*='_hero']) {
  background-image: linear-gradient(rgba(21, 25, 56, 0.7), rgba(20, 24, 52, 0.8) 65%, rgba(26, 34, 86, 0.52) 97%), url('${ASSET}/panorama.png');
}
/* 空态的满幅容器让位(子层/孙层铺满且不透明;0.1.5-rc.2 又多套一层,
   不透明的会话根 _root 落到曾孙,所以清到第三层),更深处 composer 卡片等
   自己的底色不受影响 */
body[${ATTR}] [class*='_centerCol']:has([class*='_hero']) > *,
body[${ATTR}] [class*='_centerCol']:has([class*='_hero']) > * > *,
body[${ATTR}] [class*='_centerCol']:has([class*='_hero']) > * > * > * {
  background-color: transparent;
}

/* 行本身的伪元素留给拖放指示线。仅在状态槽空闲时显示金星。 */
body[${ATTR}] [data-row-key^='session:'][aria-selected='true'] > [class*='_slot']:first-child:not(:has([data-state], [data-slot-item] > *, [data-session-schedule-mark], [data-liveshare-fork-marker]))::before {
  content: '';
  width: 13px;
  height: 13px;
  background: url('${ASSET}/deco-star.png') center / contain no-repeat;
  image-rendering: pixelated;
  pointer-events: none;
}
body[${ATTR}] [class*='_matrix'][data-state='ongoing'] { --dsh-state-ongoing: #E08914; }

/* 0.3.0-rc.4 的 StateDot 在慢帧后会暂停三层动画并重设相位。
   保留原有轨道和静态弧角，仅让外层匀速转动，避免校时打断旋转。 */
@keyframes yp-sv-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: no-preference) {
  body[${ATTR}] [data-state='ongoing'] > [class*='_spinnerRotor'] {
    animation: yp-sv-spin 1.5s linear infinite;
  }
  body[${ATTR}] [data-state='ongoing'] [class*='_spinnerClip'] > [class*='_spinnerArc'] {
    animation: none;
    will-change: auto;
  }
}

/* ---- 新会话按钮:游戏绿加号(展开态贴在居中文字左侧,折叠/标题栏窄钮放按钮居中) ---- */
body[${ATTR}] button[class*='_newSession'] svg { display: none; }
body[${ATTR}] button[class*='_newSession']:has([class*='_newSessionLabel']) [class*='_newSessionContent']::before,
body[${ATTR}] button[class*='_newSession']:not(:has([class*='_newSessionLabel']))::before {
  content: '';
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  background-image: url('${ASSET}/deco-plus.png');
  background-position: center;
  background-size: contain;
  background-repeat: no-repeat;
  image-rendering: pixelated;
}

/* 仅替换发送箭头与停止方块，保留宿主的发送进度和继续按钮。 */
body[${ATTR}] [data-composer-card] button[class*='_primary'] > svg:has(> rect, > path:only-child) { display: none; }
body[${ATTR}] [data-composer-card] button[class*='_primary']:has(> svg > :where(path:only-child, rect))::before {
  content: '';
  width: 17px;
  height: 19px;
  background: url('${ASSET}/deco-send.png') center / contain no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] [data-composer-card] button[class*='_primary']:has(> svg > rect)::before {
  background-image: url('${ASSET}/deco-stop.png');
  width: 15px;
  height: 15px;
}

/* ---- composer 左下两钮:0.1.3 起原生共用 css.add 类,只有 aria-label 区分
   (指令 / 添加附件),再套同一颗加号就是两个一样的图标看不出差别——按
   aria-label 前缀分流:指令=遗失的书(手册)、附件=食谱卷轴(一份文件) ---- */
body[${ATTR}] [data-composer-card] button[class*='_add'] svg { display: none; }
body[${ATTR}] [data-composer-card] button[class*='_add']::before {
  content: '';
  width: 16px;
  height: 16px;
  background: url('${ASSET}/deco-plus.png') center / contain no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] [data-composer-card] button[class*='_add'][aria-label^='指令']::before,
body[${ATTR}] [data-composer-card] button[class*='_add'][aria-label^='Commands']::before {
  background-image: url('${ASSET}/deco-command.png');
}
body[${ATTR}] [data-composer-card] button[class*='_add'][aria-label^='添加附件']::before,
body[${ATTR}] [data-composer-card] button[class*='_add'][aria-label^='Add attachment']::before {
  background-image: url('${ASSET}/deco-attach.png');
}

/* ---- 工作区搜索钮:蓝镜片放大镜 ---- */
body[${ATTR}] button[class*='_searchButton'] svg { display: none; }
body[${ATTR}] button[class*='_searchButton']::before {
  content: '';
  width: 16px;
  height: 16px;
  background: url('${ASSET}/deco-search.png') center / contain no-repeat;
  image-rendering: pixelated;
}

/* ---- 侧栏图标补全(要换就整排换):视图选项=三滑杆、添加工作区=宝箱、
   收起/打开侧边栏=面板图标(0.2.2 中文标签改为「打开侧边栏」,同时兼容英文与
   Windows/macOS 桌面端;Web 折叠窄轨保留鲸鱼图标,悬停再换面板图标)。
   注意:不把不同选择器和 shorthand background 混在同一个 :is() 里,避免拉高优先级盖掉图标 ---- */
body[${ATTR}] :is(button[aria-label='视图选项'], button[aria-label='View options'], button[aria-label='添加工作区'], button[aria-label='Add workspace'], button[aria-label='搜索会话'], button[aria-label='Search sessions']) svg { display: none; }
body[${ATTR}] :is(button[aria-label='视图选项'], button[aria-label='View options'], button[aria-label='添加工作区'], button[aria-label='Add workspace'], button[aria-label='搜索会话'], button[aria-label='Search sessions'])::before {
  content: '';
  width: 16px;
  height: 16px;
  background-position: center;
  background-size: contain;
  background-repeat: no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] :is(button[aria-label='视图选项'], button[aria-label='View options'])::before { background-image: url('${ASSET}/deco-sliders.png'); }
body[${ATTR}] :is(button[aria-label='添加工作区'], button[aria-label='Add workspace'])::before { background-image: url('${ASSET}/deco-chest.png'); }
body[${ATTR}] :is(button[aria-label='搜索会话'], button[aria-label='Search sessions'])::before { background-image: url('${ASSET}/deco-search.png'); }
/* SidebarRoot.module.css 在 Windows 折叠态用高优先级给 .panelIcon 设 display:inline,此处强制隐藏原生 SVG 防双图标 */
body[${ATTR}] :is(button[aria-label='收起侧边栏'], button[aria-label='展开侧边栏'], button[aria-label='Collapse sidebar']) svg,
body[${ATTR}] button[data-sidebar-toggle]:not(:has([class*='_railMark'])) svg { display: none !important; }
body[${ATTR}] :is(button[aria-label='收起侧边栏'], button[aria-label='展开侧边栏'], button[aria-label='Collapse sidebar'])::before,
body[${ATTR}] button[data-sidebar-toggle]:not(:has([class*='_railMark']))::before {
  content: '';
  width: 16px;
  height: 16px;
  background-image: url('${ASSET}/deco-panel.png');
  background-position: center;
  background-size: contain;
  background-repeat: no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] button[data-sidebar-toggle]:has([class*='_railMark']):hover svg[class*='_panelIcon'] { display: none !important; }
body[${ATTR}] button[data-sidebar-toggle]:has([class*='_railMark']):hover::before {
  content: '';
  width: 16px;
  height: 16px;
  background-image: url('${ASSET}/deco-panel.png');
  background-position: center;
  background-size: contain;
  background-repeat: no-repeat;
  image-rendering: pixelated;
}

/* Native controls are tagged by stardew-icons.ts, not by menu position or
   SVG paths. Unknown menus keep their native icons and check marks. */
body[${ATTR}] [data-yp-sv-icon] > svg:not([class*='_check']):not([class*='_chevron']),
body[${ATTR}] [class*='_itemIcon'][data-yp-sv-icon] svg { display: none; }
body[${ATTR}] [data-subagent-action] [data-yp-sv-icon] [class*='_activitySlot'] > svg { display: none; }
body[${ATTR}] [class*='_panelGlyph'][data-yp-sv-icon] svg { display: none; }
body[${ATTR}] [data-yp-sv-icon]::before {
  content: '';
  display: block;
  flex: 0 0 16px;
  width: 16px;
  height: 16px;
  background: center / contain no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] [class*='_itemIcon'][data-yp-sv-icon] { width: 16px; height: 16px; }
body[${ATTR}] button[role='menuitem'][data-yp-sv-preset]::before {
  align-self: flex-start;
  margin-top: 2px;
}
body[${ATTR}] [data-yp-sv-preset] [class*='_itemDesc'] { color: #7A4632; }
body[${ATTR}][data-ds-dark-theme] [data-yp-sv-preset] [class*='_itemDesc'] { color: #DFC298; }
body[${ATTR}] [data-yp-sv-icon='deco-junimo']::before { background-image: url('${ASSET}/deco-junimo.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-gear']::before { background-image: url('${ASSET}/deco-gear.png'); }
body[${ATTR}] [data-yp-sv-icon='preset-lite']::before { background-image: url('${ASSET}/preset-lite.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-team']::before { background-image: url('${ASSET}/deco-team.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-chest']::before { background-image: url('${ASSET}/deco-chest.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-chest-open']::before { background-image: url('${ASSET}/deco-chest-open.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-command']::before { background-image: url('${ASSET}/deco-command.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-plus']::before { background-image: url('${ASSET}/deco-plus.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-coffee']::before { background-image: url('${ASSET}/deco-coffee.png'); }
body[${ATTR}] [class*='_panelGlyph'][data-yp-sv-icon='deco-coffee']::before { width: 18px; height: 18px; flex-basis: 18px; }
body[${ATTR}] [data-yp-sv-icon='deco-tokens']::before { background-image: url('${ASSET}/deco-tokens.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-hammer']::before { background-image: url('${ASSET}/deco-hammer.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-edit']::before { background-image: url('${ASSET}/deco-edit.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-attach']::before { background-image: url('${ASSET}/deco-attach.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-mail']::before { background-image: url('${ASSET}/deco-mail.png'); }
body[${ATTR}] [class*='_panelGlyph'][data-yp-sv-icon='deco-mail']::before { width: 18px; height: 18px; flex-basis: 18px; }
body[${ATTR}] [data-yp-sv-icon='deco-star']::before { background-image: url('${ASSET}/deco-star.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-stop']::before { background-image: url('${ASSET}/deco-stop.png'); }
body[${ATTR}] [data-yp-sv-icon='deco-nav-7']::before { background-image: url('${ASSET}/deco-nav-7.png'); }
body[${ATTR}] [class*='_panelGlyph'][data-yp-sv-icon='deco-nav-7']::before { width: 18px; height: 18px; flex-basis: 18px; }
body[${ATTR}] [data-yp-sv-icon='deco-search']::before { background-image: url('${ASSET}/deco-search.png'); }
body[${ATTR}] [class*='_panelGlyph'][data-yp-sv-icon='deco-search']::before { width: 18px; height: 18px; flex-basis: 18px; }
body[${ATTR}] [data-slot='conversation.session.header.actions'] [class*='_activitySlot'][data-yp-sv-icon] > svg { display: none; }
body[${ATTR}] [data-slot='conversation.session.header.actions'] [class*='_activitySlot'][data-yp-sv-icon]::before { width: 14px; height: 14px; flex-basis: 14px; }
body[${ATTR}] [data-slot='conversation.session.header.actions'] [class*='_activitySlot'][data-yp-sv-icon]:has([data-state='ongoing'])::before { display: none; }
body[${ATTR}] [data-session-schedule-mark][data-yp-sv-icon]::before { width: 14px; height: 14px; flex-basis: 14px; }
/* 自动审查用蓝鸡(perm-view.png)，仅可查看用棕鸡(perm-auto.png) */
body[${ATTR}] [data-yp-sv-icon='perm-auto']::before { background-image: url('${ASSET}/perm-view.png'); }
body[${ATTR}] [data-yp-sv-icon='perm-view']::before { background-image: url('${ASSET}/perm-auto.png'); }
body[${ATTR}] [data-yp-sv-icon='perm-write']::before { background-image: url('${ASSET}/perm-write.png'); }
body[${ATTR}] [data-yp-sv-icon='perm-full']::before { background-image: url('${ASSET}/perm-full.png'); }

/* The new global Plugins row is a native PanelRow. Its SVG is still the
   official four-loop mark; give the semantic row a Stardew command-scroll
   icon in both expanded and collapsed sidebar states. */
body[${ATTR}] button[aria-label='插件'] [class*='_panelGlyph'] svg,
body[${ATTR}] button[aria-label='Plugins'] [class*='_panelGlyph'] svg { display: none; }
body[${ATTR}] button[aria-label='插件'] [class*='_panelGlyph']::before,
body[${ATTR}] button[aria-label='Plugins'] [class*='_panelGlyph']::before {
  content: '';
  display: block;
  width: 18px;
  height: 18px;
  background: url('${ASSET}/deco-command.png') center / contain no-repeat;
  image-rendering: pixelated;
}

/* 0.1.5+ 原生右侧栏的展开/收起钮(alpha:「展开/收起侧栏」;0.2.x:「展开/收起右侧边栏」;0.3.0:「打开/收起右侧边栏」+ [data-sidebar-right-expand])与旧工作台角钮:同一颗面板图标,右向就镜像 */
body[${ATTR}] :is(button[data-sidebar-right-expand], button[aria-label='展开侧栏'], button[aria-label='收起侧栏'], button[aria-label='打开右侧边栏'], button[aria-label='Open right sidebar'], button[aria-label='展开右侧边栏'], button[aria-label='收起右侧边栏'], button[aria-label='Close right sidebar'], button[aria-label='Collapse right sidebar'], .yp-wbcorner) svg { display: none; }
body[${ATTR}] :is(button[data-sidebar-right-expand], button[aria-label='展开侧栏'], button[aria-label='收起侧栏'], button[aria-label='打开右侧边栏'], button[aria-label='Open right sidebar'], button[aria-label='展开右侧边栏'], button[aria-label='收起右侧边栏'], button[aria-label='Close right sidebar'], button[aria-label='Collapse right sidebar'], .yp-wbcorner)::before {
  content: '';
  width: 16px;
  height: 16px;
  background: url('${ASSET}/deco-panel.png') center / contain no-repeat;
  image-rendering: pixelated;
  transform: scaleX(-1);
}
body[${ATTR}] .yp-wbcorner.is-open::before { filter: drop-shadow(0 0 3px rgba(224, 137, 20, .9)); }
/* 0.3.0 原生会话面板触发钮([data-session-panel-toggle]):空闲态替换三横线为经典任务感叹号,运行态灵动岛换像素图标+木色方框 */
body[${ATTR}] button[data-session-panel-toggle] { border-radius: 0; }
body[${ATTR}] button[data-session-panel-toggle] [class*='_glyph'] svg { display: none; }
body[${ATTR}] button[data-session-panel-toggle] [class*='_glyph'] > * {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
body[${ATTR}] button[data-session-panel-toggle] [class*='_glyph'] > *::before {
  content: '';
  display: block;
  width: 15px;
  height: 15px;
  background: url('${ASSET}/deco-excl.png') center / contain no-repeat;
  image-rendering: pixelated;
  filter: sepia(1) brightness(.55) saturate(.8);
}
body[${ATTR}] button[data-session-panel-toggle]:is([aria-expanded='true'], [data-running]) [class*='_glyph'] > *::before { filter: none; }
body[${ATTR}][data-ds-dark-theme] button[data-session-panel-toggle] [class*='_glyph'] > *::before { filter: sepia(1) brightness(1.15) saturate(.75); }
body[${ATTR}][data-ds-dark-theme] button[data-session-panel-toggle]:is([aria-expanded='true'], [data-running]) [class*='_glyph'] > *::before { filter: none; }
body[${ATTR}] button[data-session-panel-toggle][data-running] {
  background: rgba(224, 137, 20, .14);
  color: #5a3a24;
}
body[${ATTR}][data-ds-dark-theme] button[data-session-panel-toggle][data-running] {
  background: rgba(224, 137, 20, .18);
  color: #f0d7a8;
}
body[${ATTR}] button[data-session-panel-toggle][data-running] [class*='_glow'] {
  box-shadow: inset 0 0 0 1px #8c4d24;
  color: #E08914;
}
body[${ATTR}][data-ds-dark-theme] button[data-session-panel-toggle][data-running] [class*='_glow'] {
  box-shadow: inset 0 0 0 1px #b3743d;
  color: #F6A828;
}
body[${ATTR}] button[data-session-panel-toggle] [class*='_icon']:has(:is(
  [data-plugin='@deepseek-ai/dsh-client-ui-jobs'],
  [data-plugin='@deepseek-ai/dsh-client-ui-subagent'],
  [data-plugin='@deepseek-ai/dsh-client-ui-agent-team'],
  [data-plugin='@deepseek-ai/dsh-client-ui-sidechat'],
  [data-plugin='@deepseek-ai/dsh-experimental-client-ui-sidechat'],
  [data-plugin='@deepseek-ai/dsh-experimental-client-ui-forge'],
  [data-plugin='@deepseek-ai/dsh-cua']
)) svg { display: none; }
body[${ATTR}] button[data-session-panel-toggle] [class*='_icon']:has(:is(
  [data-plugin='@deepseek-ai/dsh-client-ui-jobs'],
  [data-plugin='@deepseek-ai/dsh-client-ui-subagent'],
  [data-plugin='@deepseek-ai/dsh-client-ui-agent-team'],
  [data-plugin='@deepseek-ai/dsh-client-ui-sidechat'],
  [data-plugin='@deepseek-ai/dsh-experimental-client-ui-sidechat'],
  [data-plugin='@deepseek-ai/dsh-experimental-client-ui-forge'],
  [data-plugin='@deepseek-ai/dsh-cua']
))::before {
  content: '';
  display: block;
  width: 15px;
  height: 15px;
  background-position: center;
  background-size: contain;
  background-repeat: no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] button[data-session-panel-toggle] [class*='_icon']:has([data-plugin='@deepseek-ai/dsh-client-ui-jobs'])::before { background-image: url('${ASSET}/deco-hammer.png'); }
body[${ATTR}] button[data-session-panel-toggle] [class*='_icon']:has(:is([data-plugin='@deepseek-ai/dsh-client-ui-subagent'], [data-plugin='@deepseek-ai/dsh-client-ui-agent-team']))::before { background-image: url('${ASSET}/deco-team.png'); }
body[${ATTR}] button[data-session-panel-toggle] [class*='_icon']:has(:is([data-plugin='@deepseek-ai/dsh-client-ui-sidechat'], [data-plugin='@deepseek-ai/dsh-experimental-client-ui-sidechat']))::before { background-image: url('${ASSET}/deco-mail.png'); }
body[${ATTR}] button[data-session-panel-toggle] [class*='_icon']:has([data-plugin='@deepseek-ai/dsh-experimental-client-ui-forge'])::before { background-image: url('${ASSET}/deco-search.png'); }
body[${ATTR}] button[data-session-panel-toggle] [class*='_icon']:has([data-plugin='@deepseek-ai/dsh-cua'])::before { background-image: url('${ASSET}/deco-gear.png'); }
/* 活动面板角钮:任务感叹号(深棕,开面板/有脉冲时点亮成任务黄) */
body[${ATTR}] .yp-act-btn svg { display: none; }
body[${ATTR}] .yp-act-btn::before {
  content: '';
  width: 15px;
  height: 15px;
  background: url('${ASSET}/deco-excl.png') center / contain no-repeat;
  image-rendering: pixelated;
  filter: sepia(1) brightness(.55) saturate(.8);
}
body[${ATTR}] .yp-act-btn:is(.is-open, .is-pulse)::before { filter: none; }
body[${ATTR}][data-ds-dark-theme] .yp-act-btn::before { filter: sepia(1) brightness(1.15) saturate(.75); }
body[${ATTR}][data-ds-dark-theme] .yp-act-btn:is(.is-open, .is-pulse)::before { filter: none; }
body[${ATTR}] .yp-act-badge { background: #b3402e; font-family: inherit; }
/* 快报抽屉:木框 + 奶油底;分区标题用木框橙,状态药丸走游戏配色 */
body[${ATTR}] .yp-act-panel {
  border: 12px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 48 fill / 12px stretch;
  border-radius: 0;
  box-shadow: 8px 8px 0 rgba(60, 30, 20, .28);
  background: none;
  background-clip: padding-box;
}
body[${ATTR}]:not([data-ds-dark-theme]) .yp-act-panel { background: #fdf3d8; background-clip: padding-box; }
body[${ATTR}][data-ds-dark-theme] .yp-act-panel {
  background: #2b1e14;
  background-clip: padding-box;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 12px stretch;
}
body[${ATTR}] .yp-act-title, body[${ATTR}] .yp-act-section-head { color: #7A4632; font-weight: 600; }
body[${ATTR}][data-ds-dark-theme] .yp-act-title, body[${ATTR}][data-ds-dark-theme] .yp-act-section-head { color: #E8B36A; }
body[${ATTR}] .yp-act-section-head:hover { background: rgba(224, 137, 20, .16); border-radius: 0; }
body[${ATTR}] .yp-act-chev { color: #a0774a; }
body[${ATTR}][data-ds-dark-theme] .yp-act-chev { color: #c9a05e; }
body[${ATTR}] .yp-act-count { color: #a0774a; }
body[${ATTR}][data-ds-dark-theme] .yp-act-count { color: #c9a05e; }
body[${ATTR}] .yp-act-none { color: #a98f6d; }
body[${ATTR}][data-ds-dark-theme] .yp-act-none { color: #9a8a6d; }
body[${ATTR}] .yp-act-jobrow, body[${ATTR}] .yp-act-filerow { color: #5a3a24; border-radius: 0; }
body[${ATTR}][data-ds-dark-theme] .yp-act-jobrow, body[${ATTR}][data-ds-dark-theme] .yp-act-filerow { color: #e8d9b8; }
body[${ATTR}] .yp-act-filerow:hover, body[${ATTR}] button.yp-act-jobrow:hover { background: rgba(224, 137, 20, .16); }
body[${ATTR}] .yp-act-jump { color: #a0774a; }
body[${ATTR}][data-ds-dark-theme] .yp-act-jump { color: #9a8a6d; }
body[${ATTR}] .yp-act-filedir, body[${ATTR}] .yp-act-filetime { color: #a98f6d; }
body[${ATTR}][data-ds-dark-theme] .yp-act-filedir, body[${ATTR}][data-ds-dark-theme] .yp-act-filetime { color: #9a8a6d; }
body[${ATTR}] .yp-act-close { color: #7A4632; border-radius: 0; }
body[${ATTR}][data-ds-dark-theme] .yp-act-close { color: #E8B36A; }
body[${ATTR}] .yp-act-close:hover { background: rgba(224, 137, 20, .2); color: #44121C; }
body[${ATTR}][data-ds-dark-theme] .yp-act-close:hover { color: #2b1e14; }
body[${ATTR}] .yp-act-pill { border-radius: 0; box-shadow: inset 0 0 0 1px rgba(122, 74, 43, .35); }
body[${ATTR}] .yp-act-pill-running { background: rgba(80, 170, 60, .25); color: #2f7a1e; }
body[${ATTR}][data-ds-dark-theme] .yp-act-pill-running { color: #8fd45a; }
body[${ATTR}] .yp-act-pill-completed { background: rgba(120, 170, 220, .25); color: #2f5a8a; }
body[${ATTR}][data-ds-dark-theme] .yp-act-pill-completed { color: #8ab4e0; }
body[${ATTR}] .yp-act-pill-failed, body[${ATTR}] .yp-act-pill-killed { background: rgba(190, 60, 40, .22); color: #b3402e; }
body[${ATTR}][data-ds-dark-theme] .yp-act-pill-failed, body[${ATTR}][data-ds-dark-theme] .yp-act-pill-killed { color: #e08070; }
/* 改动提示牌:奶油底木框边的小胶囊;暗色深棕底琥珀字 */
body[${ATTR}] .yp-diffpill { border-radius: 0; background: #fdf3d8; border: 2px solid #a0774a; box-shadow: 3px 3px 0 rgba(60, 30, 20, .22); color: #7A4632; }
body[${ATTR}] .yp-diffpill:hover { background: #f6e9c6; color: #5a3a24; }
body[${ATTR}] .yp-diffpill-add { color: #2f7a1e; }
body[${ATTR}] .yp-diffpill-del { color: #b3402e; }
body[${ATTR}][data-ds-dark-theme] .yp-diffpill { background: #2b1e14; border-color: #6b4a2f; box-shadow: 3px 3px 0 rgba(0, 0, 0, .45); color: #E8B36A; }
body[${ATTR}][data-ds-dark-theme] .yp-diffpill:hover { background: #3a2a1c; color: #ffd9a0; }
body[${ATTR}][data-ds-dark-theme] .yp-diffpill-add { color: #8fd45a; }
body[${ATTR}][data-ds-dark-theme] .yp-diffpill-del { color: #e08070; }

/* ---- 官方工作区改动/交付卡片:rc.1把每轮文件变化放进新的 data-changed-files
   卡片。它们原生使用圆角中性卡，在像素木框场景中需要沿用同一套边框和层次。 */
body[${ATTR}] [data-changed-files], body[${ATTR}] [data-presented-file] {
  border: 6px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 6px stretch;
  border-radius: 0;
  background: #FFF4D2;
  background-clip: padding-box;
  color: #5B2B2A;
  box-shadow: 4px 4px 0 rgba(60, 30, 20, .2);
  overflow: hidden;
}
body[${ATTR}] [data-changed-files] button,
body[${ATTR}] [data-presented-file] button { border-radius: 0; }
body[${ATTR}] [data-changed-files] [class*='header'],
body[${ATTR}] [data-changed-files] [class*='list'],
body[${ATTR}] [data-presented-file] { border-color: #D1A66B; }
body[${ATTR}] [data-changed-files] [class*='header'],
body[${ATTR}] [data-changed-files] [class*='tile'],
body[${ATTR}] [data-presented-file] [class*='fileIcon'] { background: #F8E7BC; color: #5B2B2A; }
body[${ATTR}] [data-changed-files] [class*='_tile'],
body[${ATTR}] [data-presented-file] [class*='_fileIcon'] { border-radius: 0; }
body[${ATTR}] [data-tool] [data-terminal] { --dsl-terminal-radius: 0px; }
body[${ATTR}] [data-changed-files] [class*='title'],
body[${ATTR}] [data-presented-file] [class*='fileName'] { color: #5B2B2A; font-weight: 700; }
body[${ATTR}] [data-changed-files] [class*='stat'],
body[${ATTR}] [data-changed-files] [class*='path'],
body[${ATTR}] [data-changed-files] [class*='counts'],
body[${ATTR}] [data-presented-file] [class*='description'] { color: #8A5A3C; }
body[${ATTR}] [data-changed-files] [class*='row']:hover,
body[${ATTR}] [data-changed-files] [class*='header']:hover,
body[${ATTR}] [data-changed-files] [class*='toggle']:hover,
body[${ATTR}] [data-presented-file]:hover { background-color: #F2D99E; }
body[${ATTR}] [data-changed-files] [class*='added'] { color: #2F7A1E; }
body[${ATTR}] [data-changed-files] [class*='deleted'] { color: #B3402E; }
body[${ATTR}][data-ds-dark-theme] [data-changed-files],
body[${ATTR}][data-ds-dark-theme] [data-presented-file] {
  background: #2B1E14;
  background-clip: padding-box;
  color: #F3E2B6;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 6px stretch;
  box-shadow: 4px 4px 0 rgba(0, 0, 0, .45);
}
body[${ATTR}][data-ds-dark-theme] [data-changed-files] [class*='header'],
body[${ATTR}][data-ds-dark-theme] [data-changed-files] [class*='tile'],
body[${ATTR}][data-ds-dark-theme] [data-presented-file] [class*='fileIcon'] { background: #3A2A1C; border-color: #6B4A2F; color: #F3E2B6; }
body[${ATTR}][data-ds-dark-theme] [data-changed-files] [class*='title'],
body[${ATTR}][data-ds-dark-theme] [data-presented-file] [class*='fileName'] { color: #F3E2B6; }
body[${ATTR}][data-ds-dark-theme] [data-changed-files] [class*='stat'],
body[${ATTR}][data-ds-dark-theme] [data-changed-files] [class*='path'],
body[${ATTR}][data-ds-dark-theme] [data-changed-files] [class*='counts'],
body[${ATTR}][data-ds-dark-theme] [data-presented-file] [class*='description'] { color: #C9A66B; }
body[${ATTR}][data-ds-dark-theme] [data-changed-files] [class*='row']:hover,
body[${ATTR}][data-ds-dark-theme] [data-changed-files] [class*='header']:hover,
body[${ATTR}][data-ds-dark-theme] [data-changed-files] [class*='toggle']:hover,
body[${ATTR}][data-ds-dark-theme] [data-presented-file]:hover { background-color: #493524; }
body[${ATTR}][data-ds-dark-theme] [data-changed-files] [class*='added'] { color: #8FD45A; }
body[${ATTR}][data-ds-dark-theme] [data-changed-files] [class*='deleted'] { color: #E08070; }

/* ---- 官方轮次导航:0.1.7 的预览卡片也换成同一套木框,否则悬停导航点
   时会从星露谷画面里跳出一张圆角白卡。导航点沿用官方的虚拟列表和
   ui-optimize 的涟漪宽度,这里只补像素色与卡片内的两级文字。 ---- */
body[${ATTR}] nav:has([class*='_marks']) > [role='tooltip'][class*='_preview'] {
  border: 6px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 6px stretch;
  border-radius: 0;
  background: #FFF4D2;
  background-clip: padding-box;
  box-shadow: 5px 5px 0 rgba(60, 30, 20, .24);
  color: #5B2B2A;
}
body[${ATTR}] nav:has([class*='_marks']) > [role='tooltip'] [class*='_previewPrompt'] {
  color: #5B2B2A;
  font-weight: 600;
}
body[${ATTR}] nav:has([class*='_marks']) > [role='tooltip'] [class*='_previewResponse'] {
  color: #A0774A;
}
body[${ATTR}] nav:has([class*='_marks']) > [role='tooltip'] .yp-rail-tip-time {
  color: #8A5A3C;
  font-weight: 600;
  opacity: 1;
}
body[${ATTR}] nav:has([class*='_marks']) [class*='_mark']::before {
  border-radius: 0;
  background: #A0774A;
}
body[${ATTR}] nav:has([class*='_marks']) [class*='_markActive']::before,
body[${ATTR}] nav:has([class*='_marks']) [class*='_markPreview']::before {
  background: #E08914;
}
body[${ATTR}][data-ds-dark-theme] nav:has([class*='_marks']) > [role='tooltip'][class*='_preview'] {
  background: #2B1E14;
  background-clip: padding-box;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 6px stretch;
  box-shadow: 5px 5px 0 rgba(0, 0, 0, .45);
  color: #F3E2B6;
}
body[${ATTR}][data-ds-dark-theme] nav:has([class*='_marks']) > [role='tooltip'] [class*='_previewPrompt'] { color: #F3E2B6; }
body[${ATTR}][data-ds-dark-theme] nav:has([class*='_marks']) > [role='tooltip'] [class*='_previewResponse'] { color: #C9A66B; }
body[${ATTR}][data-ds-dark-theme] nav:has([class*='_marks']) > [role='tooltip'] .yp-rail-tip-time { color: #E8B36A; }
body[${ATTR}][data-ds-dark-theme] nav:has([class*='_marks']) [class*='_mark']::before { background: #C9A66B; }
body[${ATTR}][data-ds-dark-theme] nav:has([class*='_marks']) [class*='_markActive']::before,
body[${ATTR}][data-ds-dark-theme] nav:has([class*='_marks']) [class*='_markPreview']::before { background: #E8B36A; }

/* ---- 工作区的文件夹 → 金色宝箱,开/合跟随行的展开态(projectRow 即
   treeitem,带 aria-expanded)。⚠️_folder 有两种 DOM 形态:侧栏行是
   「span._folder 包 svg」,空态名牌(HeroShell)把 _folder 直接标在
   svg 上——所以必须用 color:transparent 隐形(svg 走 currentColor,
   两种形态都熄灭),display:none 只能盖住前者,名牌会原生叠箱子花屏 ---- */
body[${ATTR}] :is(svg[class*='_folder'], [role='treeitem'] [class*='_slot'][class*='_folder']),
body[${ATTR}] [data-project-folder]:not([data-unavailable]) [class*='_folderIcon'] {
  color: transparent;
  background: url('${ASSET}/deco-chest.png') center / auto 13px no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] [role='treeitem'][aria-expanded='true'] [class*='_slot'][class*='_folder'] {
  /* 开盖帧更高:让盖子"立起来"而不是同高缩窄 */
  background-image: url('${ASSET}/deco-chest-open.png');
  background-size: auto 15px;
}

/* ---- 0.3.0 会话信息面板([data-session-panel]):与弹层/快报抽屉统一使用 frame-menu 厚木框,
   覆盖原生 border-right:2px 与 scrollbar-gutter,避免出现白边与右下角缺口 ---- */
body[${ATTR}] [data-session-panel] {
  border: 12px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 48 fill / 12px stretch;
  border-radius: 0;
  background: #fdf3d8;
  background-clip: padding-box;
  box-shadow: 8px 8px 0 rgba(60, 30, 20, .28);
  scrollbar-gutter: auto;
  padding: 6px 8px;
}
body[${ATTR}][data-ds-dark-theme] [data-session-panel] {
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 12px stretch;
  background: #2b1e14;
  background-clip: padding-box;
  box-shadow: 8px 8px 0 rgba(0, 0, 0, .45);
}
body[${ATTR}] :is([data-session-panel-project], [data-session-panel-folder]):not([data-unavailable]) [data-row-part='icon'] > svg { display: none; }
body[${ATTR}] :is([data-session-panel-project], [data-session-panel-folder]):not([data-unavailable]) [data-row-part='icon']::before {
  content: '';
  display: block;
  width: 14px;
  height: 14px;
  background: url('${ASSET}/deco-chest.png') center / contain no-repeat;
  image-rendering: pixelated;
}
/* ---- 侧栏左下角设置/账号菜单钮:手绘像素齿轮(未登录态替换省略号,已登录保留用户头像)。
   ⚠️设置弹窗不是 portal——它和触发钮是兄弟节点,整个长在 _settingsArea 里,所以绝不能用裸的
   button:has(svg)。锁死 _trigger + (dialog 或 data-signed-out='true' 的 menu) ---- */
body[${ATTR}] [class*='_settingsArea'] button[class*='_trigger']:is([aria-haspopup='dialog'], [data-signed-out='true'][aria-haspopup='menu']) svg { display: none; }
body[${ATTR}] [class*='_settingsArea'] button[class*='_trigger']:is([aria-haspopup='dialog'], [data-signed-out='true'][aria-haspopup='menu'])::before {
  content: '';
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  background: url('${ASSET}/deco-gear.png') center / contain no-repeat;
  image-rendering: pixelated;
}

/* ---- 设置弹窗左侧导航:图标池按顺序循环(用户点单)。原生壳按 id
   硬编码四个图标、其余页全落默认齿轮(注册项没有 icon 字段),所以
   插件的十几页看着"全一样"——这里整列接管,8 个游戏物品图标 nth-child
   轮转,列表多长都不会连续撞款 ---- */
body[${ATTR}] [class*='_navList'] > [class*='_navCell'] [class*='_navIcon'] { display: none; }
body[${ATTR}] [class*='_navList'] > [class*='_navCell']::before {
  content: '';
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  background: center / contain no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] [class*='_navList'] > [class*='_navCell']:nth-child(8n+1)::before { background-image: url('${ASSET}/deco-nav-1.png'); }
body[${ATTR}] [class*='_navList'] > [class*='_navCell']:nth-child(8n+2)::before { background-image: url('${ASSET}/deco-nav-2.png'); }
body[${ATTR}] [class*='_navList'] > [class*='_navCell']:nth-child(8n+3)::before { background-image: url('${ASSET}/deco-nav-3.png'); }
body[${ATTR}] [class*='_navList'] > [class*='_navCell']:nth-child(8n+4)::before { background-image: url('${ASSET}/deco-nav-4.png'); }
body[${ATTR}] [class*='_navList'] > [class*='_navCell']:nth-child(8n+5)::before { background-image: url('${ASSET}/deco-nav-5.png'); }
body[${ATTR}] [class*='_navList'] > [class*='_navCell']:nth-child(8n+6)::before { background-image: url('${ASSET}/deco-nav-6.png'); }
body[${ATTR}] [class*='_navList'] > [class*='_navCell']:nth-child(8n+7)::before { background-image: url('${ASSET}/deco-nav-7.png'); }
body[${ATTR}] [class*='_navList'] > [class*='_navCell']:nth-child(8n+8)::before { background-image: url('${ASSET}/deco-nav-8.png'); }

/* ---- 开关 → 游戏选项菜单的音量滑块:轨道凹槽 + 橙把手,开=把手滑到
   右端,关=把手在左端且去饱和(游戏禁用滑块就是灰的,正好当关闭态) ---- */
body[${ATTR}] .yp-switch {
  width: 44px;
  height: 14px;
  border: none;
  border-radius: 0;
  padding: 0;
  position: relative;
  background: url('${ASSET}/deco-toggle-track.png') center / 44px 12px no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] .yp-switch .yp-knob {
  position: absolute;
  left: 0;
  top: 1px;
  width: 20px;
  height: 12px;
  border-radius: 0;
  background: url('${ASSET}/deco-toggle-knob.png') center / contain no-repeat;
  image-rendering: pixelated;
  filter: saturate(0.2) brightness(0.95);
  transform: none;
  transition: transform 0.16s, filter 0.16s;
}
body[${ATTR}] .yp-switch[aria-checked='true'] .yp-knob {
  /* 基础样式的勾选态会重设 background 和 translateX(16px),这里全量盖回 */
  background: url('${ASSET}/deco-toggle-knob.png') center / contain no-repeat;
  transform: translateX(24px);
  filter: none;
}
body[${ATTR}] .yp-switch:focus-visible { outline-offset: 2px; }
/* 原生 DSH Switch(插件页开关等):仅匹配 ui-primitives 的 Switch._switch,不误伤 TrajectoryToolbar 等带文字或 hidden 的 role=switch 控件 */
body[${ATTR}] button[role='switch'][class*='_switch']:not(.yp-switch):not([hidden]) {
  display: inline-flex;
  align-items: center;
  width: 44px;
  height: 14px;
  padding: 0;
  border: none;
  border-radius: 0;
  corner-shape: initial;
  background: url('${ASSET}/deco-toggle-track.png') center / 44px 12px no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] button[role='switch'][class*='_switch']:not(.yp-switch):not([hidden]) [class*='_thumb'] {
  display: block;
  width: 20px;
  height: 12px;
  border-radius: 0;
  corner-shape: initial;
  background: url('${ASSET}/deco-toggle-knob.png') center / contain no-repeat;
  image-rendering: pixelated;
  filter: saturate(0.2) brightness(0.95);
  transform: translateX(0);
  transition: transform 0.16s, filter 0.16s;
}
body[${ATTR}] button[role='switch'][class*='_switch']:not(.yp-switch):not([hidden])[aria-checked='false'] [class*='_thumb'] {
  background: url('${ASSET}/deco-toggle-knob.png') center / contain no-repeat;
}
body[${ATTR}] button[role='switch'][class*='_switch']:not(.yp-switch):not([hidden])[aria-checked='true'] [class*='_thumb'] {
  background: url('${ASSET}/deco-toggle-knob.png') center / contain no-repeat;
  transform: translateX(24px);
  filter: none;
}

/* ---- 自家设置卡片与输入控件:纯净木框(裁掉亮奶油内环,不留白边),控件统一像素方角 ---- */
body[${ATTR}] .yp-card {
  border-style: solid;
  border-color: transparent;
  border-width: 7px 6px 6px 6px;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 7px 6px 6px 6px stretch;
  border-radius: 0;
  background-clip: padding-box;
}
body[${ATTR}] .yp-chip,
body[${ATTR}] .yp-input,
body[${ATTR}] .yp-save,
body[${ATTR}] .yp-sr-doc-edit { border-radius: 0; }
body[${ATTR}] .yp-gitcard { border-radius: 0; }
body[${ATTR}] .yp-gitpop,
body[${ATTR}] .yp-gitmenu,
body[${ATTR}] .yp-gitpanel {
  border: 10px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 10px stretch;
  border-radius: 0;
  background-clip: padding-box;
  box-shadow: none;
}
body[${ATTR}]:not([data-ds-dark-theme]) .yp-gitpop,
body[${ATTR}]:not([data-ds-dark-theme]) .yp-gitmenu,
body[${ATTR}]:not([data-ds-dark-theme]) .yp-gitpanel {
  border-image: url('${ASSET}/frame-menu.png') 48 fill / 10px stretch;
  background: #FCEBC5;
  background-clip: padding-box;
}
body[${ATTR}] .yp-gitcommit,
body[${ATTR}] .yp-gitpush,
body[${ATTR}] .yp-gitmenu-filter,
body[${ATTR}] .yp-gitmenu-item,
body[${ATTR}] .yp-gitrow,
body[${ATTR}] .yp-gitbadge { border-radius: 0; }
body[${ATTR}] .yp-upd-btn,
body[${ATTR}] .yp-upd-badge,
body[${ATTR}] .yp-upd-bar,
body[${ATTR}] .yp-upd-fill { border-radius: 0; }
body[${ATTR}] .yp-upd-badge { background: rgba(122, 74, 43, .14); color: #7A4632; }
body[${ATTR}][data-ds-dark-theme] .yp-upd-badge { background: rgba(232, 179, 106, .18); color: #FFE9C0; }
body[${ATTR}] .yp-upd-badge.is-warn { background: rgba(224, 137, 20, .2); color: #8A4307; }
body[${ATTR}][data-ds-dark-theme] .yp-upd-badge.is-warn { background: rgba(247, 173, 49, .22); color: #FFC96E; }
body[${ATTR}] .yp-upd-btn-primary {
  border-color: #3D1A1C;
  background: #5B2B2A;
  color: #FFEBC4;
}
body[${ATTR}] .yp-upd-btn-primary:hover:not(:disabled) { background: #74423A; color: #FFF7E2; opacity: 1; }
body[${ATTR}][data-ds-dark-theme] .yp-upd-btn-primary {
  border-color: #B57520;
  background: #E8A33D;
  color: #2B1E14;
}
body[${ATTR}][data-ds-dark-theme] .yp-upd-btn-primary:hover:not(:disabled) { background: #FFC96E; color: #1F140C; opacity: 1; }
body[${ATTR}] .yp-upd-fill { background: linear-gradient(90deg, #E08914, #FFB84D); }
/* 工作台终端的 shell 选单与页签改名框:同一套木框 / 方角 */
body[${ATTR}] .yp-wb-termmenu {
  border: 8px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 48 fill / 8px stretch;
  border-radius: 0;
  box-shadow: none;
  background: #FCEBC5;
  background-clip: padding-box;
}
body[${ATTR}][data-ds-dark-theme] .yp-wb-termmenu {
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 8px stretch;
  background: var(--dsw-alias-bg-layer-3);
  background-clip: padding-box;
}
body[${ATTR}] .yp-wb-termmenu-item { border-radius: 0; }
body[${ATTR}] .yp-wb-termmenu-item:hover { background: rgba(224, 137, 20, .16); }
body[${ATTR}] .yp-wb-termrename { border-radius: 0; }

/* ---- 文件工作台:自家面板不在 DSH 的右栏 DOM 里,需要单独套木框。
   0.1.7 的原生右栏改过布局,工作台仍是固定层 .yp-wb;只给原生栏写规则
   会留下一个整块圆角浅色面板,把星露谷皮切成两半。 ---- */
body[${ATTR}] .yp-wb {
  box-sizing: border-box;
  border: 12px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 48 fill / 12px stretch;
  border-radius: 0;
  box-shadow: -8px 8px 0 rgba(60, 30, 20, .28);
  background: #FCEBC5;
  background-clip: padding-box;
  color: #5A3A24;
}
body[${ATTR}][data-ds-dark-theme] .yp-wb {
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 12px stretch;
  background: #2B1E14;
  background-clip: padding-box;
  color: #E8D9B8;
}
body[${ATTR}] .yp-wb-head { border-bottom: 1px solid rgba(122, 74, 43, .32); }
body[${ATTR}] .yp-wb-nav {
  border-top-color: rgba(122, 74, 43, .32);
  border-bottom-color: rgba(122, 74, 43, .32);
  background: rgba(122, 74, 43, .10);
}
body[${ATTR}] .yp-wb-navtab,
body[${ATTR}] .yp-wb-btn:not(.yp-wb-btn-primary) { border-radius: 0; color: #7A4632; }
body[${ATTR}] .yp-wb-navtab { border-right-color: rgba(122, 74, 43, .25); }
body[${ATTR}] .yp-wb-navtab[data-page] svg { display: none; }
body[${ATTR}] .yp-wb-navtab[data-page]::before {
  content: '';
  width: 15px;
  height: 15px;
  flex: 0 0 auto;
  background: center / contain no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] .yp-wb-navtab[data-page='files']::before { background-image: url('${ASSET}/deco-attach.png'); }
body[${ATTR}] .yp-wb-navtab[data-page='git']::before { background-image: url('${ASSET}/deco-hammer.png'); }
body[${ATTR}] .yp-wb-navtab[data-page='web']::before { background-image: url('${ASSET}/deco-search.png'); }
body[${ATTR}] .yp-wb-navtab[data-page='term']::before { background-image: url('${ASSET}/deco-terminal.png'); }
body[${ATTR}] .yp-wb-navtab[data-page='dlv']::before { background-image: url('${ASSET}/deco-chest.png'); }
body[${ATTR}] .yp-wb-navtab:hover,
body[${ATTR}] .yp-wb-btn:not(.yp-wb-btn-primary):hover { color: #44121C; background: rgba(224, 137, 20, .16); }
body[${ATTR}] .yp-wb-btn-primary {
  border: 1px solid #3D1A1C;
  border-radius: 0;
  background: #5B2B2A;
  color: #FFEBC4;
  font-weight: 600;
}
body[${ATTR}] .yp-wb-btn-primary:hover:not(:disabled) {
  background: #74423A;
  color: #FFF7E2;
  opacity: 1;
}
body[${ATTR}] .yp-wb-btn-primary:disabled {
  background: #D9BA84;
  color: #7A4632;
  border-color: rgba(91, 43, 42, .35);
  opacity: .78;
}
body[${ATTR}] .yp-wb-navtab[data-active='true'] {
  color: #44121C;
  background: #F0D290;
  box-shadow: inset 0 -2px #E08914;
}
body[${ATTR}] .yp-wb-input {
  border-radius: 0;
  border-color: rgba(122, 74, 43, .45);
  background: #FFEFC6;
  color: #44121C;
}
body[${ATTR}][data-ds-dark-theme] .yp-wb-input {
  border-color: #6B4A2F;
  background: #33261B;
  color: #F3E2B6;
}
body[${ATTR}] .yp-wb-seg { border-radius: 0; border-color: rgba(122, 74, 43, .38); background: rgba(122, 74, 43, .10); }
body[${ATTR}] .yp-wb-seg button { border-radius: 0; color: #7A4632; }
body[${ATTR}] .yp-wb-seg button[data-active='true'] { background: #F0D290; color: #44121C; box-shadow: inset 0 -2px #E08914; }
body[${ATTR}] .yp-wb-toolbar,
body[${ATTR}] .yp-wb-tabsbar,
body[${ATTR}] .yp-wb-viewbar { border-color: rgba(122, 74, 43, .28); background: rgba(122, 74, 43, .08); }
body[${ATTR}] .yp-wb-row,
body[${ATTR}] .yp-wb-tab { border-radius: 0; color: #5A3A24; }
body[${ATTR}] .yp-wb-row:hover,
body[${ATTR}] .yp-wb-tab:hover { background: rgba(224, 137, 20, .16); }
body[${ATTR}] .yp-wb-row[data-selected='true'],
body[${ATTR}] .yp-wb-tab[data-active='true'] { background: #F0D290; color: #44121C; }
body[${ATTR}] .yp-wb-empty,
body[${ATTR}] .yp-wb-note,
body[${ATTR}] .yp-wb-sub,
body[${ATTR}] .yp-wb-size,
body[${ATTR}] .yp-wb-lncol { color: #A0774A; }
body[${ATTR}] .yp-wb-menu {
  border: 8px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 48 fill / 8px stretch;
  border-radius: 0;
  box-shadow: none;
  background: #FCEBC5;
  background-clip: padding-box;
}
body[${ATTR}][data-ds-dark-theme] .yp-wb-menu {
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 8px stretch;
  background: #33261B;
  background-clip: padding-box;
}
body[${ATTR}] .yp-wb-menuitem { border-radius: 0; color: #5A3A24; }
body[${ATTR}] .yp-wb-menuitem:hover { background: rgba(224, 137, 20, .16); }
body[${ATTR}] .yp-wb-path { color: #7A4632; }
body[${ATTR}] .yp-wb-editor,
body[${ATTR}] .yp-wb-backdrop { background: #FFF4D2; color: #44121C; }
body[${ATTR}][data-ds-dark-theme] .yp-wb-editor,
body[${ATTR}][data-ds-dark-theme] .yp-wb-backdrop { background: #241A13; color: #F3E2B6; }
body[${ATTR}] .yp-wb-framehost { background: #EFD9A7; }
body[${ATTR}][data-ds-dark-theme] .yp-wb-framehost { background: #1C1510; }
/* 深色:上面的行、页签、工具钮、路径、分段钮写的是浅色棕字,深底上看不清,统一换琥珀/奶油 */
body[${ATTR}][data-ds-dark-theme] .yp-wb-head { border-bottom-color: rgba(232, 179, 106, .22); }
body[${ATTR}][data-ds-dark-theme] .yp-wb-nav {
  border-top-color: rgba(232, 179, 106, .22);
  border-bottom-color: rgba(232, 179, 106, .22);
  background: rgba(232, 179, 106, .06);
}
body[${ATTR}][data-ds-dark-theme] :is(.yp-wb-navtab, .yp-wb-btn:not(.yp-wb-btn-primary), .yp-wb-seg button, .yp-wb-path) { color: #DFC298; }
body[${ATTR}][data-ds-dark-theme] .yp-wb-navtab { border-right-color: rgba(232, 179, 106, .18); }
body[${ATTR}][data-ds-dark-theme] :is(.yp-wb-navtab, .yp-wb-btn:not(.yp-wb-btn-primary)):hover { color: #FFE9C0; background: rgba(232, 179, 106, .14); }
body[${ATTR}][data-ds-dark-theme] .yp-wb-btn-primary {
  border-color: #B57520;
  background: #E8A33D;
  color: #2B1E14;
}
body[${ATTR}][data-ds-dark-theme] .yp-wb-btn-primary:hover:not(:disabled) {
  background: #FFC96E;
  color: #1F140C;
  opacity: 1;
}
body[${ATTR}][data-ds-dark-theme] .yp-wb-btn-primary:disabled {
  background: #4A3826;
  color: #BE9C6E;
  border-color: rgba(232, 179, 106, .28);
  opacity: .78;
}
body[${ATTR}][data-ds-dark-theme] :is(.yp-wb-row, .yp-wb-tab, .yp-wb-menuitem) { color: #E8D9B8; }
body[${ATTR}][data-ds-dark-theme] :is(.yp-wb-row, .yp-wb-tab, .yp-wb-menuitem):hover { background: rgba(232, 179, 106, .14); }
body[${ATTR}][data-ds-dark-theme] :is(.yp-wb-navtab[data-active='true'], .yp-wb-seg button[data-active='true'], .yp-wb-row[data-selected='true'], .yp-wb-tab[data-active='true']) {
  background: #5A462E;
  color: #FFE9C0;
}
body[${ATTR}][data-ds-dark-theme] .yp-wb-seg { border-color: rgba(232, 179, 106, .3); background: rgba(232, 179, 106, .06); }
body[${ATTR}][data-ds-dark-theme] :is(.yp-wb-toolbar, .yp-wb-tabsbar, .yp-wb-viewbar) { border-color: rgba(232, 179, 106, .2); background: rgba(232, 179, 106, .05); }
body[${ATTR}][data-ds-dark-theme] :is(.yp-wb-empty, .yp-wb-note, .yp-wb-sub, .yp-wb-size, .yp-wb-lncol) { color: #BE9C6E; }

/* 0.1.7 Settings plugin tabs are a second tablist inside the wood dialog. */
body[${ATTR}] [role='dialog'] [role='tablist'] { border-bottom: 1px solid rgba(122, 74, 43, .35); }
body[${ATTR}] [role='dialog'] [role='tab'] { border-radius: 0; color: #7A4632; }
body[${ATTR}] [role='dialog'] [role='tab'][aria-selected='true'] {
  color: #44121C;
  background: #F0D290;
  box-shadow: inset 0 -2px #E08914;
}
body[${ATTR}][data-ds-dark-theme] [role='dialog'] [role='tab'] { color: #C9A66B; }
body[${ATTR}][data-ds-dark-theme] [role='dialog'] [role='tab'][aria-selected='true'] { color: #F3E2B6; background: #453425; }

body[${ATTR}] [data-agent-preset-id] { border-radius: 0; }
body[${ATTR}] [data-agent-preset-id] button[data-tip]::after {
  left: auto;
  right: 0;
  transform: none;
}
body[${ATTR}] :is([data-testid='task-manager-page'], [data-plugin-panel]) :is(button, [class*='_searchField']),
body[${ATTR}] [data-testid='task-manager-page'] fieldset :is([class*='_wrap'], textarea, [class*='_ruleRows']) { border-radius: 0; }
body[${ATTR}] [data-testid='task-manager-page'] button[id$='-date'] svg[class*='_pickerIcon'] {
  color: transparent;
  background: url('${ASSET}/deco-command.png') center / contain no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] [data-plugin-empty-artwork] {
  background: url('${ASSET}/deco-chest-open.png') center / 72px auto no-repeat;
  image-rendering: pixelated;
}
/* 按内置配置 id 和官方包名匹配，第三方插件保留自己的图标。 */
${Object.entries(pluginIcons).map(([id, icon]) => `
body[${ATTR}] [data-plugin-scroll-list] [data-plugin-${id.startsWith('@') ? 'package' : 'item'}='${id}'] button > [class*='_icon']:not([data-icon-loading]) {
  background: url('${ASSET}/deco-${icon}.png') center / contain no-repeat;
  image-rendering: pixelated;
  & > :is(svg, img) { visibility: hidden; }
}`).join('\n')}
/* 窄屏下将诊断浮钮的默认位置移出输入卡的发送区。 */
@media (max-width: 640px) {
  body[${ATTR}]:has([data-composer-card]) [class*='_track']:has(> button[class*='_launcher'] > svg[data-icon='dsw-icon-gauge-outline-regular']) {
    bottom: min(32vh, 240px);
  }
}
/* 开启官方诊断浮钮时，给创建和保存按钮留出点击区。 */
body[${ATTR}]:has(button[class*='_launcher'] > svg[data-icon='dsw-icon-gauge-outline-regular'])
  [data-testid='task-manager-page'] footer[class*='_saveFooter'] { padding-inline-end: 64px; }

/* 自动化推荐按官方模板 id 绑定，顺序与语言切换不影响图标。 */
body[${ATTR}] [data-testid='task-manager-page'] [class*='_emptyIllustration'] { display: none; }
body[${ATTR}] [data-testid='task-manager-page'] [class*='_empty']:has(> [class*='_emptyIllustration'])::before {
  content: '';
  width: 56px;
  height: 56px;
  margin-bottom: 12px;
  background: url('${ASSET}/deco-coffee.png') center / contain no-repeat;
  image-rendering: pixelated;
}
${Object.entries(recommendationIcons).map(([id, icon]) => `
body[${ATTR}] [data-testid='schedule-recommendations'] button[aria-describedby*='-${id}-'] {
  --yp-tile: url('${ASSET}/deco-${icon}.png');
  &:is(:hover, :focus-visible) { --yp-tile: url('${ASSET}/deco-plus.png'); }
  & > [class*='_tile'] {
    border-radius: 0;
    background: var(--yp-tile) center / 24px 24px no-repeat, var(--dsw-alias-illustration-background);
    image-rendering: pixelated;
  }
  & > [class*='_tile'] > svg { display: none; }
}`).join('\n')}

/* 只替换这些操作的图形，保留宿主的点击区域和辅助标签。 */
${actionIcons.map(([scope, name, icon, variant = 'outline-regular']) => `
body[${ATTR}] ${scope} svg[data-icon='dsw-icon-${name}-${variant}'] {
  ${[disclosureIcon, terminalRowIcon, triggerIcon, '[data-clock]'].includes(scope) ? '' : 'width: 16px; height: 16px;'}
  color: transparent;
  background: url('${ASSET}/deco-${icon}.png') center / contain no-repeat;
  image-rendering: pixelated;
}`).join('\n')}

body[${ATTR}] .yp-arch-del {
  border-radius: 0;
  border: 4px solid transparent;
  border-image: url('${ASSET}/frame-mini.png') 40 fill / 4px stretch;
  min-height: 24px;
  padding: 1px 6px;
  background: #F5DDA4;
  background-clip: padding-box;
  color: #A3352A;
}
body[${ATTR}] .yp-arch-del:hover { color: #7A201D; filter: brightness(1.06); }
body[${ATTR}] .yp-arch-del[data-armed] {
  border-image: url('${ASSET}/frame-mini.png') 40 / 4px stretch;
  background: #A3352A;
  background-clip: padding-box;
  color: #FFF2D6;
}
body[${ATTR}] .yp-arch-del:focus-visible { outline: 2px solid #E08914; outline-offset: 2px; }
body[${ATTR}][data-ds-dark-theme] .yp-arch-del {
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 4px stretch;
  background: #38271C;
  background-clip: padding-box;
  color: #FFB398;
}
body[${ATTR}][data-ds-dark-theme] .yp-arch-del[data-armed] { border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 4px stretch; background-color: #842B24; color: #FFF2D6; }

/* ---- 思考强度滑块 → 凹槽轨道(选项菜单滑块本尊)+ 品质星把手(关闭=暗星、
   低=银、中=金、最高=紫铱,滑到哪档星升到哪个品质)+ 夜空填充(原创像素夜空
   四帧闪烁,越滑点亮越多的天)。素材由 scripts/stardew-theme-assets.py 生成 ---- */
body[${ATTR}] .yp-seat { --yp-r: 18px; --yp-glow: 224, 137, 20; }
body[${ATTR}] .yp-seat-trigger {
  height: 32px;
  border: 4px solid transparent;
  border-image: url('${ASSET}/frame-mini.png') 40 / 4px stretch;
  border-radius: 0;
  background: none;
  background-clip: padding-box;
}
body[${ATTR}][data-ds-dark-theme] .yp-seat-trigger {
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 4px stretch;
}
body[${ATTR}] .yp-seat-pop {
  border: 12px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 12px stretch;
  border-radius: 0;
  background-clip: padding-box;
  box-shadow: none;
}
/* 深色:只套木框,内芯留给随主题走的 layer-3 底色;浅色才用框图自带的奶油芯(带不透明兜底防图片未就绪透底) */
body[${ATTR}]:not([data-ds-dark-theme]) .yp-seat-pop {
  border-image: url('${ASSET}/frame-menu.png') 48 fill / 12px stretch;
  background: #FCEBC5;
  background-clip: padding-box;
}
body[${ATTR}] .yp-seat-pane { padding: 20px 10px 6px; }
body[${ATTR}] .yp-seat-pane:has(.yp-seat-back) { padding-top: 14px; }
body[${ATTR}] .yp-seat-slider { height: 24px; border-radius: 0; overflow: visible; }
body[${ATTR}] .yp-seat-track {
  border-radius: 0;
  background: none;
  box-shadow: none;
  border: 4px solid transparent;
  /* 素材那 4x4 中心的最右一列本来更暗(165,140,114 对 189,172,143),九宫拉伸会把
     它摊成右侧一大片深色——生成脚本已把中心抹平,这里照常 fill(去掉 fill 会让
     两端的透明角露出底色,反而破了边框)。 */
  border-image: url('${ASSET}/slider-groove.png') 8 fill / 4px stretch;
  image-rendering: pixelated;
}
body[${ATTR}] .yp-seat-fill {
  inset: 0 -4px;
  border-radius: 0;
  background: linear-gradient(90deg, #141b45 0%, #1c2458 45%, #2a2464 75%, #3a2a6a 100%);
  clip-path: inset(0 calc((1 - var(--yp-p)) * (100% - 2 * var(--yp-r))) 0 0);
  transition: clip-path .16s steps(6);
}
body[${ATTR}] .yp-seat-fill::after { content: none; }
/* 填充右缘改成渐隐:原本 clip-path 是一刀直切,星形把手的缺口遮不住那条竖线
   (非拉满档尤其扎眼)。换成跟着 --yp-p 走的遮罩,最后 14px 淡出;canvas 那层
   用 destination-out 做了同样的收尾,两层一起消失才不留边。 */
body[${ATTR}] .yp-seat-fill {
  clip-path: none;
  --yp-edge: calc(var(--yp-r) + var(--yp-p) * (100% - 2 * var(--yp-r)));
  -webkit-mask-image: linear-gradient(90deg, #000 0, #000 calc(var(--yp-edge) - 14px), transparent var(--yp-edge));
  mask-image: linear-gradient(90deg, #000 0, #000 calc(var(--yp-edge) - 14px), transparent var(--yp-edge));
}
/* Codex 式头部在星露谷皮下的样子:档位文字用木框橙,模型名压暗,刷新钮做成迷你木框。 */
body[${ATTR}] .yp-seat-model:hover { background: rgba(224, 137, 20, .12); }
body[${ATTR}] .yp-seat-model-effort { color: #E08914; }
body[${ATTR}] .yp-seat-refresh {
  border: 4px solid transparent;
  border-image: url('${ASSET}/frame-mini.png') 40 / 4px stretch;
  border-radius: 0;
  width: 28px;
  height: 28px;
  color: #7A4632;
  background: none;
  background-clip: padding-box;
}
body[${ATTR}] .yp-seat-refresh:hover:not(:disabled) { background-color: rgba(224, 137, 20, .16); color: #44121C; }
body[${ATTR}][data-ds-dark-theme] .yp-seat-refresh {
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 4px stretch;
  color: #DFC298;
}
body[${ATTR}][data-ds-dark-theme] .yp-seat-refresh:hover:not(:disabled) { background-color: rgba(232, 179, 106, .16); color: #FFE9C0; }
body[${ATTR}] .yp-seat-team-toggle {
  border: none;
  border-image: none;
  border-radius: 0;
  width: 28px;
  height: 28px;
  background: transparent;
  filter: none;
}
body[${ATTR}] .yp-seat-team-toggle:hover:not(:disabled) { background: rgba(224, 137, 20, .14); filter: none; }
body[${ATTR}][data-ds-dark-theme] .yp-seat-team-toggle:hover:not(:disabled) { background: rgba(232, 179, 106, .14); filter: none; }
body[${ATTR}] .yp-seat-team-toggle svg { display: none; }
body[${ATTR}] .yp-seat-team-toggle::before {
  content: '';
  display: block;
  width: 20px;
  height: 20px;
  background: url('${ASSET}/deco-nav-1.png') center / contain no-repeat;
  image-rendering: pixelated;
  filter: grayscale(1) opacity(0.45);
  transition: filter .16s, transform .16s;
}
body[${ATTR}] .yp-seat-team-toggle:not([aria-pressed='true']):hover:not(:disabled)::before { filter: grayscale(0.75) opacity(0.72); }
body[${ATTR}] .yp-seat-team-toggle[aria-pressed='true'],
body[${ATTR}][data-ds-dark-theme] .yp-seat-team-toggle[aria-pressed='true'] { background: transparent; filter: none; }
body[${ATTR}] .yp-seat-team-toggle[aria-pressed='true']::before {
  filter: drop-shadow(0 0 4px rgba(176, 92, 240, .72));
}
body[${ATTR}] .yp-seat-team-toggle[aria-pressed='true']:hover:not(:disabled)::before {
  filter: brightness(1.06) drop-shadow(0 0 5px rgba(176, 92, 240, .86));
}
body[${ATTR}] .yp-seat-team-confirm {
  border-radius: 0;
  border-color: rgba(122, 74, 43, .45);
  background: rgba(122, 74, 43, .08);
}
body[${ATTR}][data-ds-dark-theme] .yp-seat-team-confirm {
  border-color: rgba(232, 179, 106, .3);
  background: rgba(232, 179, 106, .08);
}
body[${ATTR}] .yp-seat-team-btn { border-radius: 0; }
body[${ATTR}] .yp-seat-team-btn-danger {
  border-color: #3D1A1C;
  background: #5B2B2A;
  color: #FFEBC4;
}
body[${ATTR}] .yp-seat-team-btn-danger:hover:not(:disabled) { background: #74423A; color: #FFF7E2; opacity: 1; }
body[${ATTR}][data-ds-dark-theme] .yp-seat-team-btn-danger {
  border-color: #B57520;
  background: #E8A33D;
  color: #2B1E14;
}
body[${ATTR}][data-ds-dark-theme] .yp-seat-team-btn-danger:hover:not(:disabled) { background: #FFC96E; color: #1F140C; opacity: 1; }
body[${ATTR}] .yp-seat-fx { display: block; mix-blend-mode: normal; }
body[${ATTR}] .yp-seat-dot { width: 4px !important; height: 4px !important; background: #5a1e26; filter: none; }
body[${ATTR}] .yp-seat-dot circle { display: none; }
/* 走过的刻度不画(与默认皮一致):把手身后是干净的夜空。 */
body[${ATTR}] .yp-seat-knob {
  width: 32px !important;
  height: 32px !important;
  /* 位置吸附到整像素:像素画在半像素位上会被最近邻重采样,拖动时边缘发虚发抖。
     round() 不支持的浏览器忽略本行,退回基础规则的 left。 */
  left: round(calc(var(--yp-r) + var(--yp-p) * (100% - 2 * var(--yp-r))), 1px);
  background: url('${ASSET}/star-silver.png') center / 32px 32px no-repeat;
  image-rendering: pixelated;
  filter: drop-shadow(0 2px 0 rgba(60, 20, 30, .35));
  /* 移动由滑轨根的 --yp-p 过渡统一驱动(和填充/遮罩同一条时间线);这里只留辉光的淡入淡出 */
  transition: filter .2s;
}
/* 换档反馈:轻微弹一下再落回;棱彩帧动画照跑。 */
@keyframes yp-sv-knob-pop {
  0% { transform: translate(-50%, -50%) scale(1); }
  40% { transform: translate(-50%, -50%) scale(1.16); }
  100% { transform: translate(-50%, -50%) scale(1); }
}
body[${ATTR}] .yp-seat-knob.is-pop { animation: yp-sv-knob-pop .2s ease-out; }
body[${ATTR}] .yp-seat-knob[data-tier='prismatic'].is-pop { animation: yp-sv-prism 1.2s steps(6) infinite, yp-sv-knob-pop .2s ease-out; }
body[${ATTR}] .yp-seat-knob circle { display: none; }
body[${ATTR}] .yp-seat-knob[data-tier='off'] { filter: saturate(0) brightness(.62) drop-shadow(0 2px 0 rgba(60, 20, 30, .35)); }
body[${ATTR}] .yp-seat-knob[data-tier='copper'] { background-image: url('${ASSET}/star-copper.png'); }
body[${ATTR}] .yp-seat-knob[data-tier='gold'] { background-image: url('${ASSET}/star-gold.png'); }
body[${ATTR}] .yp-seat-knob[data-tier='emerald'] { background-image: url('${ASSET}/star-emerald.png'); }
body[${ATTR}] .yp-seat-knob[data-tier='aquamarine'] { background-image: url('${ASSET}/star-aquamarine.png'); }
body[${ATTR}] .yp-seat-knob[data-tier='sapphire'] { background-image: url('${ASSET}/star-sapphire.png'); }
body[${ATTR}] .yp-seat-knob[data-tier='amethyst'] { background-image: url('${ASSET}/star-amethyst.png'); }
body[${ATTR}] .yp-seat-knob[data-tier='ruby'] { background-image: url('${ASSET}/star-ruby.png'); filter: drop-shadow(0 0 5px rgba(247, 64, 64, .5)) drop-shadow(0 2px 0 rgba(60, 20, 30, .35)); }
body[${ATTR}] .yp-seat-knob[data-tier='iridium'] { background-image: url('${ASSET}/star-iridium.png'); filter: drop-shadow(0 0 6px rgba(170, 110, 255, .55)) drop-shadow(0 2px 0 rgba(60, 20, 30, .35)); }
body[${ATTR}] .yp-seat-knob[data-tier='radioactive'] { background-image: url('${ASSET}/star-radioactive.png'); filter: drop-shadow(0 0 7px rgba(120, 240, 80, .65)) drop-shadow(0 2px 0 rgba(60, 20, 30, .35)); }
body[${ATTR}] .yp-seat-knob[data-tier='prismatic'] { background: url('${ASSET}/star-prismatic-strip.png') 0 0 / 192px 32px no-repeat; animation: yp-sv-prism 1.2s steps(6) infinite; filter: drop-shadow(0 0 7px rgba(255, 220, 140, .6)) drop-shadow(0 2px 0 rgba(60, 20, 30, .35)); }
/* 触发钮:档位文字前带一枚 12px 当前等级星 */
body[${ATTR}] .yp-seat-trigger[data-tier] .yp-seat-trigger-effort::before {
  content: '';
  display: inline-block;
  width: 12px;
  height: 12px;
  margin-right: 4px;
  vertical-align: -2px;
  background: url('${ASSET}/star-silver.png') center / 12px 12px no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] .yp-seat-trigger[data-tier='off'] .yp-seat-trigger-effort::before { filter: saturate(0) brightness(.62); }
body[${ATTR}] .yp-seat-trigger[data-tier='copper'] .yp-seat-trigger-effort::before { background-image: url('${ASSET}/star-copper.png'); }
body[${ATTR}] .yp-seat-trigger[data-tier='gold'] .yp-seat-trigger-effort::before { background-image: url('${ASSET}/star-gold.png'); }
body[${ATTR}] .yp-seat-trigger[data-tier='emerald'] .yp-seat-trigger-effort::before { background-image: url('${ASSET}/star-emerald.png'); }
body[${ATTR}] .yp-seat-trigger[data-tier='aquamarine'] .yp-seat-trigger-effort::before { background-image: url('${ASSET}/star-aquamarine.png'); }
body[${ATTR}] .yp-seat-trigger[data-tier='sapphire'] .yp-seat-trigger-effort::before { background-image: url('${ASSET}/star-sapphire.png'); }
body[${ATTR}] .yp-seat-trigger[data-tier='amethyst'] .yp-seat-trigger-effort::before { background-image: url('${ASSET}/star-amethyst.png'); }
body[${ATTR}] .yp-seat-trigger[data-tier='ruby'] .yp-seat-trigger-effort::before { background-image: url('${ASSET}/star-ruby.png'); }
body[${ATTR}] .yp-seat-trigger[data-tier='iridium'] .yp-seat-trigger-effort::before { background-image: url('${ASSET}/star-iridium.png'); }
body[${ATTR}] .yp-seat-trigger[data-tier='radioactive'] .yp-seat-trigger-effort::before { background-image: url('${ASSET}/star-radioactive.png'); }
body[${ATTR}] .yp-seat-trigger[data-tier='prismatic'] .yp-seat-trigger-effort::before { background: url('${ASSET}/star-prismatic-strip.png') 0 0 / 72px 12px no-repeat; animation: yp-sv-prism-12 1.2s steps(6) infinite; }
/* 拖动中不再覆盖档位辉光(原来的 brightness(1.15) 会把红宝石/铱/放射的辉光整个压掉,
   按下和松手各闪一次);档位滤镜照常用,移动由 --yp-p 即时跟随。 */
body[${ATTR}] .yp-seat-slider.is-dragging .yp-seat-knob { transition: none; }
body[${ATTR}] .yp-seat-slider.is-dragging .yp-seat-fill { transition: none; }
body[${ATTR}] .yp-seat-rider {
  display: block;
  position: absolute;
  z-index: 5;
  top: 50%;
  left: calc(var(--yp-r) + var(--yp-p) * (100% - 2 * var(--yp-r)));
  width: 52px;
  height: 44px;
  transform: translate(-50%, -50%);
  opacity: 0;
  transition: opacity .2s, left .16s steps(6);
  pointer-events: none;
}
body[${ATTR}] .yp-seat-slider[data-top] .yp-seat-rider { opacity: 1; }
body[${ATTR}] .yp-seat-rider::before, body[${ATTR}] .yp-seat-rider::after {
  content: '';
  position: absolute;
  width: 16px;
  height: 16px;
  background: url('${ASSET}/sparkle-strip.png') 0 0 / 32px 16px no-repeat;
  image-rendering: pixelated;
  animation: yp-sv-sparkle .7s steps(2) infinite;
}
body[${ATTR}] .yp-seat-rider::before { left: 0; top: 0; }
body[${ATTR}] .yp-seat-rider::after { right: 0; bottom: 0; animation-delay: .35s; }
/* 方角是这套皮的通则,但模型按钮是一块会亮起来的悬停底 —— 直角大色块很突兀,
   给它留圆角(按钮本身也只包住文字那一摞,不再横铺整条面板)。 */
body[${ATTR}] .yp-seat-back, body[${ATTR}] .yp-seat-option { border-radius: 0; }
body[${ATTR}] .yp-seat-check { color: #E08914; }
@keyframes yp-sv-prism { to { background-position-x: -192px; } }
@keyframes yp-sv-prism-12 { to { background-position-x: -72px; } }
@keyframes yp-sv-sparkle { to { background-position-x: -32px; } }
@media (prefers-reduced-motion: reduce) {
  body[${ATTR}] .yp-seat-rider::before, body[${ATTR}] .yp-seat-rider::after, body[${ATTR}] .yp-seat-knob[data-tier='prismatic'], body[${ATTR}] .yp-seat-knob.is-pop { animation: none; }
}

/* ---- 原生右侧栏(0.1.5 新增:ui-sidebar-right + ui-dockkit + 文件树/文本预览)。
   原生是直角深色面板,和左边木框对话区并排很割裂;这里按同一套木框语汇收编:
   面板套 frame-menu 大框、停靠标签条做成木质页签(选中页签压深+顶部橙线)、
   文件树与文本预览的行去圆角改像素高亮。类名走 [class*='_local'] 子串,
   与 dockkit 的 pane/tab/strip 同名局部类共用一套规则 ---- */
body[${ATTR}] [data-sidebar-right-panel][data-sidebar-right-open] {
  box-sizing: border-box;
  border: 12px solid transparent;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 12px stretch;
  border-radius: 0;
  background-clip: padding-box;
  box-shadow: none;
}
body[${ATTR}]:not([data-ds-dark-theme]) [data-sidebar-right-panel][data-sidebar-right-open] {
  border-image: url('${ASSET}/frame-menu.png') 48 fill / 12px stretch;
  background: none;
}
/* 全屏时面板本身在聊天输入框下方，边框随停靠面一起覆盖底层内容。 */
body[${ATTR}] [data-sidebar-right-panel='fullscreen'][data-sidebar-right-open] {
  border-width: 0;
  padding: 12px;
}
body[${ATTR}] [data-sidebar-right-panel='fullscreen'][data-sidebar-right-open]::before {
  content: '';
  position: absolute;
  inset: 0;
  border: 12px solid transparent;
  border-image: inherit;
  background-color: var(--dsw-alias-bg-base);
  z-index: calc(var(--dsh-dockkit-dock-layer) - 1);
  pointer-events: auto;
}
/* 停靠标签条:木质页签。选中项压深并顶一条橙线(游戏页签的选中语汇) */
body[${ATTR}] [class*='_tabStrip'], body[${ATTR}] [class*='_stripChrome'] {
  border-radius: 0;
  background: rgba(122, 74, 43, .14);
}
body[${ATTR}] [data-dockkit-tab] {
  border-radius: 0;
  border-top: 2px solid transparent;
}
body[${ATTR}] [data-dockkit-tab][aria-selected='true'] {
  border-top-color: #E08914;
  background: rgba(224, 137, 20, .16);
}
body[${ATTR}] [class*='_divider'], body[${ATTR}] [class*='_splitCell'] > [class*='_divider'] {
  background: rgba(122, 74, 43, .45);
}
/* 停靠面的浮动窗与提示 */
body[${ATTR}] [class*='_floatHeader'], body[${ATTR}] [class*='_floatBody'] { border-radius: 0; }
body[${ATTR}] [class*='_dockHint'] {
  border-radius: 0;
  outline: 2px dashed #E08914;
  background: rgba(224, 137, 20, .12);
}
/* 未选工作区时输入卡的虚线圈是原生设计(cardWorkspaceTrigger:虚线环=「整张卡是
   选择工作区的点击目标」,悬停变商务蓝)。皮不改语义,只把灰蓝色的环换成木框棕、
   直角化,悬停换主题橙——不然它躺在木框里像渲染事故。 */
body[${ATTR}] [class*='_cardWorkspaceTrigger']::after {
  border-radius: 0;
  background: #a0774a;
  -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Crect width='100%25' height='100%25' fill='none' stroke='black' stroke-width='2' stroke-dasharray='4 3'/%3E%3C/svg%3E");
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Crect width='100%25' height='100%25' fill='none' stroke='black' stroke-width='2' stroke-dasharray='4 3'/%3E%3C/svg%3E");
}
body[${ATTR}] [class*='_cardWorkspaceTrigger']:hover::after { background: #E08914; }
body[${ATTR}] [class*='_cardWorkspaceTrigger']:hover { background: rgba(224, 137, 20, .08); }
/* 侧栏起始页的入口卡片:纯净木框(用语义属性定位真正入口,避免咬到外层 _entryCell 及同前缀子元素)
   + 补齐星露谷像素图标,避免右侧栏起始页只剩扁平线框图标 */
body[${ATTR}] [class*='_rightbarCol'] :is([data-sidebar-right-guide-entry], [class*='_moreAnchor'] > [class*='_entry']) {
  border-style: solid;
  border-color: transparent;
  border-width: 7px 6px 6px 6px;
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 7px 6px 6px 6px stretch;
  border-radius: 0;
  background-clip: padding-box;
}
body[${ATTR}] [class*='_rightbarCol'] :is(
  [data-sidebar-right-guide-entry='files'],
  [data-sidebar-right-guide-entry='terminal'],
  [data-sidebar-right-guide-entry='browser'],
  [data-sidebar-right-guide-entry='yp-git'],
  [data-sidebar-right-guide-entry='yp-browser'],
  [data-sidebar-right-guide-entry='sidechat'],
  [data-sidebar-right-guide-entry='session-inspector-log'],
  [class*='_moreAnchor'] > [class*='_entry']
) :is([class*='_entryIcon'], [class*='_icon']) svg { display: none; }
body[${ATTR}] [class*='_rightbarCol'] :is(
  [data-sidebar-right-guide-entry='files'],
  [data-sidebar-right-guide-entry='terminal'],
  [data-sidebar-right-guide-entry='browser'],
  [data-sidebar-right-guide-entry='yp-git'],
  [data-sidebar-right-guide-entry='yp-browser'],
  [data-sidebar-right-guide-entry='sidechat'],
  [data-sidebar-right-guide-entry='session-inspector-log'],
  [class*='_moreAnchor'] > [class*='_entry']
) :is([class*='_entryIcon'], [class*='_icon'])::before {
  content: '';
  display: block;
  width: 20px;
  height: 20px;
  background-position: center;
  background-size: contain;
  background-repeat: no-repeat;
  image-rendering: pixelated;
}
body[${ATTR}] [class*='_rightbarCol'] [data-sidebar-right-guide-entry='files'] [class*='_entryIcon']::before { background-image: url('${ASSET}/deco-chest.png'); }
body[${ATTR}] [class*='_rightbarCol'] [data-sidebar-right-guide-entry='terminal'] :is([class*='_entryIcon'], [class*='_icon'])::before { background-image: url('${ASSET}/deco-terminal.png'); }
body[${ATTR}] [class*='_rightbarCol'] [data-sidebar-right-guide-entry='browser'] [class*='_entryIcon']::before { background-image: url('${ASSET}/deco-search.png'); }
body[${ATTR}] [class*='_rightbarCol'] [data-sidebar-right-guide-entry='yp-git'] [class*='_entryIcon']::before { background-image: url('${ASSET}/deco-hammer.png'); }
body[${ATTR}] [class*='_rightbarCol'] [data-sidebar-right-guide-entry='yp-browser'] [class*='_entryIcon']::before { background-image: url('${ASSET}/deco-search.png'); }
body[${ATTR}] [data-sidebar-right-guide-entry='session-inspector-log'] [class*='_entryIcon']::before { background-image: url('${ASSET}/deco-sliders.png'); }
body[${ATTR}] [class*='_rightbarCol'] [data-sidebar-right-guide-entry='sidechat'] [class*='_entryIcon']::before { background-image: url('${ASSET}/deco-mail.png'); }
body[${ATTR}] [class*='_rightbarCol'] [class*='_moreAnchor'] > [class*='_entry'] [class*='_entryIcon']::before { background-image: url('${ASSET}/deco-nav-7.png'); }
/* 文件树 / 文本预览:行去圆角,悬停与选中用像素橙 */
body[${ATTR}] [class*='_rightbarCol'] :is([class*='_row'], [class*='_item'], [class*='_line']) {
  border-radius: 0;
}
body[${ATTR}] [class*='_rightbarCol'] :is([class*='_row'], [class*='_item']):hover {
  background: rgba(224, 137, 20, .14);
}
body[${ATTR}] [class*='_rightbarCol'] [class*='_lineTarget'] {
  background: rgba(224, 137, 20, .22);
  outline: 1px solid #E08914;
}
body[${ATTR}] [class*='_rightbarCol'] :is([class*='_statusLine'], [class*='_status'], [class*='_note']) {
  border-radius: 0;
}

/* ---- 会话顶部「对话 / 轨迹」页签(0.1.6 为 header._tabs > [role=tab]; 0.2.2 改为
   [data-conversation-tabs] > [role=tab]):改成游戏菜单页签,每个页签一枚迷你木框,选中压深、
   橙字、加粗,原生下划线(::after)与右侧栏 _tabActive 顶部橙线一并收掉 ---- */
body[${ATTR}] :is(header[class*='_header'] [class*='_tabs'], [data-conversation-tabs]) { gap: 8px; align-items: center; padding-bottom: 4px; }
body[${ATTR}] :is(header[class*='_header'] [class*='_tabs'], [data-conversation-tabs]) > [role='tab'] {
  min-height: 26px;
  margin: 0;
  padding: 0 9px;
  border: 4px solid transparent;
  border-image: url('${ASSET}/frame-mini.png') 40 / 4px stretch;
  border-radius: 0;
  background: none;
  background-clip: padding-box;
  color: var(--dsw-alias-label-secondary);
  font-weight: 500;
}
body[${ATTR}] :is(header[class*='_header'] [class*='_tabs'], [data-conversation-tabs]) > [role='tab']::after,
body[${ATTR}] :is(header[class*='_header'] [class*='_tabs'], [data-conversation-tabs]) > [role='tab']::before { display: none; }
body[${ATTR}] :is(header[class*='_header'] [class*='_tabs'], [data-conversation-tabs]) > [role='tab']:hover { background-color: rgba(224, 137, 20, .1); }
body[${ATTR}] :is(header[class*='_header'] [class*='_tabs'], [data-conversation-tabs]) > [role='tab'][aria-selected='true'] {
  border-top-color: transparent;
  background-color: rgba(224, 137, 20, .18);
  color: #E08914;
  font-weight: 700;
}
body[${ATTR}][data-ds-dark-theme] :is(header[class*='_header'] [class*='_tabs'], [data-conversation-tabs]) > [role='tab'] {
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 4px stretch;
}
/* ---- 轨迹页(0.1.6 新增 ui-trajectory:工具条 + 泳道图 + 事件账本)。原生是圆角药丸
   与平色条,和木框对话区并排不像一家。锚点:工具条用 :has(_searchInput) 认,账本行用
   trajectory 自己的 data-trajectory-row-key 认,泳道用 _plot 下的 _lanes/_span ---- */
/* 工具条:时长 / 轮次 / 调用 三钮做成迷你木框按钮;按下(aria-pressed / aria-checked)
   压深并换橙字——和滑块触发钮同一套 */
/* ⚠️只认 button:_toggleIcon / _actionIcon / _controlTrack 这些子元素同前缀,子串会一起套框 */
body[${ATTR}] [role='toolbar']:has([class*='_searchInput']) :is(button[class*='_toggle'], button[class*='_action'], button[class*='_control']):not([hidden]) {
  min-height: 22px;
  padding: 0 3px;
  border: 4px solid transparent;
  border-image: url('${ASSET}/frame-mini.png') 40 / 4px stretch;
  border-radius: 0;
  background: none;
  background-clip: padding-box;
  color: var(--dsw-alias-label-secondary);
}
body[${ATTR}] [role='toolbar']:has([class*='_searchInput']) :is(button[aria-pressed='true'], button[aria-checked='true']) {
  color: #E08914;
  background: rgba(224, 137, 20, .16);
  background-clip: padding-box;
}
body[${ATTR}][data-ds-dark-theme] [role='toolbar']:has([class*='_searchInput']) :is(button[class*='_toggle'], button[class*='_action'], button[class*='_control']):not([hidden]) {
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 4px stretch;
}
body[${ATTR}] [role='toolbar']:has([class*='_searchInput']) [class*='_search']:has(> [class*='_searchInput']) {
  border: 8px solid transparent;
  border-image: url('${ASSET}/textbox.png') 48 64 48 / 8px 8px 6px stretch;
  border-radius: 0;
  background: none;
  background-clip: padding-box;
  box-shadow: none;
}
body[${ATTR}]:not([data-ds-dark-theme]) [role='toolbar']:has([class*='_searchInput']) [class*='_search']:has(> [class*='_searchInput']) {
  border-image: url('${ASSET}/textbox.png') 48 64 48 fill / 8px 8px 6px stretch;
  background: #FFEFC6;
  background-clip: padding-box;
}
/* 泳道图:色条去圆角、描一圈暗边成像素条;轮次分界线改木色虚线 */
body[${ATTR}] [class*='_plot'] [class*='_lanes'] [class*='_span'] {
  border-radius: 0;
  box-shadow: inset 0 0 0 1px rgba(68, 18, 28, .55);
}
body[${ATTR}] [class*='_plot'] [class*='_turnBoundaries'] > * {
  border-left: 2px dashed rgba(122, 74, 43, .6);
  background: none;
}
body[${ATTR}] [class*='_plot'] [class*='_labels'] { color: var(--dsw-alias-label-tertiary); }
/* 事件账本:行加虚线分隔,悬停 / 选中用像素橙;种类标签做成方角小牌,按游戏配色分角色 */
body[${ATTR}] tr[data-trajectory-row-key] > td { border-bottom: 1px dotted rgba(122, 74, 43, .28); }
body[${ATTR}] tr[data-trajectory-row-key]:hover > td { background: rgba(224, 137, 20, .1); }
body[${ATTR}] tr[data-trajectory-row-key][aria-selected='true'] > td {
  background: rgba(224, 137, 20, .18);
  box-shadow: inset 2px 0 0 #E08914;
}
body[${ATTR}] tr[data-trajectory-row-key] [class*='_kindTag'] {
  border-radius: 0;
  border: 1px solid rgba(68, 18, 28, .6);
  box-shadow: inset 0 -1px 0 rgba(0, 0, 0, .14);
  font-weight: 600;
  letter-spacing: .5px;
}
body[${ATTR}] tr[data-kind='user'] [class*='_kindTag'] { background: #FFD284; color: #44121C; }
body[${ATTR}] tr[data-kind='message'] [class*='_kindTag'] { background: #FA9305; color: #3A1512; }
body[${ATTR}] tr[data-kind='context'] [class*='_kindTag'] { background: #3E8E49; color: #FFF2D6; }
body[${ATTR}] tr[data-kind='system'] [class*='_kindTag'] { background: #C08542; color: #FFF2D6; }
body[${ATTR}] tr[data-kind='tool'] [class*='_kindTag'], body[${ATTR}] tr[data-kind='subtool'] [class*='_kindTag'] { background: #4A7BB7; color: #FFF2D6; }
body[${ATTR}] tr[data-kind='compacted'] [class*='_kindTag'] { background: #8A6A40; color: #FFF2D6; }
body[${ATTR}] tr[data-trajectory-row-key] [class*='_turnLabel'] {
  border-radius: 0;
  background: rgba(122, 74, 43, .3);
  color: var(--dsw-alias-label-primary);
}
/* 侧栏里的图标钮与工具钮:方角 + 悬停木色 */
body[${ATTR}] [class*='_rightbarCol'] :is([class*='_iconButton'], [class*='_tool'], [class*='_action']) {
  border-radius: 0;
}
body[${ATTR}] [class*='_rightbarCol'] :is([class*='_iconButton'], [class*='_tool'], [class*='_action']):hover {
  background: rgba(122, 74, 43, .22);
}
body[${ATTR}] [class*='_rightbarCol'] [class*='_toolOn'] {
  background: rgba(224, 137, 20, .2);
  box-shadow: inset 0 0 0 1px #E08914;
}
/* 只换通用灰色文件图标，保留宿主的文件类型标识。 */
body[${ATTR}] :is([data-changed-files], [data-presented-file], [data-files-entry='file'], [data-dockkit-tab])
  svg[viewBox='0 0 28 28']:has(> path[fill='var(--dsw-static-neutral-400)']):not(:has([data-file-type-mark])) {
  background: url('${ASSET}/deco-attach.png') center / contain no-repeat;
  image-rendering: pixelated;
  & > path { display: none; }
}

/* ---- 窄列紧凑:侧栏展开后对话列可能只剩 ~400px,这个座位比它顶替掉的原生
   模型座宽,会把 composer 的控件行挤到第二排。组件自己量 composer 卡片宽度、
   窄了就在根上打 data-narrow(见 model-seat 里那段注释:不用 CSS 容器查询是
   因为 container-type 会让卡片变成 containing block,把弹层拽歪) ---- */
body[${ATTR}] .yp-seat[data-narrow] .yp-seat-trigger { height: 28px; max-width: 172px; }
body[${ATTR}] .yp-seat[data-narrow] .yp-seat-trigger-model {
  max-width: 104px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---- 轮次状态条:0.2.0 起官方运行条是对话流末尾的 [data-chat-running](蓝色鲸尾 +
   流光字,只在运行时挂载)。turn-status.ts 从 ActivityFeed 读到活动后,在它里面图标 +
   文字那一行(_runningContent)上打 data-yp-turn-status / data-yp-activity /
   data-yp-label;打了标记就换成迷你木框小条 + 像素图标 + 活动文案(带官方耗时),
   官方鲸尾和流光层收起。外层的纵向布局、分隔线和读屏用的 role=status 不动。
   拿不到活动时不打标记,官方原样显示(颜色由 deep-diving 令牌换成主题色) ---- */
body[${ATTR}] [data-yp-turn-status] {
  box-sizing: border-box;
  max-width: 100%;
  height: auto;
  min-height: 26px;
  padding: 1px 10px 1px 6px;
  gap: 6px;
  border: 5px solid transparent;
  border-image: url('${ASSET}/frame-mini.png') 40 fill / 5px stretch;
  border-radius: 0;
  background: none;
  background-clip: padding-box;
  color: #5B2B2A;
  -webkit-text-fill-color: #5B2B2A;
  animation: none;
}
body[${ATTR}] [data-yp-turn-status] > * { display: none; }
body[${ATTR}][data-ds-dark-theme] [data-yp-turn-status] {
  border-image: url('${ASSET}/frame-menu.png') 40 32 32 32 / 5px stretch;
  background: #2B211C;
  background-clip: padding-box;
  color: #F3E2B6;
  -webkit-text-fill-color: #F3E2B6;
}
body[${ATTR}] [data-yp-turn-status]::before {
  content: '';
  width: 20px;
  height: 20px;
  flex: none;
  background: url('${ASSET}/star-gold.png') center / contain no-repeat;
  image-rendering: pixelated;
  animation: yp-turn-star-twinkle 1s steps(2, end) infinite;
}
/* At 320% width, the 34–66% highlight is entirely outside the text at both
   endpoints. The reset occurs during the plain-color interval. */
body[${ATTR}] [data-yp-turn-status][data-yp-label]::after {
  content: attr(data-yp-label);
  min-width: 0;
  font-size: var(--dsh-content-font-size, 14px);
  line-height: max(20px, 1.3em);
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: normal;
  word-break: keep-all;
  overflow-wrap: anywhere;
  /* 浅木底用深色六色带，避免亮黄和浅绿扫过耗时时数字消失。 */
  background: linear-gradient(90deg,
    #5B2B2A 0%, #5B2B2A 34%,
    #922036 34%, #922036 39.33%, #8E3600 39.33%, #8E3600 44.67%, #754E00 44.67%, #754E00 50%,
    #236035 50%, #236035 55.33%, #165890 55.33%, #165890 60.67%, #783885 60.67%, #783885 66%,
    #5B2B2A 66%, #5B2B2A 100%);
  background-size: 320% 100%;
  background-position: 100% 0;
  background-clip: text;
  -webkit-background-clip: text;
  color: transparent;
  -webkit-text-fill-color: transparent;
  animation: yp-turn-shimmer 3s linear infinite;
}
body[${ATTR}][data-ds-dark-theme] [data-yp-turn-status][data-yp-label]::after {
  background-image: linear-gradient(90deg,
    #F3E2B6 0%, #F3E2B6 34%,
    #FF8585 34%, #FF8585 39.33%, #FFAC55 39.33%, #FFAC55 44.67%, #FFE868 44.67%, #FFE868 50%,
    #75E275 50%, #75E275 55.33%, #76B9FF 55.33%, #76B9FF 60.67%, #DE96FF 60.67%, #DE96FF 66%,
    #F3E2B6 66%, #F3E2B6 100%);
}
body[${ATTR}] [data-yp-turn-status][data-yp-activity]::before { animation: yp-turn-icon-bob 1.2s steps(2, end) infinite; }
body[${ATTR}] [data-yp-turn-status][data-yp-activity='thinking']::before { background-image: url('${ASSET}/deco-think.png'); animation: yp-turn-star-twinkle 1s steps(2, end) infinite; }
body[${ATTR}] [data-yp-turn-status][data-yp-activity='answering']::before { background-image: url('${ASSET}/deco-attach.png'); }
body[${ATTR}] [data-yp-turn-status][data-yp-activity='tool-read']::before { background-image: url('${ASSET}/deco-search.png'); }
body[${ATTR}] [data-yp-turn-status][data-yp-activity='tool-edit']::before { background-image: url('${ASSET}/deco-edit.png'); }
body[${ATTR}] [data-yp-turn-status][data-yp-activity='tool-run']::before {
  background-image: url('${ASSET}/deco-terminal.png');
  animation: yp-turn-icon-bob 1.6s ease-in-out infinite;
}
body[${ATTR}] [data-yp-turn-status][data-yp-activity='tool-web']::before { background-image: url('${ASSET}/deco-mail.png'); }
body[${ATTR}] [data-yp-turn-status][data-yp-activity='tool-agent']::before { background-image: url('${ASSET}/deco-junimo.png'); }
body[${ATTR}] [data-yp-turn-status][data-yp-activity='tool']::before { background-image: url('${ASSET}/deco-tool.png'); }
body[${ATTR}] [data-yp-turn-status][data-yp-activity='waiting']::before {
  background-image: url('${ASSET}/deco-excl.png');
  animation: yp-turn-icon-bob 0.6s steps(2, end) infinite;
}
@keyframes yp-turn-icon-bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-2px); } }
@keyframes yp-turn-star-twinkle { 0%, 100% { transform: scale(1); filter: brightness(1); } 50% { transform: scale(1.15); filter: brightness(1.3); } }
@keyframes yp-turn-shimmer {
  0%, 8% { background-position: 100% 0; }
  92%, 100% { background-position: 0 0; }
}
@media (prefers-reduced-motion: reduce) {
  body[${ATTR}] [data-yp-turn-status][data-yp-activity]::before { animation: none; }
  body[${ATTR}] [data-yp-turn-status][data-yp-label]::after { animation: none; background-image: none; color: #5B2B2A; -webkit-text-fill-color: #5B2B2A; }
  body[${ATTR}][data-ds-dark-theme] [data-yp-turn-status][data-yp-label]::after { background-image: none; color: #F3E2B6; -webkit-text-fill-color: #F3E2B6; }
}

/* 提问与审批共用输入框木框，倒计时和风险提示沿用宿主交互。 */
body[${ATTR}] :is([data-question-key] section, [data-approval-key] > div)[class*='_card'] {
  border: 10px solid transparent;
  border-image: url('${ASSET}/textbox.png') 48 64 48 / 10px 10px 8px stretch;
  border-radius: 0;
  background-clip: padding-box;
  box-shadow: none;
}
body[${ATTR}]:not([data-ds-dark-theme]) :is([data-question-key] section, [data-approval-key] > div)[class*='_card'] { background-color: #FFEFC6; }
body[${ATTR}] [data-question-key] :is([class*='_option'], [class*='_customRow'], button),
body[${ATTR}] [data-approval-key] button { border-radius: 0; }
body[${ATTR}] [data-question-key] :is([class*='_badge'], [class*='_waitStatus']),
body[${ATTR}] [data-approval-key] :is([class*='_strip'], [data-tone='warning']) {
  border-radius: 0;
  background: #F7C061;
  color: #5B2B2A;
}
body[${ATTR}][data-ds-dark-theme] [data-question-key] :is([class*='_badge'], [class*='_waitStatus']),
body[${ATTR}][data-ds-dark-theme] [data-approval-key] :is([class*='_strip'], [data-tone='warning']) { background: #5A462E; color: #FFE9C0; }
body[${ATTR}] [data-question-key] [class*='_waitStatus'] { padding-inline: 6px; font-variant-numeric: tabular-nums; }
body[${ATTR}] [data-approval-key] [class*='_actions'] { max-width: 100%; flex-wrap: wrap; }
body[${ATTR}] [data-approval-key] [class*='_reject']:not(:hover):not(:disabled) { color: var(--dsw-alias-label-primary); }
body[${ATTR}] [data-approval-key] [data-tone='warning'] svg[data-icon='dsw-icon-warning-outline-regular'] {
  width: 16px;
  height: 16px;
  background: url('${ASSET}/deco-excl.png') center / contain no-repeat;
  color: transparent;
  image-rendering: pixelated;
}

/* ---- 非用户触发的轮次卡(后台任务状态更新、定时消息)和「用…打开」分体按钮:
   底色已走令牌,这里只去圆角、补一道细木色描边 ---- */
body[${ATTR}] section[data-turn-trigger] { border-radius: 0; box-shadow: inset 0 0 0 1px rgba(139, 69, 19, 0.22); }
body[${ATTR}][data-ds-dark-theme] section[data-turn-trigger] { box-shadow: inset 0 0 0 1px rgba(232, 179, 106, 0.22); }
body[${ATTR}] [data-open-target] { border-radius: 0; box-shadow: inset 0 0 0 1px rgba(139, 69, 19, 0.4); }
body[${ATTR}] [data-open-target] > button { border-radius: 0; }
body[${ATTR}][data-ds-dark-theme] [data-open-target] { box-shadow: inset 0 0 0 1px rgba(232, 179, 106, 0.35); }

/* ---- 原生表单控件:滑块与复选框跟随星露谷暖琥珀色,避免系统亮蓝/纯白突兀 ---- */
body[${ATTR}] :is(input[type='range'], input[type='checkbox'], input[type='radio']) { accent-color: #E08914; }
body[${ATTR}][data-ds-dark-theme] :is(input[type='range'], input[type='checkbox'], input[type='radio']) { accent-color: #FFB84D; }
/* 保留通用复选框的原生尺寸。模型候选行不依赖浏览器提供的默认宽高。 */
body[${ATTR}] :is([class*='_candidateLabel'], label[class*='_model']:has([class*='_modelName'])) > input[type='checkbox'] {
  flex: none;
  box-sizing: border-box;
  width: 16px;
  height: 16px;
  margin: 0;
  cursor: inherit;
}
body[${ATTR}] [class*='_fetchDialog'] {
  max-height: 100%;
  & > [class*='_content'] { min-height: 0; overflow-y: auto; }
  & [class*='_body'] { min-height: 0; }
  & :is(button, input, li) { border-radius: 0; }
  & [class*='_candidateToolbar'] { flex: none; }
  & [class*='_candidateSearch'] {
    border: 1px solid var(--dsw-alias-label-secondary);
    box-shadow: inset 2px 2px var(--dsw-alias-border-l2);
    background: var(--dsw-alias-bg-layer-1);
    &:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
  }
  & [class*='_candidateList'] { gap: 0; }
  & [class*='_candidateLabel'] { box-sizing: border-box; min-height: 32px; }
  & [class*='_candidateLabel']:has(:checked) { background: var(--dsw-alias-bg-layer-2); }
  & [class*='_candidateLabel']:is(:hover, :focus-within) { background: var(--dsw-alias-interactive-bg-hover); }
  & :is([class*='_candidateToolbar'], [class*='_footer']) button {
    flex: none;
    border: 4px solid transparent;
    border-image: url('${ASSET}/frame-mini.png') 40 / 4px stretch;
    padding: 0 8px;
    background: var(--dsw-alias-bg-layer-1) padding-box;
    color: var(--dsw-alias-label-primary);
  }
  & [class*='_footer'] { flex-wrap: wrap; }
  & [class*='_footer'] button:last-child:enabled {
    background-color: var(--dsw-alias-button-primary-fill);
    color: var(--dsw-alias-label-primary-foreground);
  }
  & button:enabled:hover { filter: brightness(1.12); }
  & [class*='_footer'] button:disabled { opacity: .55; }
}
@media (forced-colors: none) {
  body[${ATTR}] [class*='_fetchDialog'] [class*='_candidateLabel'] > input[type='checkbox'] {
    appearance: none;
    border: 2px solid var(--dsw-alias-label-secondary);
    background: var(--dsw-alias-bg-layer-1);
  }
  body[${ATTR}] [class*='_fetchDialog'] [class*='_candidateLabel'] > input[type='checkbox']:checked {
    background: #FFB84D;
    &::before {
      content: '';
      display: block;
      width: 4px;
      height: 8px;
      margin: 0 auto;
      border: solid #44121C;
      border-width: 0 2px 2px 0;
      transform: rotate(45deg);
    }
  }
}

/* ---- 点睛 ---- */
body[${ATTR}] ::selection { background: rgba(250, 147, 5, 0.45); }
body[${ATTR}] :focus-visible { outline-color: #E08914; }
`
}

/** Keep the stylesheet URL as the base for relative font chunks in custom profiles. */
function installPixelFont(): () => void {
  const path = `${ASSET}/font/index.css`
  const controller = new AbortController()
  const link = document.createElement('link')
  link.id = FONT_LINK_ID
  link.rel = 'stylesheet'
  const load = async (url: string): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      link.onload = () => resolve()
      link.onerror = () => reject(new Error('Stardew font stylesheet unavailable'))
      link.href = url
      document.head.appendChild(link)
    })
    const faces = await document.fonts.load('12px "Fusion Pixel 12px Proportional SC"')
    if (!faces.length) throw new Error('Stardew font face missing')
  }
  void loadAsset(path, controller.signal, load).then(() => {
    if (!controller.signal.aborted) document.body.setAttribute(FONT_ATTR, '')
  }, error => {
    if (!controller.signal.aborted) console.error('[ypuddin-dsh-tools] Stardew font failed to load', error)
  })
  return () => {
    controller.abort()
    link.remove()
    document.body.removeAttribute(FONT_ATTR)
    setFailure('font/index.css', false)
  }
}

/**
 * Install the skin. Mounted and unmounted by the themes manager
 * (`./themes.ts`) — while mounted the skin is unconditionally on; only the
 * two sub-flags (pixel font / pixel cursor) are watched here.
 * @param store - settings store carrying the sub-flags.
 * @param themeService - lazy accessor for `ctx.theme` (undefined = no service,
 * stylesheet half still applies).
 * @returns disposer removing every trace of the skin.
 */
export function installStardewTheme(
  store: RemoteAccessStore,
  themeService: () => StardewThemeService | undefined,
): () => void {
  const body = document.body
  const tokenLayer = themeService()?.overrideTokens(SOURCE, STARDEW_TOKENS)
  const images = new Map<string, HTMLImageElement>()
  const controller = new AbortController()
  const style = document.createElement('style')
  style.id = STYLE_ID
  let disposeIcons: (() => void) | undefined
  void companionCss(images, controller.signal).then(css => {
    if (controller.signal.aborted) return
    style.textContent = css
    document.head.appendChild(style)
    body.setAttribute(ATTR, '')
    disposeIcons = installStardewIcons()
  }, error => {
    if (!controller.signal.aborted) console.error('[ypuddin-dsh-tools] Stardew images failed to load', error)
  })

  let disposeFont: (() => void) | undefined
  const sync = (): void => {
    // The store snapshots its listener list before the theme manager unmounts us.
    if (controller.signal.aborted) return
    const value = store.getSnapshot().value
    body.toggleAttribute(CURSOR_ATTR, value?.themeCursor === true)
    if (value?.themePixelFont === true) {
      disposeFont ??= installPixelFont()
    } else {
      disposeFont?.()
      disposeFont = undefined
    }
  }

  const unsubscribe = store.subscribe(sync)
  sync()
  return () => {
    unsubscribe()
    controller.abort()
    for (const image of images.values()) image.removeAttribute('src')
    images.clear()
    disposeIcons?.()
    tokenLayer?.()
    style.remove()
    disposeFont?.()
    body.removeAttribute(ATTR)
    body.removeAttribute(CURSOR_ATTR)
    failures.clear()
    status.dispatchEvent(new Event('change'))
  }
}
