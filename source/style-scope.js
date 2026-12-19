const scopes = new WeakMap()
const hiddenPane = '[data-pane-hidden], [hidden]'
const hiddenDescendant = '[data-pane-hidden] *, [hidden] *'
const chatTab = '[data-zone-tabstrip="grp-main"] [role="tab"][data-tree-tab^="session-tile:"]'
const visibleChatTab = `${chatTab}:not(${hiddenDescendant})`
const retainedWorkspaceChat = '[data-workspace-chat-layer] [data-chat-surface]'
const keptChat = `${visibleChatTab}, ${retainedWorkspaceChat}`
const chatOwners = `${chatTab}, ${retainedWorkspaceChat}`

function findSurface(branch, selector, raw) {
  if (branch.matches?.(selector)) return branch
  if (!branch.firstElementChild) return null
  const found = branch.querySelector(selector)
  if (!found || found.matches(selector)) return found
  // After reparenting, keep only a match whose current ancestry satisfies
  // the visibility condition, including when another pane has the same slot.
  for (const node of branch.querySelectorAll(raw)) if (node.matches(selector)) return node
  return null
}

export const chatStyles = {
  surface: '[data-chat-surface], [data-slot="composer-surface"]',
  retainAcrossChatTabs: true,
  retainParsed: true,
}

