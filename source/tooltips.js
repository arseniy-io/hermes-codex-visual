import { keybindLabel } from './chrome.js'
import { hubSelector } from './dictation.js'
import { mountCSS } from './style-scope.js'
import { registerThreadTimeline } from './thread-timeline.js'
import { tooltipCopy } from './tooltip-copy.js'

const radix = '[data-slot="tooltip-content"]'
const nativeTip = '[data-hcv-title-tip]'
export const tooltipSurfaces = [
  radix, nativeTip, '[data-hcv-reply-copy-tip]', '[data-hcv-terminal-copy-tip]',
  '[data-hcv-table-tip]', '[data-hcv-queue-tooltip]',
].join(', ')
const sidebar = '[data-hcv-sidebar-bar]'
const search = '[data-hcv-search-toggle]'
const hoverDelay = 150
const warmDelay = 300
const gap = 2
const viewportMargin = 8
const videoHint = '[data-hcv-video] .hcv-video-button::after'
const ownTooltip = '[data-slot="tooltip-trigger"], button[data-hcv-terminal-copy], [data-hcv-table-action]'
const titleScope = 'button, [role="button"], a[href], [role="tab"], [role^="menuitem"], [role="option"], label'
const editor = 'iframe, webview, svg, math, [data-terminal], .cm-editor, [contenteditable]:not([contenteditable="false"])'
const hint = ':is(kbd, span.ms-2.opacity-55:last-child)'
const mic = `[data-slot="composer-surface"] ${hubSelector}`

const toolbar = '[data-titlebar-cluster="right"] button[data-size="icon-titlebar"]'
const toolbarTip = 'data-hcv-toolbar-tip'

// Share one observer for the last native trigger, including timeline ticks.
function followNativeTips(ctx, active, { tick, tipMarker }) {
  const triggers = `${tick}, ${active}[data-hcv-window-chrome] ${toolbar}`
  let trigger, openTip, marker
  const description = new MutationObserver(syncTip)
  function syncTip() {
    const id = trigger?.getAttribute('aria-describedby')
    const next = id && trigger.matches(triggers) ? document.getElementById(id)?.closest(radix) : null
    if (next === openTip) return
    openTip?.removeAttribute(marker)
    openTip = next
    marker = trigger.matches(toolbar) ? toolbarTip : tipMarker
    openTip?.setAttribute(marker, '')
  }

  function follow(event) {
    if (event.pointerType === 'touch') return
    const next = event.target.closest?.(triggers)
    if (!next || next === trigger) return
    description.disconnect()
    trigger = next
    description.observe(trigger, { attributes: true, attributeFilter: ['aria-describedby'] })
    syncTip()
  }

  // The native tooltip still owns the delay, focus, dismissal and text.
  ctx.onDispose(() => {
    description.disconnect()
    openTip?.removeAttribute(marker)
  })
  return follow
}

