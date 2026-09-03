/**
 * Shared browser UI: the plugin stylesheet and the primitive controls
 * (`Toggle`, `Chevron`, `FeatureChip`) the card and pages compose.
 *
 * Styling matches the shipped settings surfaces (fields.module.css /
 * PluginCard.module.css metrics over the --dsw-alias tokens), injected once as
 * a plugin-owned <style> tag because cross-plugin value imports are forbidden
 * for client bundles.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/ui
 */

import { createElement } from 'react'

const STYLE_TAG_ID = 'ypuddin-dsh-tools-style'

/** Shipped-settings metrics (fields/PluginCard modules) over the alias tokens. */
const CSS = `
.yp-card{list-style:none;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-3);transition:border-color .16s,background .16s}
.yp-card:hover{border-color:var(--dsw-alias-label-dimmed)}
.yp-card[data-open='true']{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-label-dimmed)}
.yp-card-header{width:100%;appearance:none;border:0;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer;display:flex;align-items:center;gap:12px;padding:14px 16px;border-radius:12px}
.yp-card-header:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.yp-card-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.yp-card-name{font-size:15px;font-weight:600;line-height:1.4;color:var(--dsw-alias-label-primary)}
.yp-card-desc{font-size:13px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.yp-chevron{flex:none;color:var(--dsw-alias-label-tertiary);transition:transform .16s}
.yp-card[data-open='true'] .yp-chevron{transform:rotate(180deg)}
.yp-card-body{border-top:1px solid var(--dsw-alias-border-l2);margin:0 16px}
.yp-chips{display:grid;grid-template-columns:repeat(auto-fill,minmax(138px,1fr));gap:6px;padding:8px 0 10px}
.yp-chip{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-3);padding:4px 10px;font-size:13px;line-height:1.4}
.yp-chip-label{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-primary)}
.yp-switch{position:relative;width:36px;height:20px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:2px;background:transparent;cursor:pointer;display:inline-flex;align-items:center;flex-shrink:0;transition:background .16s,border-color .16s}
.yp-switch[aria-checked='true']{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.yp-switch:disabled{opacity:.55;cursor:not-allowed}
.yp-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.yp-knob{width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-secondary);display:block;transition:transform .16s,background .16s}
.yp-switch[aria-checked='true'] .yp-knob{transform:translateX(16px);background:var(--dsw-alias-bg-base)}
.yp-section{display:flex;flex-direction:column;gap:12px;max-width:760px;color:var(--dsw-alias-label-primary)}
.yp-heading{margin:0;font-size:18px;font-weight:600}
.yp-intro{margin:0;font-size:13px;color:var(--dsw-alias-label-tertiary)}
.yp-fields{display:flex;flex-direction:column}
.yp-field{display:flex;flex-direction:column;gap:6px;padding:12px 0}
.yp-field+.yp-field{border-top:1px solid var(--dsw-alias-border-l2)}
.yp-label{font-size:13px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary)}
.yp-input{height:34px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-3);font:inherit;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary)}
.yp-input:focus-visible{outline:none;border-color:var(--dsw-alias-brand-primary)}
.yp-input:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}
textarea.yp-input{height:auto;min-height:88px;padding:8px 12px;resize:vertical}
select.yp-input{cursor:pointer}
.yp-vmrow{display:flex;align-items:center;gap:10px;padding:10px 0}
.yp-vmrow+.yp-vmrow{border-top:1px solid var(--dsw-alias-border-l2)}
.yp-vmlabel{flex:1;min-width:0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.yp-hint{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.yp-footer{display:flex;align-items:center;gap:8px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2)}
.yp-notice{flex:1;min-width:0;margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.yp-notice[data-kind='error']{color:var(--dsw-alias-label-error)}
.yp-save{appearance:none;border:1px solid transparent;border-radius:8px;padding:5px 14px;font:inherit;font-size:13px;line-height:1.5;cursor:pointer;background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-3)}
.yp-save:disabled{opacity:.4;cursor:default}
.yp-save:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.yp-wbtoggle{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:32px;padding:6px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:18px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer}
.yp-wbtoggle:hover{background:var(--dsw-alias-interactive-bg-hover)}
.yp-wbtoggle svg{flex:none}
.yp-think{position:relative;display:inline-flex;align-items:center}
.yp-think-pill{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;cursor:pointer}
.yp-think-pill:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.yp-think-pill svg{flex:none}
.yp-think-pop{position:absolute;right:0;bottom:calc(100% + 8px);z-index:60;width:236px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-3);box-shadow:0 8px 24px rgba(0,0,0,.18)}
.yp-think-head{display:flex;align-items:baseline;justify-content:space-between;margin-bottom:10px}
.yp-think-title{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.yp-think-cur{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.yp-think{--yp-think-accent:#4176e6}
.yp-think-slide{position:relative;height:24px;margin:8px 0 10px;padding:0 12px}
.yp-think-rail{position:relative;height:100%}
.yp-think-rail::before{content:'';position:absolute;inset:0 -12px;border-radius:12px;background:var(--dsw-alias-border-l2)}
.yp-think-fill{position:absolute;top:0;bottom:0;left:-12px;padding-right:12px;box-sizing:content-box;border-radius:12px;background:var(--yp-think-accent);transition:width .3s cubic-bezier(.3,1.25,.55,1)}
.yp-think-dot{position:absolute;top:50%;width:5px;height:5px;border-radius:50%;transform:translate(-50%,-50%);background:var(--dsw-alias-label-tertiary);opacity:.5;transition:background .2s,opacity .2s}
.yp-think-dot.is-passed{background:#fff;opacity:.8}
.yp-think-dot.is-under{opacity:0}
.yp-think-knob{position:absolute;top:50%;width:18px;height:18px;border-radius:50%;transform:translate(-50%,-50%);background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.3),0 0 0 .5px rgba(0,0,0,.06);transition:left .3s cubic-bezier(.3,1.25,.55,1)}
.yp-think-slider{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer;-webkit-appearance:none;appearance:none}
.yp-think-slider:disabled{cursor:default}
.yp-think-slide:has(.yp-think-slider:disabled) .yp-think-rail{opacity:.6}
.yp-think-slide:has(.yp-think-slider:focus-visible) .yp-think-rail::before{outline:2px solid var(--yp-think-accent);outline-offset:2px}
.yp-think-slide:has(.yp-think-slider:active) .yp-think-knob{transform:translate(-50%,-50%) scale(1.12)}
.yp-think-stops{display:flex;justify-content:space-between;gap:4px}
.yp-think-stop{appearance:none;border:none;background:transparent;padding:2px 4px;border-radius:6px;font:inherit;font-size:11px;line-height:1.4;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.yp-think-stop:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.yp-think-stop.is-active{color:var(--yp-think-accent);font-weight:600}
.yp-think-err{margin:8px 0 0;font-size:11px;line-height:1.4;color:var(--dsw-alias-label-error)}
`

