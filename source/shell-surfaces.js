import { createElement as h, useLayoutEffect, useRef } from 'react'
import { STATUSBAR_AREAS, useI18n, useTheme } from '@hermes/plugin-sdk'
import { mountCSS, mountStyle } from './style-scope.js'
import { codexIconRules, codexIconStyle, codexReference as codex } from './codex-reference.js'

// Hermes appends contributions after its own buttons. Mount the disclosure
// before their group so the Tab order matches the visual order. Keep the
// original controls mounted for the draft's device menu and native shortcuts.
function StatusDisclosure({ storage }) {
  const selected = useTheme().themeName === 'codex-workspace'
  const { locale } = useI18n()
  const marker = useRef(null)
  useLayoutEffect(() => {
    const items = marker.current?.parentElement
    if (!items?.matches('[data-slot="statusbar"] > div:first-of-type') || items.inert) return
    const normal = matchMedia('(forced-colors: none)')
    const ru = locale?.toLowerCase().startsWith('ru')
    const previousId = items.id
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.dataset.hcvStatusToggle = ''
    const icon = document.createElement('span')
    icon.setAttribute('aria-hidden', 'true')
    Object.assign(icon.style, codexIconStyle('right'))
    toggle.append(icon)
    if (!previousId) items.id = 'hcv-status-items'
    toggle.setAttribute('aria-controls', items.id)
    items.dataset.hcvStatusItems = ''
    let open = storage.get('status-items-open', false) === true
    function sync() {
      toggle.hidden = !normal.matches
      items.inert = normal.matches && !open
      toggle.setAttribute('aria-expanded', String(open))
      toggle.title = ru
        ? open ? 'Свернуть кнопки строки состояния' : 'Развернуть кнопки строки состояния'
        : open ? 'Collapse status bar controls' : 'Expand status bar controls'
      toggle.setAttribute('aria-label', toggle.title)
    }
    toggle.addEventListener('click', () => {
      open = !open
      items.setAttribute('data-hcv-status-motion', '')
      sync()
      storage.set('status-items-open', open)
    })
    normal.addEventListener('change', sync)
    sync()
    items.before(toggle)
    return () => {
      normal.removeEventListener('change', sync)
      toggle.remove()
      items.inert = false
      if (!previousId) items.removeAttribute('id')
      items.removeAttribute('data-hcv-status-items')
      items.removeAttribute('data-hcv-status-motion')
    }
  }, [selected, locale, storage])
  return selected ? h('span', { ref: marker, hidden: true }) : null
}

