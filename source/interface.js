import { mountCSS, mountStyle } from './style-scope.js'
import { host } from '@hermes/plugin-sdk'
import { codexIconRules, codexMask, codexReference as codex } from './codex-reference.js'
import { committedFiber } from './sidebar-recents.js'
import { isAntigravityProvider } from './model-speed-data.js'
import { commandPaletteStyles, commandRoot } from './command-palette.js'

const menus = ':is([data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"], [data-slot="context-menu-content"], [data-slot="context-menu-sub-content"], [data-slot="select-content"]):not([data-hcv-window-menu-content])'
const modelCatalogSelector = '[data-slot="dropdown-menu-content"]:has(> [data-slot="dropdown-menu-search"]):has(> [data-slot="dropdown-menu-item"] > .codicon-settings-gear)'
const modelCatalog = '[data-hcv-model-catalog]'
const modelRow = '[data-slot="dropdown-menu-sub-trigger"]'
const modelMeta = `${modelRow} > span > span.uppercase.tracking-wide, ${modelRow} > [data-slot="badge"].uppercase.tracking-wide`
const sidebarMenu = '[data-hcv-sidebar-menu]'
const effortBadge = 'data-hcv-model-effort'
const hiddenVariantBadge = 'data-hcv-hidden-model-variant'
// Compact labels from Hermes' lib/reasoning-effort.ts, including route clamps.
const effortLabels = new Set(['Off', 'Min', 'Low', 'Med', 'High', 'XHigh', 'Max', 'Ultra'])
const items = ':is([data-slot^="dropdown-menu-"][role^="menuitem"], [data-slot^="context-menu-"][role^="menuitem"], [data-slot="select-item"])'
const menuRows = `${menus} ${items}`
const popover = '[data-slot="popover-content"]'
const button = ':is(button, [role="button"], [data-slot="button"])'
const dialog = '[data-slot="dialog-content"]'
const dialogOverlay = '[data-slot="dialog-overlay"]'
const notification = '[data-slot="card-stack-surface"] > div > [data-slot="alert"][aria-live]'
const notificationStack = `[data-slot="card-stack"]:has(> [data-slot="card-stack-front"] > ${notification})`
const overlays = '[data-overlay-surface]'
const selectTriggers = ':is([data-slot="select-trigger"], [data-slot="searchable-select-trigger"], [data-slot="compact-select-trigger"])'
const fields = `:is([data-slot="input"]:not([type="file"], [type="checkbox"], [type="range"], [type="color"]), ${selectTriggers}, [data-slot="textarea"])`
const checks = ':is([data-slot="checkbox"], [data-slot="checkbox-mark"])'
const checkIcon = ':is(.codicon-check, svg.tabler-icon-check)'
const commandItems = '[data-slot="command-item"]'
const commandMenuSearch = `${popover} [data-slot="command-input-wrapper"]:has(> [data-slot="command-input"]):not(:has(> svg))`
const menuSearch = `:is([data-slot="dropdown-menu-search"], ${commandMenuSearch})`
const menuButtons = ':is([data-hcv-draft-menu], [data-hcv-recents-menu], [data-hcv-queue-menu], [data-hcv-message-menu]) button'
const enabledItem = `${menuRows}:not([data-disabled], [aria-disabled="true"])`
const highlightedItem = `${enabledItem}:is(:focus, [data-highlighted], [data-kb-active], [data-state="open"])`
const toggle = '[data-slot="switch"][role="switch"]'
const thumb = '[data-slot="switch-thumb"]'
const pageTabs = '[data-tour="page-tabs"]'
const pageShell = 'section.h-full.min-w-0.overflow-hidden:not([data-chat-surface])'
const settingsViews = new Map([
  ['providers', ['pview', 'accounts']],
  ['keys', ['kview', 'tools']],
  ['billing', ['bview', 'overview']],
])

const menuGlyphs = {
  'archive': 'archive', 'check': 'check', 'check-all': 'markRead', 'chevron-down': 'down',
  'chevron-right': 'right', 'close': 'close', 'copy': 'copy', 'edit': 'edit',
  'folder': 'folder', 'folder-library': 'folder', 'folder-opened': 'folderOpen',
  'new-folder': 'folderPlus', 'pin': 'pin', 'pinned': 'pin', 'pinned-dirty': 'pin',
  'refresh': 'refresh', 'symbol-color': 'palette', 'target': 'target', 'trash': 'trash',
  'clock': 'schedule', 'root-folder': 'folder', 'account': 'person', 'pulse': 'system',
  'list-filter': 'filter', 'add': 'plus', 'kebab-vertical': 'more', 'ellipsis': 'more', 'settings-gear': 'settings',
}