/** Mount the plugin stylesheet once; the disposer removes it on unload. */
export function injectStyles(): () => void {
  if (document.getElementById(STYLE_TAG_ID) !== null) return () => {}
  const tag = document.createElement('style')
  tag.id = STYLE_TAG_ID
  tag.textContent = CSS
  document.head.appendChild(tag)
  return () => { tag.remove() }
}

/** A pill switch (role=switch) — the shared on/off control for chips and rows. */
export function Toggle(props: { checked: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  return createElement('button', {
    type: 'button', role: 'switch', className: 'yp-switch', 'aria-checked': props.checked,
    disabled: props.disabled, onClick: () => props.onChange(!props.checked),
  }, createElement('span', { className: 'yp-knob' }))
}

/** The card's expand/collapse chevron. */
export function Chevron() {
  return createElement('svg', { className: 'yp-chevron', width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true },
    createElement('path', { d: 'M4 6l4 4 4-4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }))
}

/** One compact feature pill: a bold label beside its toggle. */
export function FeatureChip(props: { label: string; checked: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  return createElement('div', { className: 'yp-chip' },
    createElement('strong', { className: 'yp-chip-label' }, props.label),
    createElement(Toggle, { checked: props.checked, disabled: props.disabled, onChange: props.onChange }),
  )
}