export function registerShellSurfaces(ctx, active) {
  // Use one stable StatusbarItem across the host's periodic status refreshes.
  ctx.register({
    id: 'status-disclosure', area: STATUSBAR_AREAS.left,
    data: { id: 'hcv-status-disclosure', render: () => h(StatusDisclosure, { storage: ctx.storage }) },
  })
  // Files and Review share this native aside. The class pair also identifies
  // them when their group moves to a different dock or a narrow overlay.
  const panel = `${active} aside[class~="before:pointer-events-none"][class~="pt-(--titlebar-height)"]`
  const overlay = `${active} :is([data-narrow-overlay="files"], [data-narrow-overlay="review"])`
  const panelEntrance = `:is(${panel}:not([data-narrow-overlay] *), ${overlay})`
  const collapsedFiles = '[data-tree-tab="files"][data-vertical]:only-child'
  const filesTrack = `${active} [data-tree-split] > div:has(> [data-tree-group] > div > [role="tablist"] > ${collapsedFiles})`
  const header = `${panel} [class~="group/project-header"]`
  const label = `${panel} span:has(> .dither[aria-hidden="true"])`
  const empty = `${panel} > div:has(> button > .codicon-folder-opened)`
  const openFolder = `${empty} > button`
  const rows = `${panel} :is([data-project-tree] [class~="group/row"], [class~="group/review-row"])`
  const panelActions = `${panel} :is([class~="group/project-header"], [class~="group/review-row"], [data-suppress-pane-reveal-side]) button[data-size="icon-xs"]`
  // ReviewScopeRow renders both controls, with TabDropdown used by the native narrow layout.
  const scopeRow = '[data-suppress-pane-reveal-side]:has(> div > button[aria-pressed]):has(> div > button[aria-haspopup="menu"])'
  const reviewScope = `${panel} > ${scopeRow}`
  const reviewHeader = `${panel}:has(> ${scopeRow}) > [class~="group/project-header"]`
  const reviewPicker = `${reviewScope} > div > button[aria-haspopup="menu"]`
  const reviewFooter = `${panel} > [data-suppress-pane-reveal-side]:has(> div > textarea):has(> div > button > span.underline)`
  const askForPr = `${reviewFooter} > div > button:has(> span.underline)`
  const previewToolbar = `${active} .flex.h-full.flex-col.overflow-hidden.bg-transparent > .flex.h-7.shrink-0.items-center.justify-end.gap-3:has(> button.underline-offset-4, > div > button > :is(svg.tabler-icon-pencil, svg.tabler-icon-x))`
  const previewActions = `:is(${previewToolbar} > button, ${previewToolbar} > div > button)`

  const footer = `${active} [data-slot="statusbar"]`
  const statusToggle = `${footer} > [data-hcv-status-toggle]`
  const statusItems = `${footer} > [data-hcv-status-items]`
  const statusActions = `:is(${footer} > div > :is(button, a[href]), ${footer} [data-slot="connection-switcher"] button[aria-haspopup="menu"])`
  const profiles = `${active} [data-slot="profile-rail"]`
  const gateway = `${active} [data-slot="dropdown-menu-content"]:has(> .text-sm > div > div > button > svg.tabler-icon-power)`
  const gatewayTools = `${gateway} > .text-sm > .flex:first-child > div > button`

  // The native layout editor is a draggable card outside the dialog system.
  const layouts = `${active} div[class~="w-[26rem]"][class~="z-50"]:has(> header h2):has(> div > div > section .grid-cols-4)`
  const layoutCards = `${layouts} section :is(.grid > button[aria-pressed], [class~="group/preset"] > button:first-child)`
  const layoutHandles = `${active} [data-tree-group] > .cursor-grab.outline-dashed > span:has(> .codicon-gripper)`
  const sheet = document.createElement('style')
  sheet.dataset.hcvShellSurfaces = ''
  sheet.textContent = `
@media (forced-colors: none) {
  /* A solo Files rail should take no width when collapsed. The titlebar
     button still restores the native zone. Leave shared tab strips intact. */
  ${filesTrack} { display: none; }
  ${footer} {
    block-size: 26px;
    padding: 2px 6px;
    font-family: var(--hcv-ui-font);
  }
  ${statusToggle} {
    display: grid;
    place-items: center;
    flex: none;
    inline-size: 26px;
    margin-inline-end: -6px;
    padding: 0;
    border-radius: 7px;
    color: var(--hcv-muted);
  }
  ${statusToggle} > span { inline-size: 14px; block-size: 14px; }
  ${statusToggle}[aria-expanded="true"] > span { rotate: 180deg; }
  ${statusItems} { margin-inline-end: auto; }
  ${statusItems}[inert] { display: none; }
  ${statusActions} {
    border-radius: 7px;
    font-size: 11px;
    line-height: 16px;
  }
  ${statusActions}:is([aria-expanded="true"], [aria-pressed="true"], [data-state="open"]) {
    background-color: var(--hcv-selected);
    color: var(--hcv-text);
  }
  ${profiles} { font-family: var(--hcv-ui-font); }
  ${profiles} button { border-radius: 7px; }
  :is(${statusToggle}, ${statusActions}, ${profiles} button):focus-visible {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -2px;
  }
}
@media (forced-colors: none) and (hover: hover) {
  ${statusToggle}:hover, ${statusActions}:hover:not(:disabled, [aria-disabled="true"]) {
    background-color: var(--hcv-hover-menu);
  }
}
@media (forced-colors: none) and (prefers-reduced-motion: no-preference) {
  ${statusToggle}, ${statusActions} {
    transition: background-color var(--hcv-enter-time) var(--hcv-ease), color var(--hcv-enter-time) var(--hcv-ease);
  }
  ${statusToggle} > span { transition: rotate 150ms var(--hcv-enter); }
  ${statusItems} { clip-path: inset(0); }
  ${statusItems}[data-hcv-status-motion] {
    transition: clip-path 180ms var(--hcv-enter), translate 180ms var(--hcv-enter),
      opacity 150ms var(--hcv-enter), display 180ms allow-discrete;
  }
  ${statusItems}[data-hcv-status-motion][inert] { clip-path: inset(0 100% 0 8px); translate: -8px 0; opacity: 0; }
  @starting-style {
    ${statusItems}[data-hcv-status-motion] { clip-path: inset(0 100% 0 8px); translate: -8px 0; opacity: 0; }
  }
}
`
  mountStyle(ctx, sheet)
  mountCSS(ctx, 'data-hcv-shell-panels', `
@media (forced-colors: none) {
  ${panel} {
    background-color: var(--hcv-sidebar);
    border-color: var(--hcv-hairline);
    box-shadow: none;
    font-family: var(--hcv-ui-font);
  }
  ${panel}.border-l { border-start-end-radius: 12px; }
  ${panel}.border-r { border-start-start-radius: 12px; }
  ${overlay}.right-0 { border-start-start-radius: 12px; border-end-start-radius: 12px; }
  ${overlay}.left-0 { border-start-end-radius: 12px; border-end-end-radius: 12px; }
  ${header} { block-size: 32px; gap: 2px; padding-inline: 12px 6px; }
  ${reviewHeader} { padding-inline: 8px; }
  ${reviewScope} { padding: 0 8px 4px; }
  ${reviewScope} > div:has(> button[aria-pressed]) { display: none; }
  ${reviewScope} > div:has(> button[aria-haspopup="menu"]) { display: flex; block-size: auto; padding: 0; }
  ${reviewPicker}, ${askForPr} {
    min-inline-size: 0;
    max-inline-size: 100%;
    block-size: ${codex.quietControl.height};
    border-radius: ${codex.quietControl.radius};
    color: var(--hcv-muted);
    font: 500 12px/16px var(--hcv-ui-font);
  }
  ${reviewPicker} { gap: 6px; padding-inline: 8px; }
  ${reviewPicker} > .codicon { flex: none; }
  ${codexIconRules(`${reviewPicker} > .codicon-chevron-down`, 'down')}
  ${reviewFooter} { padding: 8px; gap: 4px; }
  ${askForPr} { padding-inline: 8px 28px; background-color: transparent; }
  ${askForPr} > span { text-decoration-line: none; }
  ${label} {
    gap: 6px;
    padding-inline-start: 0;
    color: var(--hcv-muted);
    font-size: 12px;
    font-weight: 500;
    line-height: 16px;
    letter-spacing: normal;
    text-transform: none;
  }
  ${label} > .dither { display: none; }
  ${label} > span.leading-none { line-height: inherit; }
  ${empty} { gap: 10px; }
  ${empty} > span:has(> .dither) { font-size: 13px; }
  ${empty} > span > span.truncate { white-space: normal; }
  ${openFolder} {
    block-size: auto;
    min-block-size: 30px;
    max-inline-size: 100%;
    padding: 5px 12px;
    gap: 6px;
    border: 1px solid var(--hcv-hairline);
    border-radius: 999px;
    background: var(--hcv-form-surface);
    color: var(--hcv-text);
    font-size: 12px;
    line-height: 16px;
    white-space: normal;
  }
  ${openFolder} > .codicon-folder-opened { flex: none; inline-size: 16px; block-size: 16px; }
  ${codexIconRules(`${openFolder} > .codicon-folder-opened`, 'folderOpen')}
  ${rows} {
    margin-inline: 6px;
    border-radius: 8px;
    font-size: 12px;
  }
  ${rows}[aria-selected="true"] { background-color: var(--hcv-selected); color: var(--hcv-text); }
  ${panelActions} { border-radius: 7px; }
  ${codexIconRules(`${panel} [data-project-tree] .codicon-folder`, 'folder')}
  ${codexIconRules(`${panel} [data-project-tree] .codicon-folder-opened`, 'folderOpen')}
  :is(${openFolder}, ${panelActions}, ${reviewPicker}, ${askForPr}):focus-visible {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -2px;
  }
}
@media (forced-colors: none) and (hover: hover) {
  :is(${openFolder}, ${panelActions}):hover:not(:disabled, [aria-disabled="true"]) {
    background-color: var(--hcv-hover-menu);
  }
  :is(${reviewPicker}, ${askForPr}):is(:hover, [data-state="open"]):not(:disabled) {
    background-color: var(--hcv-hover-menu);
    color: var(--hcv-text);
  }
  ${rows}:hover:not([aria-selected="true"]) { background-color: var(--hcv-hover); }
}
@media (forced-colors: none) and (prefers-reduced-motion: no-preference) {
  ${panelEntrance} {
    opacity: 1;
    translate: 0 0;
    transition: opacity ${codex.summaryTime} var(--hcv-enter), translate ${codex.summaryTime} var(--hcv-enter);
  }
  :is(${panel}.border-r, ${overlay}.left-0) { --hcv-pane-enter-x: -8px; }
  @starting-style {
    ${panelEntrance} { opacity: .2; translate: var(--hcv-pane-enter-x, 8px) 0; }
  }
  ${openFolder} {
    transition: background-color var(--hcv-enter-time) var(--hcv-ease), color var(--hcv-enter-time) var(--hcv-ease);
  }
}
`, {
    surface: 'aside[class~="before:pointer-events-none"][class~="pt-(--titlebar-height)"], [data-narrow-overlay="files"], [data-narrow-overlay="review"]',
    retainAfterFirstUse: true,
  })
  mountCSS(ctx, 'data-hcv-shell-preview-toolbar', `
@media (forced-colors: none) {
  ${previewToolbar} {
    block-size: auto;
    min-block-size: 32px;
    flex-wrap: wrap;
    padding: 3px 8px;
    gap: 2px;
    border-color: var(--hcv-hairline);
    font-family: var(--hcv-ui-font);
  }
  ${previewActions} {
    min-block-size: 24px;
    padding: 3px 7px;
    border-radius: 7px;
    font-size: 11px;
    font-weight: 500;
    line-height: 16px;
  }
  ${previewToolbar} > button.underline {
    background-color: var(--hcv-selected);
    color: var(--hcv-text);
    text-decoration: none;
  }
  ${codexIconRules(`${previewActions} > svg.tabler-icon-pencil`, 'edit')}
  ${previewActions}:focus-visible {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -2px;
  }
}
@media (forced-colors: none) and (hover: hover) {
  ${previewActions}:not(.bg-primary):hover:not(:disabled, [aria-disabled="true"]) {
    background-color: var(--hcv-hover-menu);
  }
}
`, { surface: '.flex.h-7.shrink-0.items-center.justify-end.gap-3', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-shell-gateway', `
@media (forced-colors: none) {
  ${gateway} > .text-sm { font-family: var(--hcv-ui-font); }
  ${gateway} > .text-sm > .flex:first-child { padding: 10px 12px; gap: 8px; }
  ${gateway} > .text-sm > .flex:first-child > div:first-child { gap: 4px; font-size: 12px; line-height: 15px; }
  ${gateway} [class~="text-[0.62rem]"] {
    font-size: 11px;
    line-height: 16px;
    font-weight: 500;
    letter-spacing: normal;
    text-transform: none;
  }
  ${gatewayTools} { inline-size: 24px; block-size: 24px; border-radius: 999px; }
  ${codexIconRules(`${gatewayTools} > svg.tabler-icon-refresh:not(.animate-spin)`, 'refresh')}
  ${codexIconRules(`${gatewayTools} > svg.tabler-icon-layout-dashboard`, 'system')}
  ${gatewayTools}:focus-visible {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -2px;
  }
}
@media (forced-colors: none) and (hover: hover) {
  ${gatewayTools}:hover:not(:disabled, [aria-disabled="true"]) {
    background-color: var(--hcv-hover-menu);
  }
  ${gatewayTools}:has(> svg.tabler-icon-power):hover { color: var(--destructive); }
}
@media (forced-colors: none) and (prefers-reduced-motion: no-preference) {
  ${gatewayTools} {
    transition: background-color var(--hcv-enter-time) var(--hcv-ease), color var(--hcv-enter-time) var(--hcv-ease);
  }
}
`, { surface: '[data-slot="dropdown-menu-content"] svg.tabler-icon-power', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-shell-layouts', `
@media (forced-colors: none) {
  ${layouts} {
    border-color: var(--hcv-hairline);
    border-radius: 16px;
    background: var(--hcv-menu);
    box-shadow: var(--hcv-menu-shadow);
    font-family: var(--hcv-ui-font);
  }
  ${layouts} > header h2 { font-size: 15px; line-height: 20px; }
  ${layouts} > header button, ${layouts} section button { border-radius: 8px; }
  ${layouts} section > span {
    font-size: 12px;
    font-weight: 500;
    letter-spacing: normal;
    text-transform: none;
  }
  ${layoutCards} { border-radius: var(--hcv-popup-button-radius); }
  ${layoutCards} > span { font-size: 11px; line-height: 15px; }
  ${layoutHandles} {
    gap: 6px;
    padding: 4px 10px;
    border-color: var(--hcv-hairline);
    border-radius: 999px;
    background: var(--hcv-menu);
    font: 500 12px/16px var(--hcv-ui-font);
    letter-spacing: normal;
    text-transform: none;
  }
  ${layouts} button:focus-visible {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -2px;
  }
}
@media (forced-colors: none) and (prefers-reduced-motion: no-preference) {
  ${layouts} {
    opacity: 1;
    scale: 1;
    transition: opacity var(--hcv-enter-time) var(--hcv-enter), scale var(--hcv-enter-time) var(--hcv-enter);
  }
  @starting-style {
    ${layouts} { opacity: 0; scale: .98; }
  }
}
`, { surface: 'div[class~="w-[26rem]"][class~="z-50"], .cursor-grab.outline-dashed', retainAfterFirstUse: true })
}