function screenFromRoute() {
  const name = window.location.hash.match(/^#\/(settings|command-center|session-import|capabilities|messaging|artifacts|cron|agents|profiles|starmap|webhooks)(?:[/?#]|$)/)?.[1]
  return name || ''
}

function hideAntigravityVariant(badge, label) {
  if ((label !== 'Flash' && label !== 'Thinking') || badge.hasAttribute('data-model-menu-row-badge')) return false
  // The native row owns the same provider identity in groups, search and Favorites.
  for (let fiber = committedFiber(badge); fiber; fiber = fiber.return) {
    const props = fiber.memoizedProps
    if (typeof props?.family?.id === 'string' && typeof props.provider?.slug === 'string') {
      return isAntigravityProvider(props.provider.slug)
    }
  }
  return false
}

function markModelBadge(badge) {
  const label = badge.textContent.trim()
  const levels = label.split('→')
  badge.toggleAttribute(effortBadge, levels.every(level => effortLabels.has(level)))
  // Only a direct settings chip describes the selected tier. A nested
  // "Fast" can be part of a different model's identity.
  const speed = badge.parentElement.matches(modelRow) && /^(?:быстрая|ультрабыстрая|fast|ultrafast)$/iu.test(label)
  badge.toggleAttribute(hiddenVariantBadge, speed || hideAntigravityVariant(badge, label))
}

function watchModelBadges(ctx) {
  const catalogs = new Set()
  const menuChanges = { childList: true, subtree: true, characterData: true }
  function attach(menu) {
    if (catalogs.has(menu)) return
    catalogs.add(menu)
    menu.toggleAttribute('data-hcv-model-catalog', true)
    for (const badge of menu.querySelectorAll(modelMeta)) markModelBadge(badge)
    observer.observe(menu, menuChanges)
  }

  // The host mounts the menu in a portal directly under body. A working
  // transcript can contain thousands of nodes outside that portal.
  function discover(branch) {
    if (branch.matches(modelCatalogSelector)) attach(branch)
    if (!branch.firstElementChild) return
    for (const menu of branch.querySelectorAll(modelCatalogSelector)) attach(menu)
  }
  const observer = new MutationObserver(records => {
    let removed = false
    for (const menu of catalogs) {
      if (menu.isConnected) continue
      menu.removeAttribute('data-hcv-model-catalog')
      catalogs.delete(menu)
      removed = true
    }
    if (removed) {
      observer.disconnect()
      observer.observe(document.body, { childList: true })
      for (const menu of catalogs) observer.observe(menu, menuChanges)
    }
    for (const record of records) {
      if (record.target !== document.body) continue
      for (const node of record.addedNodes) {
        if (node.nodeType === 1 && node.isConnected) discover(node)
      }
    }
    // Search and model changes affect only the replaced rows and badges.
    const badges = new Set()
    for (const { target, addedNodes } of records) {
      if (target === document.body) continue
      const element = target.nodeType === 1 ? target : target.parentElement
      const changed = element?.closest(modelMeta)
      if (changed) badges.add(changed)
      for (const node of addedNodes) {
        if (node.nodeType !== 1) continue
        if (node.matches(modelMeta)) badges.add(node)
        for (const badge of node.querySelectorAll(modelMeta)) badges.add(badge)
      }
    }
    for (const badge of badges) if (badge.isConnected) markModelBadge(badge)
  })
  observer.observe(document.body, { childList: true })
  discover(document.body)
  ctx.onDispose(() => {
    observer.disconnect()
    for (const menu of catalogs) menu.removeAttribute('data-hcv-model-catalog')
    catalogs.clear()
    for (const badge of document.querySelectorAll(`[${effortBadge}], [${hiddenVariantBadge}]`)) {
      badge.removeAttribute(effortBadge)
      badge.removeAttribute(hiddenVariantBadge)
    }
  })
}

function catalogGroupHover(ctx) {
  // Hermes uses this attribute only for a group-wide CSS hover effect that
  // Codex already suppresses. Avoid invalidating every sibling on each move.
  const marker = 'data-catalog-hover-group'
  const selector = '[' + marker + ']'
  const disabled = new Map()
  let watching = false
  function disable(node) {
    const groups = node.matches(selector) ? [node] : node.querySelectorAll(selector)
    for (const group of groups) {
      disabled.set(group, group.getAttribute(marker))
      group.removeAttribute(marker)
    }
  }
  function restore(group, value) {
    group.setAttribute(marker, value)
    disabled.delete(group)
  }
  const mounts = new MutationObserver(records => {
    for (const [group, value] of disabled) {
      if (!group.isConnected) restore(group, value)
    }
    for (const { addedNodes } of records) {
      for (const node of addedNodes) {
        if (node instanceof Element && node.isConnected) disable(node)
      }
    }
  })
  function sync(enabled) {
    if (enabled === watching) return
    watching = enabled
    mounts.disconnect()
    if (enabled) {
      disable(document.body)
      mounts.observe(document.body, { subtree: true, childList: true })
    } else {
      for (const [group, value] of disabled) restore(group, value)
    }
  }
  ctx.onDispose(() => sync(false))
  return sync
}

export function registerInterface(ctx, active) {
  watchModelBadges(ctx)
  const suppressCatalogHover = catalogGroupHover(ctx)
  const root = document.documentElement
  const contrast = matchMedia('(forced-colors: none)')
  const setScreen = () => {
    const screen = screenFromRoute()
    const enabled = root.matches(active)
    suppressCatalogHover(enabled && contrast.matches && screen === 'capabilities')
    if (!enabled || !screen) root.removeAttribute('data-hcv-screen')
    else if (root.dataset.hcvScreen !== screen) root.dataset.hcvScreen = screen
    if (root.dataset.hcvScreen === 'settings') {
      const params = new URLSearchParams(location.hash.split('?')[1])
      const tab = params.get('tab') || 'config:model'
      const view = settingsViews.get(tab)
      const page = view ? params.get(view[0]) || view[1] : params.get('page') || ''
      if (root.dataset.hcvSettingsTab !== tab) root.dataset.hcvSettingsTab = tab
      if (root.dataset.hcvSettingsPage !== page) root.dataset.hcvSettingsPage = page
    } else {
      root.removeAttribute('data-hcv-settings-tab')
      root.removeAttribute('data-hcv-settings-page')
    }
  }
  const observer = new MutationObserver(setScreen)
  observer.observe(root, { attributes: true, attributeFilter: ['data-hermes-theme', 'data-hermes-codex-visual'] })
  ctx.addEventListener(window, 'hashchange', setScreen)
  ctx.addEventListener(window, 'popstate', setScreen)
  ctx.addEventListener(contrast, 'change', setScreen)
  if (window.navigation) ctx.addEventListener(window.navigation, 'currententrychange', setScreen)
  ctx.onDispose(() => {
    observer.disconnect()
    root.removeAttribute('data-hcv-screen')
    root.removeAttribute('data-hcv-settings-tab')
    root.removeAttribute('data-hcv-settings-page')
  })
  setScreen()

  const rescan = '[data-catalog-actions] button[aria-label]:has(> svg.tabler-icon-refresh)'
  ctx.addEventListener(document, 'click', event => {
    if (!root.matches(active) || screenFromRoute() !== 'capabilities' || event.defaultPrevented) return
    const control = event.target.closest?.(rescan)
    if (!control || control.matches(':disabled, [aria-disabled="true"]')) return
    // The native click owns the scan. Its promise is not exposed to plugins.
    const russian = root.lang.toLowerCase().startsWith('ru')
    host.notify({
      id: 'hermes-codex-visual:plugins-rescan',
      kind: 'info',
      message: russian ? 'Запущено сканирование плагинов' : 'Plugin scan started',
    })
  })

  const pages = `${active}:is([data-hcv-screen="capabilities"],[data-hcv-screen="messaging"],[data-hcv-screen="artifacts"]) ${pageShell}`
  const animatedPages = `${active}:is([data-hcv-screen="messaging"],[data-hcv-screen="artifacts"]) ${pageShell}`
  const capabilities = `${active}[data-hcv-screen="capabilities"] ${pageShell}`
  // Tables and review cards borrow the overlay marker to keep composer focus
  // away. Page padding would move their buttons between pointerdown and click.
  // Activity is a dialog with its own backdrop. Its overlay marker is for keyboard routing.
  const shown = `${active} ${overlays}:not(:where([data-hcv-table-scroll], [data-hcv-proposal-part="card"], [data-hcv-activity]))`
  const sessions = `${active}[data-hcv-screen="command-center"] ${overlays} main`
  const pageSearch = 'div:has(> svg.tabler-icon-search + input[placeholder])'
  const capabilitySearch = `${capabilities} div:has(> svg.tabler-icon-search):has(> input[placeholder])`
  const catalogCard = `${capabilities} [data-catalog-card]`
  const mutedArtwork = ':is([data-entry-id="desktop:kanban"], [data-entry-id="desktop:hermes-bots"], [data-entry-id$=":desktop:kanban"], [data-entry-id$=":desktop:hermes-bots"])'
  const plainCatalogCard = `${catalogCard}:is(:not([data-catalog-editorial-art]), ${mutedArtwork})`
  const catalogFilters = `${capabilities} [data-catalog-filters]`
  const filterMode = `${catalogFilters} .catalog-filter-row > .inline-grid:has(> button[aria-pressed])`
  const filterPopup = `${active}[data-hcv-screen="capabilities"] ${popover}:has(> [data-catalog-expanded-filters], > .flex.flex-wrap > button[aria-pressed])`
  const filterChips = `:is(${catalogFilters} .catalog-filter-chips > button, ${filterPopup} button[aria-pressed])`
  const filterTrigger = `${catalogFilters} .catalog-filter-trigger > button`
  const catalogActions = `${capabilities} [data-catalog-actions] button[data-slot="button"]`
  const catalogControls = `:is(${filterMode} > button, ${filterChips}, ${filterTrigger}, ${catalogActions})`
  // Once named/saved, a native tab's context-menu wrapper overwrites its
  // data-slot. The tree-tab id and content structure stay the same.
  const tabs = `${active} [data-zone-tabstrip] [role="tab"][data-tree-tab]:has(> .pane-tab-content):not([data-vertical])`
  const mainTabs = tabs.replace('[data-zone-tabstrip]', '[data-zone-tabstrip="grp-main"]')
  const projectRow = `${active} [data-sessions-project]:not([data-sessions-mode]) > :first-child`
  const paneAdd = `${active} [data-zone-tabstrip] button:has(> .codicon-add)`
  const card = `${active} [data-hcv-context-card]`
  const catalogDetail = `${active}[data-hcv-screen="capabilities"] [data-slot="dialog-content"]:has([data-catalog-detail])`
  const nav = `${shown} [data-tour="overlay-nav"]`
  const notice = `${active} ${notification}`
  const noticeDetails = `${notice} details > summary`
  const dialogButtons = `${active} :is(${dialog} [data-slot="dialog-close-button"], ${dialog} :is([data-slot="dialog-footer"], footer) button[data-slot="button"])`
  const quietDialogButtons = `${dialogButtons}:is([data-variant="ghost"], [data-variant="outline"], [data-variant="secondary"], [data-slot="dialog-close-button"])`
  const popoverButtons = `${active} ${popover} button[data-slot="button"]`
  const quietPopoverButtons = `${popoverButtons}:is([data-variant="ghost"], [data-variant="outline"], [data-variant="secondary"])`
  const noticeButtons = `${active} ${notification} button[data-slot="button"]`
  const quietNoticeButtons = `${noticeButtons}:is([data-variant="ghost"], [data-variant="outline"], [data-variant="secondary"])`
  const switchThumb = codex.switch.height - codex.switch.offset * 2
  const switchTravel = codex.switch.width - codex.switch.height
  const sheet = document.createElement('style')
  sheet.dataset.hcvInterface = ''
  sheet.textContent = `
@media (forced-colors: none) {
  ${active} {
    --hcv-unit: ${codex.spacing}px;
    --hcv-ui-font: ${codex.font};
    --hcv-enter: ${codex.enter};
    --hcv-exit: ${codex.exit};
    --hcv-ease: ${codex.hover};
    --hcv-move: ${codex.move};
    --hcv-enter-time: ${codex.enterTime};
    --hcv-exit-time: ${codex.exitTime};
    --hcv-menu-start-scale: ${codex.menuStartScale};
    /* Codex Desktop menu/form/action radii. See 0fff881d427a.css and e77f816560c6.css. */
    --hcv-menu-radius: calc(5 * var(--hcv-unit));
    --hcv-dialog-radius: calc(6 * var(--hcv-unit));
    --hcv-popup-button-radius: 10px;
    /* Desktop AppMenu (Lhpx.MX) and surface tokens in 9ec44337a842.css. */
    --hcv-dropdown-radius: 16px;
    --hcv-dropdown-row-radius: 12px;
    --hcv-dropdown-background: light-dark(#fff, #2d2d2d);
    --hcv-dropdown-text: light-dark(#1a1c1f, #dfdfdf);
    --hcv-dropdown-muted: light-dark(rgb(26 28 31 / .495), rgb(255 255 255 / .498));
    --hcv-dropdown-outline: light-dark(rgb(26 28 31 / .078), rgb(255 255 255 / .084));
    --hcv-dropdown-ring: 0 0 0 .5px var(--hcv-dropdown-outline);
    --hcv-dropdown-shadow: var(--hcv-dropdown-ring), 0 8px 16px -4px #0000001f;
    --hcv-popover-shadow: var(--hcv-dropdown-ring), 0 4px 8px -2px #0000001a;
    --hcv-dropdown-hover: light-dark(rgb(26 28 31 / .0535), rgb(255 255 255 / .078));
    --hcv-hover-menu: color-mix(in srgb, var(--hcv-text) 8%, transparent);
    --hcv-hairline: color-mix(in srgb, var(--hcv-text) 11%, transparent);
    --hcv-form-surface: color-mix(in srgb, var(--hcv-text) 4%, var(--hcv-chat));
    --hcv-menu-shadow: 0 12px 32px rgba(0,0,0,.15), 0 2px 6px rgba(0,0,0,.09);
  }
  ${active}[data-hermes-mode="dark"] {
    --hcv-hover-menu: color-mix(in srgb, var(--hcv-text) 12%, transparent);
    --hcv-menu-shadow: 0 12px 32px rgba(0,0,0,.28), 0 2px 6px rgba(0,0,0,.19);
  }
  ${active}[data-hermes-glass] {
    --translucency-glass-keep: 100% !important;
  }

  @supports (corner-shape: superellipse(1.5)) {
    ${active} { --hcv-dropdown-radius: 20px; --hcv-dropdown-row-radius: 15px; }
  }
  /* A button label can carry its own underline independently of the button. */
  ${active} :is(${button}, ${button} :where(.underline, [class*=':underline'])) {
    text-decoration-line: none;
  }

  /* Compact controls: the hover target includes the whole row, with a
     stable trailing slot so titles don't jump when the actions appear. */
  ${tabs} {
    box-sizing: border-box;
    block-size: 32px;
    min-block-size: 32px;
    max-block-size: 32px;
    align-self: center;
    margin-inline: 2px;
    padding-inline: 4px;
    border: 0;
    border-radius: 8px;
    box-shadow: none;
    background: transparent;
    color: var(--hcv-muted);
  }
  ${tabs}[data-closeable] { --pane-tab-close-width: 22px; padding-inline-end: var(--pane-tab-close-width); }
  ${mainTabs} {
    block-size: 28px;
    min-block-size: 28px;
    max-block-size: 28px;
    padding-inline: 8px;
  }
  ${mainTabs}[data-closeable] { padding-inline-end: calc(var(--pane-tab-close-width) + 4px); }
  ${tabs}[data-closeable]:hover > .pane-tab-content { mask-image: none; }
  ${tabs}[data-active="true"], ${tabs}[data-selected] { color: var(--hcv-text); background: var(--hcv-selected); }
  ${tabs} .pane-tab-content span { text-transform: none; letter-spacing: normal; }
  ${tabs} .pane-tab-content .truncate {
    font: 500 13px/18px var(--hcv-ui-font);
    letter-spacing: 0;
    text-transform: none;
    text-overflow: ellipsis;
    unicode-bidi: plaintext;
  }
  ${tabs} .pane-tab-content > span:first-child { margin-inline: 4px 0; }
  ${codexIconRules(`${tabs} .pane-tab-content .codicon-folder`, 'folder')}
  ${codexIconRules(`${paneAdd} > .codicon-add`, 'plus')}
  ${paneAdd} {
    inline-size: 26px;
    block-size: 26px;
    margin-inline: 2px;
    border-radius: 7px;
  }
  ${codexIconRules(`${active} [data-titlebar-cluster] .codicon-settings-gear`, 'settings')}
  ${codexIconRules(`${active} [data-titlebar-cluster] .codicon-comment-discussion`, 'hud')}
  ${codexIconRules(`${active} [data-titlebar-cluster] .codicon-arrow-swap`, 'swap')}
  ${codexIconRules(`${active} [data-titlebar-cluster] .codicon-layout`, 'layout')}
  ${projectRow} {
    min-block-size: ${codex.sidebar.rowHeight}px;
    border-radius: ${codex.sidebar.rowRadius}px;
    padding-inline: 2px 4px;
    color: var(--hcv-text);
    cursor: default;
  }
  ${projectRow} [data-slot="row-button"] > span { text-decoration: none; }
  ${projectRow} [data-row-actions] button:focus-visible,
  ${projectRow}[data-hcv-preview-open] [data-row-actions] button,
  ${projectRow} > [data-row-actions]:has(> [data-state="open"][aria-haspopup="menu"]) button { opacity: 1; }
  ${projectRow} [data-row-actions] button > .codicon { font-size: 14px !important; }
  ${codexIconRules(`${projectRow} [data-row-actions] .codicon-kebab-vertical`, 'more')}
  ${codexIconRules(`${projectRow} [data-row-actions] .codicon-add`, 'newChat')}
  ${codexIconRules(`${active} [data-tour="sessions-sidebar"] [data-row-actions] .codicon-kebab-vertical`, 'more')}
  ${codexIconRules(`${active} [data-tour="sessions-sidebar"] .codicon-list-filter`, 'filter')}

  ${active} [data-hcv-context-card] button:focus-visible,
  ${shown} :is(button, a, input, textarea, select):focus-visible,
  ${projectRow} :is(button, a):focus-visible {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -2px;
  }
  :is(${pages}, ${shown}) ${pageSearch} > input:focus-visible { outline: none; }

  @media (hover: hover) and (pointer: fine) {
    ${tabs}:not([data-active="true"], [data-selected]):hover { background-color: var(--hcv-hover); }
    ${projectRow}:hover { background-color: var(--hcv-sidebar-highlight); }
    ${paneAdd}:hover { background-color: var(--hcv-hover); }
  }
  @media (prefers-reduced-motion: no-preference) {
    ${tabs}, ${paneAdd}, ${card} button {
      transition: background-color var(--hcv-enter-time) var(--hcv-ease),
        color var(--hcv-enter-time) var(--hcv-ease),
        border-color var(--hcv-enter-time) var(--hcv-ease);
    }
  }
  @media (any-hover: none) {
    ${projectRow} [data-row-actions] button { opacity: 1; }
  }
  @keyframes hcv-menu-in {
    from { opacity: 0; transform: scale(var(--hcv-menu-start-scale)); }
    to { opacity: 1; transform: scale(1); }
  }
  @keyframes hcv-menu-out {
    from { opacity: 1; transform: scale(1); }
    to { opacity: 0; transform: scale(var(--hcv-menu-start-scale)); }
  }
  @keyframes hcv-surface-in {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  @keyframes hcv-surface-out {
    from { opacity: 1; }
    to { opacity: 0; }
  }
}
`
  mountStyle(ctx, sheet)
  mountCSS(ctx, 'data-hcv-interface-notices', `
@media (forced-colors: none) {
  ${active} ${notificationStack} :is([data-slot="card-stack-surface"], [data-slot="card-stack-edge"]) {
    border-color: var(--hcv-hairline);
    border-radius: var(--hcv-menu-radius);
    background-color: var(--hcv-menu);
    box-shadow: var(--hcv-menu-shadow);
  }
  ${notice} {
    column-gap: 10px;
    font-family: var(--hcv-ui-font);
  }
  ${notice} [data-slot="alert-title"] {
    font-size: 14px;
    font-weight: 600;
    line-height: 1.4;
    letter-spacing: -.01em;
  }
  ${notice} [data-slot="alert-description"] {
    color: var(--hcv-muted);
    font-size: 13px;
    line-height: 1.5;
  }
  ${notice} [data-slot="alert-description"] > p:first-child { line-height: inherit; }
  ${noticeDetails} {
    inline-size: fit-content;
    margin-inline-start: -6px;
    padding: 2px 6px;
    border-radius: 7px;
    cursor: pointer;
  }
  ${notice} details > div { border-radius: var(--hcv-popup-button-radius); }
  ${noticeButtons} {
    border-radius: var(--hcv-popup-button-radius);
    font-family: var(--hcv-ui-font);
    transition: none;
  }
  ${noticeButtons}:focus-visible,
  ${noticeDetails}:focus-visible {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -2px;
  }
  @media (hover: hover) and (pointer: fine) {
    ${noticeDetails}:hover,
    ${quietNoticeButtons}:hover:not(:disabled, [aria-disabled="true"]) {
      background-color: var(--hcv-hover-menu);
      color: var(--hcv-text);
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    ${noticeButtons}, ${noticeDetails} {
      transition: background-color var(--hcv-enter-time) var(--hcv-ease),
        color var(--hcv-enter-time) var(--hcv-ease);
    }
  }
}
`, { surface: '[data-slot="card-stack-surface"], [data-slot="alert"][aria-live]', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-interface-controls', `
@media (forced-colors: none) {
  /* Native checkbox and checkbox-mark need different selectors: the mark
     renders a child icon only when selected and is itself decorative. */
  ${active} ${checks} {
    inline-size: 16px;
    block-size: 16px;
    flex: 0 0 16px;
    border: 1px solid color-mix(in srgb, var(--hcv-text) 28%, transparent);
    border-radius: 4px;
  }
  ${active} ${checks}:is([data-state="checked"], [data-state="indeterminate"], :has(> ${checkIcon})) {
    border-color: transparent;
    background-color: var(--hcv-action);
    color: var(--hcv-ink);
  }
  ${codexIconRules(`${active} ${checks} ${checkIcon}`, 'check')}
  ${active} ${fields} {
    border-radius: 8px;
    min-inline-size: 0;
    font-family: var(--hcv-ui-font);
  }
  ${codexIconRules(`${active} ${selectTriggers} > .codicon-chevron-down`, 'down')}
  ${codexIconRules(`${active} ${selectTriggers} > .codicon-chevron-up`, 'down')}
  ${active} ${selectTriggers} > .codicon-chevron-up { rotate: 180deg; }
  ${active} :is(${fields}, [data-slot="checkbox"]):focus-visible {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -2px;
  }
}
`, {
    surface: '[data-slot="checkbox"], [data-slot="checkbox-mark"], [data-slot="select-trigger"], [data-slot="searchable-select-trigger"], [data-slot="compact-select-trigger"], [data-slot="textarea"], [data-overlay-surface] [data-slot="input"], [data-slot="dialog-content"] [data-slot="input"], [data-hcv-search-open] [data-slot="input"]',
    retainAfterFirstUse: true,
  })
  mountCSS(ctx, 'data-hcv-interface-switches', `
@media (forced-colors: none) {
  ${active} ${toggle} {
    box-sizing: border-box;
    inline-size: ${codex.switch.width}px;
    min-inline-size: ${codex.switch.width}px;
    block-size: ${codex.switch.height}px;
    padding-inline: ${codex.switch.offset - 1}px;
    justify-content: flex-start;
    border: 1px solid var(--hcv-stroke);
    border-radius: 999px;
    background-color: var(--hcv-selected);
    box-shadow: none;
  }
  ${active} ${toggle}[data-state="checked"] { background-color: var(--hcv-action); border-color: transparent; }
  ${active} ${toggle} > ${thumb} {
    inline-size: ${switchThumb}px;
    block-size: ${switchThumb}px;
    translate: 0 0;
    transform: none;
    background-color: var(--hcv-text);
  }
  ${active} ${toggle}[data-state="checked"] > ${thumb} {
    translate: ${switchTravel}px 0;
    background-color: var(--hcv-ink);
  }
  ${active} ${toggle}[data-state="checked"]:dir(rtl) > ${thumb} { translate: -${switchTravel}px 0; }
  ${active} ${toggle}:is(:disabled, [aria-disabled="true"]) { opacity: .5; }
  ${active} ${toggle}:focus-visible {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -2px;
  }
  @media (hover: hover) and (pointer: fine) {
    ${active} ${toggle}[data-state="unchecked"]:not(:disabled, [aria-disabled="true"]):hover {
      background-color: color-mix(in srgb, var(--hcv-selected) 88%, var(--hcv-text));
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    ${active} ${toggle} {
      transition: background-color ${codex.switch.trackTime} linear ${codex.switch.trackDelay},
        border-color var(--hcv-enter-time) var(--hcv-ease);
    }
    ${active} ${toggle} > ${thumb} {
      transition: translate ${codex.switch.thumbTime} var(--hcv-move),
        background-color var(--hcv-enter-time) var(--hcv-ease);
    }
  }
}
`, { surface: '[data-slot="switch"][role="switch"]', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-interface-menu-buttons', `
@media (forced-colors: none) {
  /* Codex Desktop bf55123332b3.css: menu item focus is a fill, with
     native outline behavior in forced colors. */
  ${active} ${menuButtons}:focus-visible:not(:disabled, [aria-disabled="true"]) {
    background-color: var(--hcv-dropdown-hover);
    color: var(--hcv-text);
  }
  ${active} ${menuButtons}:focus {
    outline: none;
    box-shadow: none;
  }
  @media (hover: hover) and (pointer: fine) {
    ${active} ${menuButtons}:hover:not(:disabled, [aria-disabled="true"]) {
      background-color: var(--hcv-dropdown-hover);
    }
  }
}
`, { surface: '[data-hcv-draft-menu-open], [data-hcv-queue-menu], [data-hcv-message-menu], [data-hcv-recents-menu]', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-interface-popups', `
@media (forced-colors: none) {
  /* Native Radix menus retain focus, arrow keys, radio semantics and placement. */
  ${active} :is(${menus}, ${popover}) {
    border: 0;
    border-radius: var(--hcv-dropdown-radius);
    background-color: var(--hcv-dropdown-background);
    color: var(--hcv-dropdown-text);
    box-shadow: var(--hcv-dropdown-shadow);
    backdrop-filter: none;
    font-family: var(--hcv-ui-font);
    --tw-enter-blur: 0px;
    --tw-exit-blur: 0px;
    animation: none;
  }
  ${active} :is([data-slot="context-menu-content"], [data-slot="context-menu-sub-content"], ${popover}) {
    box-shadow: var(--hcv-popover-shadow);
  }
  @supports (corner-shape: superellipse(1.5)) {
    ${active} :is(${menus}, ${popover}), ${active} ${menuRows} { corner-shape: superellipse(1.5); }
  }
  ${popoverButtons} {
    border-radius: var(--hcv-popup-button-radius);
    font-family: var(--hcv-ui-font);
    transition: none;
  }
  ${popoverButtons}:focus-visible {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -2px;
  }
  ${active} ${menus} { padding: 4px; font-size: 13px; line-height: calc(1.25 / .875); }
  ${active} [data-slot="dropdown-menu-content"]${sidebarMenu} {
    inline-size: max-content;
    min-inline-size: min(160px, var(--radix-dropdown-menu-content-available-width, 100vw));
    max-inline-size: min(calc(100vw - 16px), var(--radix-dropdown-menu-content-available-width, 100vw));
  }
  ${active} [data-hcv-sidebar-menu] { translate: var(--hcv-sidebar-menu-shift, 0px) 0; }
  ${active} ${menuRows} {
    position: relative;
    min-block-size: 28px;
    border-radius: var(--hcv-dropdown-row-radius);
    gap: 6px;
    padding-block: 4px;
    padding-inline: 8px;
    font-size: 13px;
    font-weight: 430;
    line-height: calc(1.25 / .875);
  }
  ${active} ${menuRows}:not([data-variant="destructive"]) { color: var(--hcv-dropdown-text); }
  ${active} ${highlightedItem} {
    background-color: var(--hcv-dropdown-hover);
  }
  ${active} ${menus} :is([data-slot="dropdown-menu-separator"], [data-slot="context-menu-separator"], [data-slot="select-separator"]) {
    margin: 4px 8px;
    background: var(--hcv-dropdown-outline);
  }
  ${codexIconRules(`${active} ${items} ${checkIcon}`, 'check')}
  ${active} ${items}:focus {
    outline: none;
    box-shadow: none;
  }
  @media (hover: hover) and (pointer: fine) {
    ${active} ${enabledItem}:hover { background-color: var(--hcv-dropdown-hover); }
    ${quietPopoverButtons}:hover:not(:disabled, [aria-disabled="true"]) {
      background-color: var(--hcv-hover-menu);
      color: var(--hcv-text);
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    ${popoverButtons} {
      transition: background-color var(--hcv-enter-time) var(--hcv-ease),
        color var(--hcv-enter-time) var(--hcv-ease);
    }
    ${active} :is(${menus}, ${popover}) {
      transform-origin: var(--hcv-sidebar-menu-origin, var(--radix-dropdown-menu-content-transform-origin,
        var(--radix-context-menu-content-transform-origin,
        var(--radix-popover-content-transform-origin,
        var(--radix-select-content-transform-origin, center top)))));
    }
    ${active} :is(${menus}, ${popover})[data-state="open"] {
      animation: hcv-menu-in var(--hcv-enter-time) var(--hcv-enter) both;
    }
    ${active} :is(${menus}, ${popover})[data-state="closed"] {
      animation: hcv-menu-out var(--hcv-exit-time) var(--hcv-exit) both;
      pointer-events: none;
    }
  }
}
`, { screens: ['capabilities'], surface: `:is(${menus}, ${popover}, ${items})`, retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-interface-menu-glyphs', `
@media (forced-colors: none) {
  ${Object.entries(menuGlyphs).filter(([native]) => native !== 'check').map(([native, name]) => codexIconRules(`${active} ${items} .codicon-${native}`, name)).join('')}
}
`, {
    surface: '[data-slot="dropdown-menu-content"] .codicon:not(.codicon-check), [data-slot="dropdown-menu-sub-content"] .codicon:not(.codicon-check), [data-slot="context-menu-content"] .codicon:not(.codicon-check), [data-slot="context-menu-sub-content"] .codicon:not(.codicon-check), [data-slot="select-content"] .codicon:not(.codicon-check)',
    retainAfterFirstUse: true,
  })
  mountCSS(ctx, 'data-hcv-interface-model-catalog', `
${active} ${modelCatalog} :is([${effortBadge}], [${hiddenVariantBadge}]),
${active} ${modelCatalog} [class~="group/label"] > .tabular-nums:is([data-slot="badge"], [data-slot="tooltip-trigger"]),
${active} ${modelCatalog} ${modelRow} > button[aria-pressed] { display: none !important; }
/* The host already delays submenu handoff. A second entrance/exit keeps
   the previous model painted over the next one during quick switches. */
${active} ${modelCatalog},
${active} [data-hcv-model-options] { animation: none !important; }
${active} [data-hcv-model-list] {
  inline-size: min(224px, calc(100vw - 16px));
  min-inline-size: 0;
  max-inline-size: calc(100vw - 16px);
}
${active} [data-hcv-model-list] ${modelRow}:not([aria-haspopup]) > .codicon-chevron-right { display: none !important; }
${active} [data-hcv-model-list] ${modelRow} > span > span.min-w-0.truncate {
  white-space: normal;
  overflow-wrap: anywhere;
}
@media (forced-colors: none) {
  ${active} [data-hcv-model-list] ${modelRow}[role="menuitem"]:hover:not(:has(> .codicon-check)) {
    background-color: var(--hcv-dropdown-hover);
  }
}
${active} ${modelCatalog} :is([data-slot="dropdown-menu-item"][class~="group/label"], [data-slot="dropdown-menu-label"]) {
  text-transform: lowercase;
  letter-spacing: normal;
}
@media (forced-colors: none) {
  /* The menu combobox input and separator are separate in Codex ZZgR/bqtn. */
  ${active} ${menuSearch} {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    border: 0;
    background: transparent;
    box-shadow: none;
  }
  ${active} ${menuSearch}::before {
    content: "";
    flex: none;
    inline-size: 16px;
    block-size: 16px;
    background: var(--hcv-dropdown-muted);
    mask: ${codexMask('activitySearch')} center / contain no-repeat;
    pointer-events: none;
  }
  ${active} ${menuSearch} > input {
    flex: 1;
    min-inline-size: 0;
    block-size: auto;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--hcv-dropdown-text);
    font: 430 13px/calc(1.25 / .875) var(--hcv-ui-font);
    outline: none;
    box-shadow: none;
  }
  ${active} ${menuSearch} > input::placeholder { color: var(--hcv-dropdown-muted); opacity: 1; }
  ${active} ${commandMenuSearch} {
    position: relative;
    margin-block-end: 0;
    padding-block-end: 14px;
  }
  ${active} ${commandMenuSearch}::after {
    content: "";
    position: absolute;
    inset: auto 8px 4px;
    block-size: 1px;
    background: var(--hcv-dropdown-outline);
    pointer-events: none;
  }
  ${active} [data-slot="dropdown-menu-search"] + [data-slot="dropdown-menu-separator"] {
    block-size: 1px;
    margin: 4px 8px;
    background: var(--hcv-dropdown-outline);
  }
  /* Match the general menu highlight's specificity so the selected model
     keeps only its checkmark as the selection indicator. */
  ${active} ${menus}${modelCatalog} ${modelRow}[role="menuitem"]:has(> .codicon-check) {
    background-color: transparent;
  }
}
`, { surface: '[data-slot="dropdown-menu-search"], [data-slot="command-input-wrapper"]', retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-interface-dialogs', `
@media (forced-colors: none) {
  ${active} :is(${dialog}, ${dialogOverlay}) { animation: none; }
  /* A dialog on a route overlay already has a blurred layer behind it.
     Use Codex's solid scrim here to avoid sampling that layer a second time. */
  ${active}[data-hcv-screen] ${dialogOverlay} {
    backdrop-filter: none;
    background-color: light-dark(#0000004d, #00000080);
  }
  ${active} ${dialog} {
    background-color: var(--hcv-menu);
    backdrop-filter: none;
    border: 1px solid var(--hcv-hairline);
    border-radius: var(--hcv-dialog-radius);
    box-shadow: var(--hcv-menu-shadow);
    font-family: var(--hcv-ui-font);
  }
  ${active} ${dialog} [data-slot="dialog-title"] {
    /* DialogHeader mUDD.c7, default titleSize=dialog. */
    font-size: 18px;
    font-weight: 500;
    line-height: 28px;
    letter-spacing: normal;
  }
  ${active} ${dialog} [data-slot="dialog-description"] {
    font-size: 14px;
    line-height: 1.5;
    letter-spacing: normal;
  }
  ${active} :is(${dialog}, ${dialogOverlay})[data-state="closed"] { pointer-events: none; }
  ${dialogButtons} {
    border-radius: var(--hcv-popup-button-radius);
    font-family: var(--hcv-ui-font);
    transition: none;
  }
  ${active} ${dialog} button:focus-visible,
  ${dialogButtons}:focus-visible {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -2px;
  }
  @media (hover: hover) and (pointer: fine) {
    ${quietDialogButtons}:hover:not(:disabled, [aria-disabled="true"]) {
      background-color: var(--hcv-hover-menu);
      color: var(--hcv-text);
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    ${dialogButtons} {
      transition: background-color var(--hcv-enter-time) var(--hcv-ease),
        color var(--hcv-enter-time) var(--hcv-ease);
    }
    ${active} ${dialog}[data-state="open"] { animation: hcv-menu-in var(--hcv-enter-time) var(--hcv-enter) both; }
    ${active} ${dialog}[data-state="closed"] { animation: hcv-menu-out var(--hcv-exit-time) var(--hcv-exit) both; }
    ${active} ${dialogOverlay}[data-state="open"] { animation: hcv-surface-in var(--hcv-enter-time) var(--hcv-enter) both; }
    ${active} ${dialogOverlay}[data-state="closed"] { animation: hcv-surface-out var(--hcv-exit-time) var(--hcv-exit) both; }
  }
}
`, { surface: `${dialog}, ${dialogOverlay}`, retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-interface-command-palette', `
@media (forced-colors: none) {
  ${active} ${commandItems} { border-radius: 8px; }
  ${active} ${commandItems}:is(:focus, [data-selected="true"]):not([data-disabled="true"], [aria-disabled="true"]) {
    background-color: var(--hcv-dropdown-hover);
    color: var(--hcv-text);
  }
  ${codexIconRules(`${active} ${commandItems} ${checkIcon}`, 'check')}
  ${active} ${commandItems}:focus {
    outline: none;
    box-shadow: none;
  }
  ${commandPaletteStyles(active)}
}
`, { surface: `${commandRoot}, ${commandItems}`, retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-interface-pages', `
@media (forced-colors: none) {
  /* Shells share spacing but keep their own controls, labels and content. */
  ${pages}, ${shown} {
    font-family: var(--hcv-ui-font);
    --conversation-text-font-size: 14px;
    --conversation-caption-font-size: 12px;
    --conversation-caption-line-height: 18px;
  }
  ${pages} [data-tour="artifact-card"] {
    border: 1px solid var(--hcv-hairline);
    border-radius: 12px;
    background: var(--hcv-form-surface);
  }
  ${pages} ${pageTabs} button {
    min-block-size: 30px;
    padding-inline: 12px;
    border-radius: 8px;
    font-size: 13px;
    line-height: 18px;
  }
  ${pages} ${pageTabs} button:is([aria-current], [aria-selected="true"], [data-active="true"]) {
    color: var(--hcv-text);
    background: var(--hcv-selected);
  }
  :is(${pages}, ${shown}) ${pageSearch} {
    min-block-size: 32px;
    gap: 8px;
    padding: 0 10px;
    border: 1px solid var(--hcv-hairline);
    border-radius: 8px;
    opacity: 1;
    background-color: var(--hcv-form-surface);
  }
  :is(${pages}, ${shown}) ${pageSearch}:focus-within { border-color: var(--hcv-focus); }
  :is(${pages}, ${shown}) ${pageSearch} > input {
    height: auto;
    min-block-size: 30px;
    font-size: 13px;
    line-height: 18px;
  }
  ${codexIconRules(`:is(${pages}, ${shown}) ${pageSearch} > svg.tabler-icon-search`, 'search')}
  @media (hover: hover) and (pointer: fine) {
    ${pages} [data-tour="artifact-card"]:hover {
      border-color: var(--hcv-stroke);
      background: var(--hcv-hover);
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    ${animatedPages}, ${shown} > div > [data-glass-raised] {
      animation: hcv-surface-in var(--hcv-enter-time) var(--hcv-enter);
    }
    :is(${pages}, ${shown}) ${pageSearch}, ${nav} button,
    ${sessions} > div > div > ul > li, ${pages} :is([data-tour="artifact-card"], ${pageTabs} button) {
      transition: background-color var(--hcv-enter-time) var(--hcv-ease),
        color var(--hcv-enter-time) var(--hcv-ease), border-color var(--hcv-enter-time) var(--hcv-ease);
    }
  }
}
`, { screens: ['capabilities', 'messaging', 'artifacts'], surface: overlays, retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-interface-catalog', `
@media (forced-colors: none) {
  /* Codex's catalog cards use a border and a quiet fill on hover.
     The Hermes featured carousel and artwork keep their native layout. */
  ${catalogCard} {
    border-radius: 16px;
    box-shadow: none;
    filter: none;
    opacity: 1;
    transition: background-color 100ms var(--hcv-ease), border-color 100ms var(--hcv-ease);
  }
  ${plainCatalogCard} {
    border-color: var(--hcv-dropdown-outline);
    background: var(--hcv-chat);
  }
  ${plainCatalogCard}[data-catalog-variant="hero"] {
    border-radius: 12px;
    background: var(--hcv-form-surface);
  }
  ${catalogCard}::after { content: none; }
  ${catalogCard}${mutedArtwork}::before { content: none; }
  ${catalogCard}${mutedArtwork} > .catalog-card-image { display: none; }
  ${catalogCard}${mutedArtwork} .catalog-card-description {
    color: var(--ui-text-secondary);
  }
  ${catalogCard}:not([data-catalog-variant="hero"]) .catalog-card-title {
    font-size: 14px;
    line-height: 21px;
    font-weight: 500;
  }
  ${catalogCard} .catalog-card-description { font-size: 13px; line-height: 1.625; }
  ${catalogCard} button[aria-haspopup="dialog"]:focus-visible::after {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -3px;
  }
  ${capabilities} .catalog-section-heading h2 {
    color: var(--hcv-text);
    font-size: 16px;
    line-height: 24px;
    font-weight: 500;
    letter-spacing: normal;
  }
  ${capabilities} [data-catalog="skills"] .catalog-section-heading h2 { font-size: 14px; line-height: 21px; }
  ${capabilities} .catalog-section-heading p { font-size: 13px; line-height: calc(1.25 / .875); }
  ${catalogDetail} {
    background: var(--hcv-chat);
    color: var(--hcv-text);
    box-shadow: var(--hcv-menu-shadow);
    font-family: var(--hcv-ui-font);
    --conversation-caption-font-size: 13px;
    --conversation-caption-line-height: 20px;
  }
  ${catalogDetail} [data-slot="dialog-title"] {
    font-size: 18px;
    line-height: 28px;
    font-weight: 600;
  }
  ${catalogDetail} [data-slot="dialog-description"] { font-size: 16px; line-height: 24px; }
  ${catalogDetail} button.row-hover {
    border-radius: 8px;
    border: 1px solid var(--hcv-hairline);
  }
  ${capabilities} ${pageTabs} button {
    min-block-size: 26px;
    block-size: 26px;
    padding-inline: 8px;
    border-radius: 7px;
  }
  ${capabilities} ${pageTabs} button[data-active] > span { text-decoration-line: none; }
  ${capabilities} ${pageTabs} button[data-active="true"] { background-color: var(--hcv-dropdown-hover); }
  /* okCa (739301.37a39f26d6.js), used by the Skills and Plugins catalogs.
     The native scope badge may sit between the search icon and input. */
  ${capabilitySearch} {
    block-size: auto;
    min-block-size: 32px;
    gap: 8px;
    padding: 0 10px;
    border: 1px solid var(--hcv-dropdown-outline);
    border-radius: 999px;
    background-color: transparent;
    box-shadow: none;
    opacity: 1;
  }
  ${capabilitySearch}:focus-within { border-color: var(--hcv-focus); }
  ${capabilitySearch} > input {
    block-size: auto;
    min-block-size: 30px;
    font-size: 14px;
    line-height: 18px;
  }
  ${capabilitySearch} > input:focus-visible { outline: none; }
  ${capabilitySearch} > svg.tabler-icon-search {
    inline-size: 16px;
    block-size: 16px;
    color: var(--hcv-muted);
  }
  ${codexIconRules(`${capabilitySearch} > svg.tabler-icon-search`, 'search')}
  ${capabilities} [data-catalog-actions] { gap: 6px; }
  ${catalogFilters} .catalog-filter-row,
  ${catalogFilters} .catalog-filter-chips { gap: 8px; }
  ${filterMode} {
    padding: 2px;
    gap: 2px;
    border-radius: 999px;
    background: var(--hcv-hover);
  }
  ${catalogControls} {
    border-color: transparent;
    background-color: transparent;
    color: var(--hcv-muted);
    box-shadow: none;
    text-decoration: none;
  }
  ${filterMode} > button,
  ${filterChips} {
    min-block-size: 24px;
    padding-inline: 8px;
    border-radius: 999px;
    font-size: 13px;
    line-height: 18px;
  }
  ${catalogControls}:is([aria-pressed="true"], [data-state="open"]) {
    background-color: var(--hcv-dropdown-hover);
    color: var(--hcv-text);
  }
  ${catalogControls}:focus-visible {
    outline: 2px solid var(--hcv-focus);
    outline-offset: -2px;
  }
  ${catalogFilters} .catalog-filter-trigger > span {
    font-size: 13px;
    letter-spacing: normal;
    text-transform: none;
  }
  ${filterTrigger}, ${catalogActions} {
    min-block-size: 26px;
    border-radius: ${codex.quietControl.radius};
  }
  ${catalogActions}:not([data-size^="icon"]) { padding-inline: 8px; }
  ${catalogControls}:active:not(:disabled) {
    background-color: var(--hcv-hover-menu);
    color: var(--hcv-text);
  }
  ${codexIconRules(`${filterTrigger} > svg.tabler-icon-filter-2`, 'filter')}
  ${codexIconRules(`${capabilities} ${rescan} > svg.tabler-icon-refresh`, 'refresh')}
  @media (hover: hover) and (pointer: fine) {
    ${capabilities} ${pageTabs} button[data-active="false"]:hover { background-color: var(--hcv-dropdown-hover); }
    ${capabilitySearch}:hover:not(:focus-within) { border-color: var(--hcv-stroke); }
    ${catalogControls}:hover:not(:disabled, [aria-pressed="true"], [data-state="open"]) {
      background-color: var(--hcv-dropdown-hover);
      color: var(--hcv-text);
    }
    ${plainCatalogCard}:not([data-catalog-variant="hero"]):hover {
      background-color: var(--hcv-dropdown-hover);
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    ${catalogCard}, ${capabilitySearch}, ${catalogControls} {
      transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    ${catalogCard}, ${capabilitySearch}, ${catalogControls} {
      transition: none;
    }
  }
}
`, { screens: ['capabilities'], retainAfterFirstUse: true })
  mountCSS(ctx, 'data-hcv-interface-overlays', `
@media (forced-colors: none) {
  ${shown} {
    padding: clamp(10px, 2.4vw, 32px);
    background-color: rgb(0 0 0 / .24);
    backdrop-filter: none;
  }
  ${shown} > div > [data-glass-raised] {
    border: 1px solid var(--hcv-hairline);
    border-radius: var(--hcv-dialog-radius);
    background-color: var(--hcv-chat);
    backdrop-filter: none;
    box-shadow: var(--hcv-menu-shadow);
  }
  ${shown} main {
    padding-block-start: 24px;
    padding-block-end: 12px;
  }
  ${nav} { padding: 12px 8px; background: var(--hcv-sidebar); }
  ${nav} button.row-hover {
    height: auto;
    min-height: 30px;
    border: 0;
    border-radius: 8px;
    font-size: 13px;
    gap: 8px;
  }
  ${nav} button.row-hover[aria-current="page"] { background: var(--hcv-selected); color: var(--hcv-text); }
  ${nav} button.row-hover > svg { width: 16px; height: 16px; }
  ${codexIconRules(`${shown} button[data-size="icon-titlebar"] .codicon-close`, 'close')}
  ${codexIconRules(`${nav} button[data-tour="nav-sessions"] > svg`, 'messages')}
  ${codexIconRules(`${nav} button[data-tour="nav-system"] > svg`, 'system')}
  ${codexIconRules(`${nav} button[data-tour="nav-usage"] > svg`, 'usage')}
  ${codexIconRules(`${nav} button[data-tour="nav-maintenance"] > svg`, 'wrench')}

  ${sessions} > header h2 { font-size: 22px; font-weight: 600; line-height: 28px; }
  ${sessions} > header p { margin-block-start: 4px; }
  ${sessions} > header:has(input) > :last-child { flex: 0 1 min(45%, 320px); }
  ${sessions} > header:has(input) > :last-child > div { inline-size: 100%; }
  ${sessions} > div > div > ul > li {
    margin-block: 2px;
    padding: 0 8px 0 0;
    border-radius: 10px;
  }
  ${sessions} > div > div > ul > li > button:first-child {
    min-block-size: 48px;
    padding: 8px 12px;
    border-radius: 10px;
  }
  ${sessions} > div > div > ul > li > button:first-child > div:first-child { font-size: 14px; }
  ${sessions} > div > div > ul > li:focus-within { background: var(--hcv-hover); }

  @media (hover: hover) and (pointer: fine) {
    ${nav} button.row-hover:not([aria-current="page"]):hover,
    ${sessions} > div > div > ul > li:hover { background-color: var(--hcv-hover); }
  }
  @media (max-width: 760px) {
    ${shown} { padding: 16px 8px 8px; }
    ${shown} main { padding-block-start: 8px; }
    ${shown} [data-glass-raised] > div > .grid:has(> [data-tour="overlay-nav"]) {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
    }
    ${nav} { display: none; }
    ${nav} + div { display: flex; }
    ${sessions} > header:has(input) > :last-child { flex: 1 1 100%; }
    ${sessions} > header:has(input) > :last-child > div { max-inline-size: none; }
  }
}
`, { screens: ['settings', 'command-center'], surface: overlays, retainAfterFirstUse: true })
}
