/**
 * Shared identity, route, and limit constants for the toolbox host half.
 *
 * A leaf module with no intra-plugin imports, so every feature module and the
 * config route can read these without forming an import cycle.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/constants
 */

import type { SettingsNamespace } from '@deepseek-ai/dsh-settings'
import pkg from '../package.json' with { type: 'json' }

/**
 * Brand a settings-namespace string. DSH 0.1.2 removed the exported
 * `settingsNamespace()` helper (f4e49ccf8f moved shared values behind service
 * APIs; DSH itself now just uses string literals). It was only a format check
 * plus a type cast, so we inline the exact same contract here and stop
 * importing it — one owner for every namespace the plugin brands.
 * @param value - the namespace id (lowercase, digits, dashes).
 * @returns the branded namespace.
 */
const NAMESPACE_PATTERN = /^[a-z][a-z0-9-]*$/
export function settingsNamespace(value: string): SettingsNamespace {
  if (!NAMESPACE_PATTERN.test(value)) {
    throw new TypeError(`settings namespace "${value}" must match ${String(NAMESPACE_PATTERN)}`)
  }
  return value as SettingsNamespace
}

/**
 * Build-stamped plugin version, echoed by the config route. The browser half
 * carries the same value from the same build; a mismatch (or an unreachable
 * route) tells the UI the running DSH process predates the installed plugin,
 * so it can say "restart DSH" instead of silently disabling the toggles.
 */
export const PLUGIN_VERSION: string = pkg.version

/** Settings namespace: one section carries every YPuddin toolbox feature. */
export const SETTINGS_NAMESPACE = settingsNamespace('ypuddin-dsh-tools')

/** Web route the browser half reads and writes this plugin's settings through. */
export const CONFIG_ROUTE_PATH = '/ypuddin/settings'

/** The loopback host the proxy rewrites this-machine authorities to. */
export const LOOPBACK_HOST = '127.0.0.1'

/** Largest accepted config-route PUT body: the small settings section never comes close. */
export const MAX_CONFIG_BODY_BYTES = 4096