export function registerTooltips(ctx, active) {
  const timeline = registerThreadTimeline(ctx, active)
  const follow = timeline && followNativeTips(ctx, active, timeline)
  const surfaces = tooltipSurfaces.split(', ').map(s => `${active} ${s}`).join(',\n  ')
  mountCSS(ctx, 'data-hcv-tooltip-style', `
@media (forced-colors: none) {
  ${surfaces},
  ${active} ${videoHint} {
    box-sizing: border-box;
    max-inline-size: min(320px, calc(100vw - 20px), var(--radix-tooltip-content-available-width, 320px));
    padding: 5px 12px;
    border: 1px solid color-mix(in oklab, currentColor 5%, transparent);
    border-radius: 16px;
    corner-shape: round;
    background: light-dark(#252525, var(--hcv-menu));
    color: #dfdfdf;
    box-shadow: none;
    font: 430 13px/18px var(--hcv-ui-font);
    letter-spacing: -.15px;
    overflow-wrap: anywhere;
    text-align: center;
    filter: none;
    backdrop-filter: none;
    animation: none;
    transition: none;
  }
  @supports (corner-shape: superellipse(1.5)) {
    ${surfaces},
    ${active} ${videoHint} { border-radius: 20px; corner-shape: superellipse(1.5); }
  }
  ${active} ${radix} [data-slot="tooltip-arrow"] { display: none; }
  ${active} ${radix} [data-slot="tooltip-label"] > kbd,
  ${active} ${radix} [data-slot="tooltip-label"] > span.ms-2.opacity-55:last-child,
  ${active} ${nativeTip} > kbd {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-inline-size: 16px;
    margin-inline: 8px -7px;
    padding: 0 6px;
    border: 0;
    border-radius: 999px;
    background: color-mix(in oklab, currentColor 25%, transparent);
    color: inherit;
    opacity: 1;
    font: inherit;
    white-space: nowrap;
    box-shadow: none;
  }
  ${active} ${nativeTip} {
    position: fixed;
    inset: auto;
    inline-size: max-content;
    margin: 0;
    pointer-events: none;
    user-select: none;
  }
}
@media (forced-colors: none) and (min-width: 800px) and (min-height: 480px) {
  /* Use the free title bar above the controls, clear of the native Windows
     caption buttons. A long layout shortcut fits without covering the tab. */
  ${active}[data-hcv-window-chrome] ${toolbar}[aria-describedby] { anchor-name: --hcv-title-tool; }
  ${active}[data-hcv-window-chrome] [data-hcv-window-menu] { anchor-name: --hcv-title-menu; }
  ${active}[data-hcv-window-chrome] [data-radix-popper-content-wrapper]:has(> [${toolbarTip}]) {
    position-anchor: --hcv-title-tool;
    inset: 3px max(152px, anchor(right)) auto calc(anchor(--hcv-title-menu right, 0px) + 6px) !important;
    display: flex;
    justify-content: safe flex-end;
    min-inline-size: 0 !important;
    transform: none !important;
    pointer-events: none;
  }
  ${active} ${radix}[${toolbarTip}] {
    flex: none;
    inline-size: max-content;
    max-inline-size: min(440px, calc(100vw - 180px));
  }
  ${active} [${toolbarTip}] [data-slot="tooltip-arrow"] { display: none !important; }
}
`, { surface: `${tooltipSurfaces}, [data-hcv-video]`, retainAfterFirstUse: true })

  const root = document.documentElement
  const colors = matchMedia('(forced-colors: active)')
  const bubble = document.createElement('div')
  bubble.id = 'hcv-platform-tooltip'
  bubble.dataset.hcvTitleTip = ''
  bubble.popover = 'manual'
  bubble.setAttribute('role', 'tooltip')
  let current
  let timer
  let warmUntil = 0

  function close() {
    window.clearTimeout(timer)
    if (!current) return
    const { anchor, title, description, nameAdded } = current
    current = null
    changes.disconnect()
    if (anchor.getAttribute('title') === '') anchor.setAttribute('title', title)
    if (anchor.getAttribute('aria-describedby') === description) anchor.removeAttribute('aria-describedby')
    if (nameAdded && anchor.getAttribute('aria-label') === nameAdded) anchor.removeAttribute('aria-label')
    if (bubble.matches(':popover-open')) warmUntil = performance.now() + warmDelay
    bubble.hidePopover()
    bubble.remove()
  }

  function show() {
    if (!current?.anchor.isConnected || !root.matches(active) || colors.matches) { close(); return }
    const { anchor, title } = current
    const target = anchor.getBoundingClientRect()
    if (!target.width || !target.height) { close(); return }
    bubble.textContent = tooltipCopy(title).trim()
    const shortcut = anchor.matches(search) && keybindLabel('session.focusSearch', 'mod+shift+f', '+')
    if (shortcut) {
      const badge = document.createElement('kbd')
      badge.textContent = shortcut
      bubble.append(badge)
    }
    document.body.append(bubble)
    if (!bubble.matches(':popover-open')) bubble.showPopover()
    const { offsetWidth: width, offsetHeight: height } = bubble
    const x = Math.max(viewportMargin, Math.min(innerWidth - width - viewportMargin, target.left + (target.width - width) / 2))
    const above = target.top - height - gap
    const below = target.bottom + gap
    const fitsAbove = above >= viewportMargin
    const fitsBelow = below + height <= innerHeight - viewportMargin
    const preferBelow = anchor.closest(sidebar)
    const top = (preferBelow && fitsBelow) || !fitsAbove ? below : above
    bubble.style.left = String(x) + 'px'
    bubble.style.top = String(Math.max(viewportMargin, Math.min(top, innerHeight - height - viewportMargin))) + 'px'
    if (!anchor.hasAttribute('aria-describedby')) {
      current.description = bubble.id
      anchor.setAttribute('aria-describedby', current.description)
    }
  }

  function open(event, keyboard = false) {
    const target = event.target
    if (!(target instanceof Element) || !root.matches(active) || colors.matches) return
    follow?.(event)
    if (!keyboard && event.pointerType !== 'mouse' && event.pointerType !== 'pen') return
    if (keyboard && !target.matches(':focus-visible')) return
    if (current?.anchor.contains(target)) return
    close()
    if (target.closest(ownTooltip)) return
    const anchor = target.closest('[title]')
    const title = anchor?.getAttribute('title')
    if (!title?.trim() || anchor.closest(editor)) return
    current = { anchor, title }
    if (anchor.matches(titleScope) && !anchor.textContent.trim() &&
        !anchor.hasAttribute('aria-label') && !anchor.hasAttribute('aria-labelledby')) {
      current.nameAdded = tooltipCopy(title)
      anchor.setAttribute('aria-label', current.nameAdded)
    }
    // Keep [title] present for code that uses it to identify the control.
    // Put the real value back before native click and after hover or focus.
    anchor.setAttribute('title', '')
    changes.observe(anchor, { attributes: true, attributeFilter: ['title'] })
    if (keyboard || performance.now() < warmUntil) show()
    else timer = window.setTimeout(show, hoverDelay)
  }

  const changes = new MutationObserver(() => {
    const next = current?.anchor.getAttribute('title')
    if (next === '') return
    if (!next) { close(); return }
    current.title = next
    current.anchor.setAttribute('title', '')
    if (bubble.isConnected) show()
  })
  const decorated = new Map()
  function dictationLabel(tip) {
    for (const node of decorated.keys()) if (!node.isConnected) decorated.delete(node)
    if (decorated.has(tip)) return
    const label = tip.querySelector('[data-slot="tooltip-label"]')
    const node = label?.firstChild
    if (node?.nodeType !== Node.TEXT_NODE || label.childNodes.length !== 1) return
    const original = node.data
    const word = root.matches(':lang(ru)') ? ['Голосовая диктовка', 'Диктовать'] : ['Voice dictation', 'Dictate']
    if (original !== word[0]) return
    const trigger = document.querySelector(mic + ':is(:hover, :focus-visible)')
    if (!trigger) return
    const phase = trigger.getAttribute('data-hcv-dictation-hub')
    const shown = phase ? trigger.getAttribute('aria-label') : word[1]
    if (!shown) return
    node.data = shown
    const description = tip.querySelector('[role="tooltip"]')?.firstChild
    const described = description?.nodeType === Node.TEXT_NODE && description.data === original ? description : null
    if (described) described.data = shown
    const key = phase !== 'transcribing' && keybindLabel('composer.dictate', undefined, '+')
    const badge = key && document.createElement('kbd')
    if (badge) {
      badge.textContent = key
      badge.setAttribute('aria-hidden', 'true')
      label.append(badge)
    }
    decorated.set(tip, { node, described, original, shown, badge })
  }
  function clearDictationLabels() {
    for (const { node, described, original, shown, badge } of decorated.values()) {
      if (node.data === shown) node.data = original
      if (described?.data === shown) described.data = original
      badge?.remove()
    }
    decorated.clear()
  }
  function sync() {
    if (!root.matches(active)) {
      clearDictationLabels()
      close()
    }
  }
  const theme = new MutationObserver(sync)
  theme.observe(root, { attributes: true, attributeFilter: ['data-hermes-theme', 'data-hermes-codex-visual'] })
  sync()
  ctx.addEventListener(document, 'pointerover', open, true)
  ctx.addEventListener(document, 'pointerout', event => {
    if (current && current.anchor.contains(event.target) && !(event.relatedTarget instanceof Node && current.anchor.contains(event.relatedTarget))) close()
  }, true)
  ctx.addEventListener(document, 'focusin', event => open(event, true), true)
  ctx.addEventListener(document, 'focusout', event => {
    if (current?.anchor.contains(event.target) && !(event.relatedTarget instanceof Node && current.anchor.contains(event.relatedTarget))) close()
  }, true)
  ctx.addEventListener(document, 'pointerdown', close, true)
  ctx.addEventListener(document, 'click', close, true)
  ctx.addEventListener(document, 'keydown', event => { if (event.key === 'Escape') close() }, true)
  ctx.addEventListener(document, 'scroll', close, true)
  ctx.addEventListener(window, 'resize', close)
  ctx.addEventListener(window, 'blur', close)
  ctx.addEventListener(window, 'hashchange', close)
  colors.addEventListener('change', close)
  ctx.onDispose(() => {
    theme.disconnect()
    clearDictationLabels()
    colors.removeEventListener('change', close)
    close()
  })
  return dictationLabel
}
