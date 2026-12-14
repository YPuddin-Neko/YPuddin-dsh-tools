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
.yp-chips{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:6px;padding:8px 0 10px}
.yp-chip{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-3);padding:4px 10px;font-size:13px;line-height:1.4}
.yp-chip-label{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-primary)}
.yp-upd{border-top:1px solid var(--dsw-alias-border-l2);padding:8px 0 10px;display:flex;flex-direction:column;gap:6px}
.yp-upd-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.yp-upd-info{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 200px;flex-wrap:wrap}
.yp-upd-ver{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.yp-upd-badge{padding:1px 6px;border-radius:999px;background:rgba(139,92,246,.14);color:#7c3aed;font-size:11px;font-weight:600}
body[data-ds-dark-theme] .yp-upd-badge{background:rgba(168,85,247,.2);color:#c084fc}
.yp-upd-badge.is-warn{background:rgba(217,119,6,.16);color:#b45309}
body[data-ds-dark-theme] .yp-upd-badge.is-warn{background:rgba(245,158,11,.22);color:#fbbf24}
.yp-upd-msg{font-size:12px;line-height:1.4;color:var(--dsw-alias-label-tertiary);min-width:0;word-break:break-word}
.yp-upd-msg.is-err{color:var(--dsw-alias-label-error,#d54941)}
.yp-upd-msg.is-warn{color:var(--dsw-alias-state-warn-label,#b45309)}
body[data-ds-dark-theme] .yp-upd-msg.is-warn{color:var(--dsw-alias-state-warn-primary,#fbbf24)}
.yp-upd-msg.is-ok{color:var(--dsw-alias-state-success-primary,#2f855a)}
.yp-upd-actions{display:flex;align-items:center;gap:6px;flex:none}
.yp-upd-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:4px 10px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:1.3;cursor:pointer;transition:background .15s,border-color .15s}
.yp-upd-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.yp-upd-btn:disabled{opacity:.5;cursor:default}
.yp-upd-btn-primary{border-color:transparent;background:var(--dsw-alias-button-primary-fill,#3b6ad4);color:var(--dsw-alias-label-primary-foreground,#fff);font-weight:600}
.yp-upd-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-button-primary-fill,#3b6ad4));opacity:.92}
.yp-upd-busy{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.yp-upd-bar{height:5px;border-radius:999px;background:var(--dsw-alias-border-l2);overflow:hidden}
.yp-upd-fill{height:100%;border-radius:inherit;background:linear-gradient(90deg,#3b82f6,#8b5cf6);transition:width .16s linear}
.yp-upd-link{font-size:12px;color:var(--dsw-alias-brand-primary,#3b6ad4);text-decoration:none;align-self:flex-start}
.yp-upd-link:hover{text-decoration:underline}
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
.yp-input{box-sizing:border-box;min-width:0;max-width:100%;height:34px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-3);font:inherit;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary)}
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
.yp-notice[data-kind='error']{color:var(--dsw-alias-label-error,#d54941)}
.yp-save{appearance:none;border:1px solid transparent;border-radius:8px;padding:5px 14px;font:inherit;font-size:13px;line-height:1.5;cursor:pointer;background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-3)}
.yp-save:disabled{opacity:.4;cursor:default}
.yp-save:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.yp-wbtoggle{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:32px;padding:6px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:18px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer}
.yp-wbtoggle:hover{background:var(--dsw-alias-interactive-bg-hover)}
.yp-wbtoggle svg{flex:none}
/* 0.1.5+ 顶替原生「展开侧栏」的角钮:尺寸/圆角/悬停照抄原生 ExpandButton,同位同貌 */
.yp-wbcorner{display:inline-flex;flex:none;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.yp-wbcorner:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.yp-wbcorner.is-open{color:var(--dsw-alias-brand-primary, #4176e6)}
/* 活动面板:工作台角钮左边的快报抽屉 */
.yp-act{display:inline-flex}
.yp-act-btn{position:relative;display:inline-flex;flex:none;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.yp-act-btn:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.yp-act-btn.is-open{color:var(--dsw-alias-brand-primary, #4176e6)}
.yp-act-badge{position:absolute;top:2px;right:2px;min-width:14px;height:14px;padding:0 3px;border-radius:7px;background:var(--dsw-alias-brand-primary, #4176e6);color:#fff;font-size:9px;line-height:14px;text-align:center;pointer-events:none}
.yp-act-btn.is-pulse svg{animation:yp-act-pulse .8s ease-in-out 2}
@keyframes yp-act-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.3)}}
.yp-act-panel{position:fixed;top:calc(56px + var(--dsh-frame-chrome-top,0px));left:auto;right:12px;z-index:70;width:340px;box-sizing:border-box;max-height:calc(100vh - 90px - var(--dsh-frame-chrome-top,0px));display:flex;flex-direction:column;border-radius:12px;background:var(--dsw-alias-bg-layer-2,#fff);box-shadow:0 8px 30px rgba(15,25,55,.18),0 0 0 1px rgba(80,110,194,.10);opacity:0;transform:translateY(-18px);transition:opacity .18s ease,transform .24s cubic-bezier(.22,1.2,.36,1);pointer-events:none}
.yp-act-panel[data-open='true']{opacity:1;transform:translateY(0);pointer-events:auto}
.yp-act-panel[data-suppressed='true']{visibility:hidden;pointer-events:none}
.yp-act-head{display:flex;align-items:center;justify-content:space-between;padding:10px 12px 6px}
.yp-act-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.yp-act-close{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:15px;cursor:pointer}
.yp-act-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.yp-act-body{overflow-y:auto;padding:0 12px 12px}
.yp-act-section{margin-top:8px}
.yp-act-section-head{box-sizing:border-box;display:flex;align-items:center;gap:5px;width:100%;padding:3px 4px;border:none;border-radius:6px;background:transparent;font:inherit;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);text-align:left;cursor:pointer}
.yp-act-section-head:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.yp-act-section-title{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.yp-act-chev{flex:none;width:11px;height:11px;margin:0 1px;color:var(--dsw-alias-label-tertiary);transition:transform .16s ease}
.yp-act-chev.is-collapsed{transform:rotate(-90deg)}
.yp-act-count{flex:1;text-align:right;font-weight:400;color:var(--dsw-alias-label-tertiary)}
.yp-act-section-body{max-height:32vh;overflow-y:auto;overscroll-behavior:contain}
.yp-act-none{padding:6px 4px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.yp-act-jobrow,.yp-act-filerow{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;padding:5px 4px;border:none;border-radius:6px;background:transparent;font:inherit;font-size:12px;color:var(--dsw-alias-label-primary);text-align:left;cursor:pointer}
.yp-act-jobrow{cursor:default}
button.yp-act-jobrow{cursor:pointer}
.yp-act-filerow:hover,button.yp-act-jobrow:hover{background:var(--dsw-alias-interactive-bg-hover)}
.yp-act-jump{flex:none;margin-left:2px;color:var(--dsw-alias-label-tertiary)}
.yp-act-joblabel,.yp-act-filename{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.yp-act-filedir{flex:0 1 auto;max-width:34%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:11px}
.yp-act-filetime{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px}
.yp-act-pill{flex:none;padding:1px 7px;border-radius:8px;font-size:10px;line-height:14px;background:var(--dsw-alias-bg-layer-3,rgba(80,110,194,.12));color:var(--dsw-alias-label-secondary)}
.yp-act-pill-running{background:rgba(65,118,230,.16);color:var(--dsw-alias-brand-primary,#4176e6)}
.yp-act-pill-completed{background:rgba(60,170,90,.16);color:#3caa5a}
.yp-act-pill-failed,.yp-act-pill-killed{background:rgba(224,100,80,.16);color:#e06450}
.yp-seat{--yp-r:14px;--yp-glow:65,118,230;position:relative;display:inline-flex;align-items:center;min-width:0}
.yp-seat-trigger{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:260px;height:28px;padding:0 8px 0 10px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:1;cursor:pointer;transition:background .15s}
.yp-seat-trigger:hover,.yp-seat-trigger.is-open{background:var(--dsw-alias-interactive-bg-hover)}
.yp-seat-trigger:disabled{opacity:.5;cursor:default}
.yp-seat-trigger-model{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 窄列(原生右侧栏展开后对话列 ~400px):收紧座位,别把 composer 控件行挤到第二排 */
.yp-seat[data-narrow] .yp-seat-trigger{max-width:172px}
.yp-seat[data-narrow] .yp-seat-trigger-model{max-width:104px}
.yp-seat-trigger-effort{flex:none;color:var(--dsw-alias-label-tertiary)}
.yp-seat-trigger-chev{flex:none;color:var(--dsw-alias-label-tertiary);transition:transform .16s}
.yp-seat-trigger.is-open .yp-seat-trigger-chev{transform:rotate(180deg)}
.yp-seat-pop{position:absolute;right:calc(0px - var(--yp-seat-shift,0px));bottom:calc(100% + 8px);z-index:80;width:min(360px,calc(100vw - 16px));border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-3,#fff);box-shadow:0 10px 30px rgba(0,0,0,.2);user-select:none;overflow:hidden;box-sizing:border-box}
.yp-seat-pane{padding:14px 14px 6px;animation:yp-pane-in .17s cubic-bezier(.22,1,.36,1)}
@keyframes yp-pane-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
/* 头部:左侧占位 · 居中一摞(档位 + 模型名,整块点进模型列表)· 右侧刷新钮。三列
   等宽让中间那摞真正居中,不被右侧按钮挤偏。 */
.yp-seat-head{display:grid;grid-template-columns:28px 1fr 28px;align-items:center;margin:-4px 0 10px}
.yp-seat-head-gap{display:block}
.yp-seat-refresh{justify-self:end;display:flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;transition:background .15s,color .15s}
.yp-seat-refresh:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.yp-seat-refresh:disabled{opacity:.5;cursor:default}
.yp-seat-refresh.is-busy svg{animation:yp-seat-spin .9s linear infinite}
@keyframes yp-seat-spin{to{transform:rotate(360deg)}}
/* --yp-p 注册成可插值数值:点击档位/松手时,把手位置、填充边缘、遮罩、canvas 夜空
   全部读它,一条过渡同步走;不注册的话渐变里的 var() 不可插值,mask 会在半程跳变。 */
@property --yp-p{syntax:'<number>';initial-value:0;inherits:true}
.yp-seat-slider{transition:--yp-p .22s cubic-bezier(.22,1,.36,1)}
.yp-seat-slider.is-dragging{transition:none}
.yp-seat-slide{margin-bottom:4px}
.yp-seat-slider{position:relative;height:28px;border-radius:999px;isolation:isolate}
.yp-seat-slider.is-busy{opacity:.72}
.yp-seat-track{position:absolute;inset:0;overflow:hidden;border-radius:inherit;background:#e6edfb;box-shadow:inset 0 1px 0 rgba(255,255,255,.9),inset 0 0 0 1px rgba(80,110,194,.14),0 3px 10px rgba(60,80,165,.12)}
.yp-seat-fill{position:absolute;inset:0;border-radius:inherit;background:linear-gradient(90deg,#3b82f6 0%,#4f6ef7 32%,#7c5cf6 66%,#a855f7 100%);clip-path:inset(0 calc((1 - var(--yp-p)) * (100% - 2 * var(--yp-r))) 0 0 round 999px)}
.yp-seat-fill::after{content:'';position:absolute;inset:0;background:linear-gradient(180deg,rgba(255,255,255,.22),transparent 45%,rgba(0,0,0,.08))}
.yp-seat-fx{position:absolute;inset:0;z-index:1;width:100%!important;height:100%!important;border-radius:inherit;image-rendering:auto!important;mix-blend-mode:screen;pointer-events:none}
.yp-seat-dot{position:absolute;z-index:3;top:50%;width:8px!important;height:8px!important;transform:translate(-50%,-50%);overflow:visible;pointer-events:none;transition:opacity .2s}
.yp-seat-dot circle{fill:rgba(80,110,194,.42);transition:fill .2s}
/* 走过的刻度不画:Codex 的圆点只出现在把手前方(未走到的档位),身后是干净的填充。
   之前给它们描边想让它们在夜空上可见,结果满屏白点——正解是根本不画。 */
.yp-seat-dot.is-passed,.yp-seat-dot.is-under{opacity:0}
.yp-seat-knob{position:absolute;z-index:4;top:50%;left:calc(var(--yp-r) + var(--yp-p) * (100% - 2 * var(--yp-r)));width:26px!important;height:26px!important;transform:translate(-50%,-50%);overflow:visible;filter:drop-shadow(0 1px 2px rgba(15,25,55,.22)) drop-shadow(0 3px 8px rgba(15,25,55,.16));transition:transform .16s ease,filter .18s ease;pointer-events:none}
.yp-seat-knob circle{fill:#fff;stroke:rgba(20,30,60,.10);stroke-width:1}
.yp-seat-rider{display:none}
.yp-seat-slider[data-top] .yp-seat-knob{filter:drop-shadow(0 1px 2px rgba(15,25,55,.24)) drop-shadow(0 0 12px rgba(var(--yp-glow),.45))}
.yp-seat-slider.is-dragging .yp-seat-fill{transition:none}
/* 拖动中把手贴指针(--yp-p 在滑轨根上 transition:none),但按下放大与辉光仍缓动,
   不然拖动开始/结束各有一次硬切 */
.yp-seat-slider.is-dragging .yp-seat-knob{transition:transform .16s ease,filter .18s ease}
.yp-seat-slider.is-dragging .yp-seat-knob{transform:translate(-50%,-50%) scale(1.06);filter:drop-shadow(0 2px 4px rgba(15,25,55,.28)) drop-shadow(0 0 14px rgba(var(--yp-glow),.5))}
.yp-seat-slider[data-top] .yp-seat-track{animation:yp-seat-breathe 1.9s ease-in-out infinite}
.yp-seat-input{position:absolute;z-index:5;inset:-5px 0;width:100%;height:calc(100% + 10px);margin:0;opacity:0;cursor:grab;touch-action:none;-webkit-appearance:none;appearance:none}
.yp-seat-input:active{cursor:grabbing}
.yp-seat-input:disabled{cursor:default}
.yp-seat-slider:has(.yp-seat-input:focus-visible){outline:2px solid rgb(var(--yp-glow));outline-offset:3px}
/* 档位多时(梯子模式 12 格):名字全部保留,奇偶两行交错——同一行的间距翻倍才塞得下
   「深度协同思考」这种六字名;面板同时加宽到 440px。旧做法是把非当前档 font-size:0
   收起来,结果只剩一个名字,用户看到的就是"其他强度名字消失了"。 */
.yp-seat-error{color:var(--dsw-alias-status-error,#c0392b)}
.yp-seat-model,.yp-seat-back{display:flex;align-items:center;gap:8px;width:100%;margin:6px -6px 0;padding:9px 6px;border:none;border-radius:8px;background:transparent;font:inherit;font-size:12px;color:var(--dsw-alias-label-primary);cursor:pointer;text-align:left;box-sizing:content-box}
.yp-seat-model{justify-self:center;display:flex;flex-direction:column;align-items:center;gap:1px;width:fit-content;max-width:100%;margin:0;padding:5px 12px;border:none;border-radius:12px;background:transparent;font:inherit;color:inherit;cursor:pointer;transition:background .15s}
.yp-seat-model:hover{background:var(--dsw-alias-interactive-bg-hover)}
.yp-seat-model-effort{display:inline-flex;align-items:center;gap:2px;font-size:13px;font-weight:600;color:rgb(var(--yp-glow));line-height:1.3}
.yp-seat-model-effort .yp-seat-chev{font-size:12px;opacity:.8}
.yp-seat-model:hover,.yp-seat-back:hover{background:var(--dsw-alias-interactive-bg-hover)}
.yp-seat-back{margin-top:-6px;margin-bottom:4px;font-weight:600}
.yp-seat-model-label{flex:none;color:var(--dsw-alias-label-tertiary)}
.yp-seat-model-name{max-width:180px;overflow:hidden;white-space:nowrap;font-size:11px;color:var(--dsw-alias-label-tertiary)}
/* 名字超过上限就左右往返滚动(不截断成省略号):滚动距离 --yp-scroll 和时长
   --yp-scroll-dur 由组件量出 scrollWidth - clientWidth 后写在元素上。 */
.yp-seat-model-name-in{display:inline-block}
.yp-seat-model-name[data-scroll] .yp-seat-model-name-in{animation:yp-name-scroll var(--yp-scroll-dur,6s) ease-in-out infinite alternate}
@keyframes yp-name-scroll{from{transform:none}to{transform:translateX(var(--yp-scroll,0px))}}
.yp-seat-chev{flex:none;color:var(--dsw-alias-label-tertiary);font-size:15px;line-height:1}
.yp-seat-groups{max-height:min(320px,50vh);margin:0 -6px;overflow:auto}
.yp-seat-group+.yp-seat-group{margin-top:6px;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l2)}
.yp-seat-group-title{padding:4px 6px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.yp-seat-option{display:flex;align-items:center;gap:8px;width:100%;padding:7px 6px;border:none;border-radius:8px;background:transparent;font:inherit;font-size:12px;color:var(--dsw-alias-label-primary);cursor:pointer;text-align:left}
.yp-seat-option:hover{background:var(--dsw-alias-interactive-bg-hover)}
.yp-seat-option:disabled{opacity:.6;cursor:default}
.yp-seat-option-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.yp-seat-option.is-selected .yp-seat-option-name{font-weight:600}
.yp-seat-check{flex:none;color:rgb(var(--yp-glow))}
.yp-seat-retry{appearance:none;border:none;background:transparent;padding:0 4px;font:inherit;font-size:11px;color:var(--dsw-alias-label-primary);text-decoration:underline;cursor:pointer}
.yp-seat-note{margin:6px 0 2px;font-size:11px;line-height:1.4;color:var(--dsw-alias-label-tertiary)}
.yp-seat-err{margin:6px 0 2px;font-size:11px;line-height:1.4;color:var(--dsw-alias-label-error,#d54941)}
.yp-seat-ext{margin-top:8px;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l2);display:flex;flex-direction:column;gap:2px}
.yp-seat-ext:empty{display:none}
.yp-seat-team-toggle{justify-self:start;display:flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;transition:background .15s,color .15s,filter .15s,transform .15s}
.yp-seat-team-toggle:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.yp-seat-team-toggle[aria-pressed='true']{background:transparent;color:#8b5cf6;filter:drop-shadow(0 0 5px rgba(139,92,246,.32))}
.yp-seat-team-toggle[aria-pressed='true']:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:#7c3aed;filter:drop-shadow(0 0 6px rgba(124,58,237,.42))}
body[data-ds-dark-theme] .yp-seat-team-toggle[aria-pressed='true']{background:transparent;color:#a855f7;filter:drop-shadow(0 0 6px rgba(168,85,247,.45))}
body[data-ds-dark-theme] .yp-seat-team-toggle[aria-pressed='true']:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:#c084fc;filter:drop-shadow(0 0 7px rgba(192,132,252,.55))}
.yp-seat-team-toggle:disabled{opacity:.5;cursor:default}
.yp-seat-team-toggle.is-busy{opacity:.65}
.yp-seat-team-panel{margin-top:8px}
.yp-seat-team-confirm{padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2)}
.yp-seat-team-confirm-title{margin:0 0 4px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}
.yp-seat-team-confirm-desc{margin:0 0 8px;font-size:11px;line-height:1.45;color:var(--dsw-alias-label-secondary)}
.yp-seat-team-confirm-actions{display:flex;justify-content:flex-end;gap:6px}
.yp-seat-team-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:4px 10px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;line-height:1.3;cursor:pointer}
.yp-seat-team-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.yp-seat-team-btn:disabled{opacity:.5;cursor:default}
.yp-seat-team-btn-danger{border-color:transparent;background:var(--dsw-alias-button-primary-fill,#3b6ad4);color:var(--dsw-alias-label-primary-foreground,#fff);font-weight:600}
.yp-seat-team-btn-danger:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-button-primary-fill,#3b6ad4));opacity:.92}
body[data-ds-dark-theme] .yp-seat-track{background:linear-gradient(100deg,#05060f 0%,#0a1230 40%,#151238 75%,#1f1445 100%);box-shadow:inset 0 1px 0 rgba(189,199,255,.12),inset 0 -1px 0 rgba(0,0,0,.55),0 3px 10px rgba(12,17,55,.34)}
body[data-ds-dark-theme] .yp-seat-fill{background:linear-gradient(90deg,#2563eb 0%,#4f6ef7 32%,#7c3aed 66%,#a855f7 100%)}
body[data-ds-dark-theme] .yp-seat-dot circle{fill:rgba(160,170,255,.32)}
@keyframes yp-seat-breathe{0%,100%{filter:brightness(1)}50%{filter:brightness(1.1) saturate(1.12)}}
@media (prefers-reduced-motion:reduce){.yp-seat-slider[data-top] .yp-seat-track{animation:none}.yp-seat-fill,.yp-seat-knob{transition:none}}
`

/** Mount or replace the plugin stylesheet so HMR reloads always apply fresh CSS. */
export function injectStyles(): () => void {
  document.getElementById(STYLE_TAG_ID)?.remove()
  const tag = document.createElement('style')
  tag.id = STYLE_TAG_ID
  tag.textContent = CSS
  document.head.appendChild(tag)
  return () => { if (tag.isConnected) tag.remove() }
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