export function registerStyleScope(ctx, theme) {
  const root = document.documentElement
  const entries = []
  const attributes = new Set(['hidden', 'data-pane-hidden', 'aria-selected'])
  let watches = new Map()
  let missing = ''
  let observedAttributes = 0
  let queued = false
  let disposed = false

  function update() {
    queued = false
    if (disposed) return
    const enabled = root.dataset.hermesTheme === theme
    const [route, query] = location.hash.slice(2).split('?', 2)
    const screen = route.split('/')[0]
    const tab = screen === 'settings' ? new URLSearchParams(query).get('tab') : null
    const needed = new Map()
    function present(selector, raw = selector) {
      let watch = watches.get(selector)
      if (!watch) {
        watch = { raw, node: findSurface(document, selector, raw) }
        watches.set(selector, watch)
      }
      needed.set(selector, watch)
      return Boolean(watch.node)
    }
    for (const { sheet, anchor, screens, tabs, surface, visibleSurface, retainAcrossChatTabs, retainParsed, retainAfterFirstUse } of entries) {
      const mounted = sheet.isConnected
      const parsed = enabled && mounted && retainParsed ? sheet.sheet : null
      // Selectors bounded to their own surface can stay active after use.
      // Attaching or removing those sheets forces a document-wide style pass.
      const retained = retainAfterFirstUse && mounted
      let visible = enabled && (retained || !screens && !surface)
      if (enabled && screens?.includes(screen) && (!tabs || tabs.includes(tab))) visible = true
      if (enabled && surface && !visible) {
        // Keep already-needed chat CSS active while the native workspace owns
        // the parked transcript, including pages that hide the main tab strip.
        const alreadyActive = mounted && !parsed?.disabled
        visible = Boolean(retainAcrossChatTabs && alreadyActive && present(keptChat, chatOwners))
        if (!visible) visible = present(visibleSurface, surface)
        if (visible && retainAcrossChatTabs && !alreadyActive) present(keptChat, chatOwners)
      }
      if (parsed) {
        // Park the shared chat styles in cascade order, without applying
        // their rules until a chat surface needs them again.
        if (parsed.disabled !== !visible) parsed.disabled = !visible
      } else if (visible && !mounted) {
        anchor.after(sheet)
      } else if (!visible && mounted) {
        sheet.remove()
      }
    }
    watches = needed
    missing = [...watches.values()].filter(watch => !watch.node).map(watch => watch.raw).join(', ')
    if (watches.size && observedAttributes !== attributes.size) {
      bodyChanges.observe(document.body, {
        subtree: true, childList: true, attributes: true, attributeFilter: [...attributes],
      })
      observedAttributes = attributes.size
    } else if (!watches.size && observedAttributes) {
      bodyChanges.disconnect()
      observedAttributes = 0
    }
  }

  function schedule() {
    if (queued || disposed) return
    queued = true
    queueMicrotask(update)
  }

  const within = (node, selector) => node.matches(selector) ? node : node.firstElementChild && node.querySelector(selector)
  const bodyChanges = new MutationObserver(records => {
    const appearing = new Set(), changed = new Set()
    for (const record of records) {
      if (record.type === 'childList') {
        for (const node of record.addedNodes) if (node.nodeType === 1 && node.isConnected) appearing.add(node)
        for (const node of record.removedNodes) if (node.nodeType === 1) changed.add(node)
      } else {
        // Hovering a command or option also changes aria-selected.
        if (record.attributeName === 'aria-selected' && !record.target.hasAttribute('data-tree-tab')) continue
        changed.add(record.target)
        if ((record.attributeName === 'hidden' || record.attributeName === 'data-pane-hidden') &&
            record.target.hasAttribute(record.attributeName)) continue
        appearing.add(record.target)
      }
    }
    // Keep one live element per condition. A replacement elsewhere in the
    // window matters only when that element was removed, hidden or deselected.
    for (const branch of changed) {
      for (const [selector, watch] of watches) {
        const node = watch.node
        if (node && branch.contains(node) && (!node.isConnected || !node.matches(selector))) {
          watches.delete(selector)
          schedule()
        }
      }
    }
    // A portal or streaming fragment can introduce a previously absent
    // surface. Search only that fragment; already visible surfaces keep theirs.
    if (!missing) return
    for (const branch of appearing) {
      if (!within(branch, missing)) continue
      for (const [selector, watch] of watches) {
        if (watch.node) continue
        watch.node = findSurface(branch, selector, watch.raw)
        if (watch.node) schedule()
      }
    }
  })
  const themeChanges = new MutationObserver(schedule)
  themeChanges.observe(root, { attributes: true, attributeFilter: ['data-hermes-theme'] })
  function refreshRoute() {
    // Screens can reuse DOM and change only class, role or inline style.
    // Recheck absent or obsolete elements once on navigation.
    for (const [selector, watch] of watches) {
      if (!watch.node?.isConnected || !watch.node.matches(selector)) watches.delete(selector)
    }
    schedule()
  }
  ctx.addEventListener(window, 'hashchange', refreshRoute)
  ctx.addEventListener(window, 'popstate', refreshRoute)
  if (window.navigation) ctx.addEventListener(window.navigation, 'currententrychange', refreshRoute)
  scopes.set(ctx, (sheet, conditions) => {
    // Keep the cascade in registration order across theme changes and remounts.
    const anchor = document.createComment('Hermes Codex Visual style')
    document.head.append(anchor)
    const surface = conditions?.surface
    // Audio/video controls and other plugin surfaces can mark an existing
    // host element after mount, without inserting a matching child.
    const raw = conditions?.retainAcrossChatTabs ? `${surface || ''}, ${chatOwners}` : surface
    for (const match of raw?.matchAll(/\[(data-[\w-]+)/g) || []) attributes.add(match[1])
    const visibleSurface = surface && `:is(${surface}):not(${hiddenPane}, ${hiddenDescendant})`
    entries.push({ sheet, anchor, ...conditions, visibleSurface })
    schedule()
  })
  ctx.onDispose(() => {
    disposed = true
    scopes.delete(ctx)
    themeChanges.disconnect()
    bodyChanges.disconnect()
    watches.clear()
    for (const { sheet, anchor } of entries) {
      sheet.remove()
      anchor.remove()
    }
  })
}

export function mountStyle(ctx, sheet, conditions) {
  scopes.get(ctx)(sheet, conditions)
}

export function mountCSS(ctx, marker, text, conditions) {
  const sheet = document.createElement('style')
  sheet.setAttribute(marker, '')
  sheet.textContent = text
  mountStyle(ctx, sheet, conditions)
}
