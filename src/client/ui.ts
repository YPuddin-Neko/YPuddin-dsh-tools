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
.yp-think{--yp-think-accent:#4176e6;--yp-think-deep:#0751ad;--yp-r:14px;position:relative;display:inline-flex;align-items:center}
.yp-think-pill{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;cursor:pointer;transition:background .15s,color .15s}
.yp-think-pill:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.yp-think-pill svg{flex:none}
.yp-think-pill.is-stale{color:var(--dsw-alias-label-error);border-color:var(--dsw-alias-label-error)}
.yp-think-pop{position:absolute;right:0;bottom:calc(100% + 8px);z-index:60;width:300px;padding:14px 14px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-3);box-shadow:0 10px 30px rgba(0,0,0,.2);user-select:none}
.yp-think-slider{position:relative;height:28px;border-radius:999px;isolation:isolate;transition:filter .18s ease}
.yp-think-slider.is-busy{opacity:.72}
.yp-think-track{position:absolute;inset:0;overflow:hidden;border-radius:inherit;background:#e5f0ff;box-shadow:inset 0 1px 0 rgba(255,255,255,.9),inset 0 0 0 1px rgba(80,133,194,.14),0 3px 10px rgba(48,101,165,.13)}
.yp-think-fill{position:absolute;inset:0 auto 0 0;width:calc(var(--yp-p) * (100% - 2 * var(--yp-r)) + 2 * var(--yp-r));border-radius:inherit;background:linear-gradient(90deg,#e4eefc 0%,#d3e5fb 18%,#9cc6f7 55%,var(--yp-think-accent) 100%);transition:width .19s cubic-bezier(.22,1,.36,1)}
.yp-think-fill::after{content:'';position:absolute;inset:0;background:repeating-linear-gradient(90deg,rgba(255,255,255,.22) 0 1px,transparent 1px 3px),repeating-linear-gradient(0deg,rgba(255,255,255,.14) 0 1px,transparent 1px 3px);-webkit-mask:linear-gradient(90deg,transparent 0%,rgba(0,0,0,.35) 45%,#000 100%);mask:linear-gradient(90deg,transparent 0%,rgba(0,0,0,.35) 45%,#000 100%);animation:yp-think-shimmer 2.4s linear infinite;pointer-events:none}
.yp-think-slider[data-top] .yp-think-fill{background:linear-gradient(90deg,#e4eefc 0%,#c9dffa 16%,#6fa9e8 52%,var(--yp-think-deep) 100%)}
.yp-think-flare{position:absolute;z-index:2;top:50%;left:calc(var(--yp-r) + var(--yp-p) * (100% - 2 * var(--yp-r)));width:64px;height:1px;transform:translate(-100%,-50%);background:linear-gradient(90deg,transparent,rgba(116,177,244,.35),#fff);box-shadow:0 0 7px rgba(58,133,222,.5),0 0 13px rgba(104,176,255,.38);opacity:.85;transition:left .19s cubic-bezier(.22,1,.36,1);pointer-events:none}
.yp-think-dot{position:absolute;z-index:3;top:50%;width:5px;height:5px;border-radius:50%;transform:translate(-50%,-50%);background:rgba(80,133,194,.45);transition:background .2s,opacity .2s;pointer-events:none}
.yp-think-dot.is-passed{background:#fff;box-shadow:0 0 0 1px rgba(65,118,230,.28)}
.yp-think-dot.is-under{opacity:0}
.yp-think-knob{position:absolute;z-index:4;top:50%;left:calc(var(--yp-r) + var(--yp-p) * (100% - 2 * var(--yp-r)));width:22px;height:22px;border-radius:50%;border:1px solid rgba(126,160,197,.32);background:#fff;transform:translate(-50%,-50%);box-shadow:0 0 0 2px rgba(58,124,207,.09),0 0 13px rgba(48,118,207,.3),0 3px 8px rgba(39,77,119,.18);transition:left .19s cubic-bezier(.22,1,.36,1),transform .16s ease,box-shadow .18s ease;pointer-events:none}
.yp-think-slider[data-top] .yp-think-knob{box-shadow:0 0 0 3px rgba(36,105,192,.15),0 0 20px rgba(25,100,201,.45),0 3px 8px rgba(39,77,119,.18)}
.yp-think-slider.is-dragging .yp-think-fill,.yp-think-slider.is-dragging .yp-think-flare,.yp-think-slider.is-dragging .yp-think-knob{transition:none}
.yp-think-slider.is-dragging .yp-think-knob{transform:translate(-50%,-50%) scale(1.07);box-shadow:0 0 0 3px rgba(36,105,192,.15),0 0 20px rgba(25,100,201,.45),0 3px 8px rgba(39,77,119,.18)}
.yp-think-slider.is-dragging .yp-think-flare{opacity:1;box-shadow:0 0 9px rgba(58,133,222,.8),0 0 18px rgba(104,176,255,.6)}
.yp-think-slider[data-top] .yp-think-track{animation:yp-think-breathe 1.9s ease-in-out infinite}
.yp-think-input{position:absolute;z-index:5;inset:-5px 0;width:100%;height:calc(100% + 10px);margin:0;opacity:0;cursor:grab;touch-action:none;-webkit-appearance:none;appearance:none}
.yp-think-input:active{cursor:grabbing}
.yp-think-input:disabled{cursor:default}
.yp-think-slider:has(.yp-think-input:focus-visible){outline:2px solid var(--yp-think-accent);outline-offset:3px}
.yp-think-stops{position:relative;height:18px;margin:8px 0 4px}
.yp-think-stop{position:absolute;top:0;transform:translateX(-50%);appearance:none;border:none;background:transparent;padding:1px 4px;border-radius:6px;font:inherit;font-size:11px;line-height:1.4;white-space:nowrap;color:var(--dsw-alias-label-tertiary);cursor:pointer;transition:color .15s}
.yp-think-stop:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.yp-think-stop.is-active{color:var(--yp-think-accent);font-weight:600}
.yp-think-model{display:flex;align-items:center;gap:8px;width:100%;margin-top:6px;padding:9px 6px;border:none;border-top:1px solid var(--dsw-alias-border-l2);border-radius:0 0 8px 8px;background:transparent;font:inherit;font-size:12px;color:var(--dsw-alias-label-primary);cursor:pointer;text-align:left}
.yp-think-model:hover{background:var(--dsw-alias-interactive-bg-hover)}
.yp-think-model-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.yp-think-model-effort{flex:none;color:var(--yp-think-accent);font-weight:600}
.yp-think-model-chev{flex:none;color:var(--dsw-alias-label-tertiary);font-size:14px;line-height:1}
.yp-think-note{margin:6px 0 0;font-size:11px;line-height:1.4;color:var(--dsw-alias-label-tertiary)}
.yp-think-err{margin:6px 0 0;font-size:11px;line-height:1.4;color:var(--dsw-alias-label-error)}
body[data-ds-dark-theme] .yp-think{--yp-think-accent:#7c8cff;--yp-think-deep:#a871ff}
body[data-ds-dark-theme] .yp-think-track{background:linear-gradient(100deg,#03040a 0%,#071126 22%,#101d4c 45%,#302262 70%,#5d35a0 100%);box-shadow:inset 0 1px 0 rgba(189,199,255,.15),inset 0 -1px 0 rgba(0,0,0,.55),0 3px 10px rgba(12,17,55,.34)}
body[data-ds-dark-theme] .yp-think-fill{background:linear-gradient(90deg,#1a2a6c 0%,#2f4bd6 45%,#6a5cff 80%,var(--yp-think-deep) 100%)}
body[data-ds-dark-theme] .yp-think-slider[data-top] .yp-think-fill{background:linear-gradient(90deg,#1a2a6c 0%,#3b5bff 40%,#8b5cf6 75%,#c084fc 100%)}
body[data-ds-dark-theme] .yp-think-fill::after{background:repeating-linear-gradient(90deg,rgba(255,255,255,.3) 0 1px,transparent 1px 3px),repeating-linear-gradient(0deg,rgba(190,180,255,.22) 0 1px,transparent 1px 3px);mix-blend-mode:screen}
body[data-ds-dark-theme] .yp-think-flare{background:linear-gradient(90deg,transparent,rgba(100,160,255,.42),#f1ecff);box-shadow:0 0 7px #9b7cff,0 0 13px rgba(72,132,255,.64)}
body[data-ds-dark-theme] .yp-think-dot{background:rgba(160,170,255,.35)}
body[data-ds-dark-theme] .yp-think-knob{border-color:rgba(255,255,255,.94);box-shadow:0 0 0 2px rgba(92,105,255,.12),0 0 14px rgba(121,82,255,.48),0 2px 7px rgba(0,0,0,.3)}
body[data-ds-dark-theme] .yp-think-slider[data-top] .yp-think-knob,body[data-ds-dark-theme] .yp-think-slider.is-dragging .yp-think-knob{box-shadow:0 0 0 3px rgba(113,115,255,.25),0 0 20px rgba(74,145,255,.86),0 0 31px rgba(171,53,255,.66),0 3px 8px rgba(0,0,0,.32)}
@keyframes yp-think-shimmer{from{background-position:0 0,0 0}to{background-position:24px 0,0 6px}}
@keyframes yp-think-breathe{0%,100%{filter:brightness(1)}50%{filter:brightness(1.12) saturate(1.1)}}
@media (prefers-reduced-motion:reduce){.yp-think-fill::after,.yp-think-slider[data-top] .yp-think-track{animation:none}.yp-think-fill,.yp-think-flare,.yp-think-knob{transition:none}}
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
