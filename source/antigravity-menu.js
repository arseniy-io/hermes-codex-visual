import { host, queryClient } from '@hermes/plugin-sdk'
import { codexMask } from './codex-reference.js'
import { antigravityCatalog, antigravityChoice, antigravityFlash, antigravityGroup, projectAntigravityProvider } from './antigravity-catalog.js'
import { isAgyGemini, isAntigravityProvider } from './model-speed-data.js'
import { sessionView, updatePlannerLabel } from './model-speed.js'
import { committedFiber } from './sidebar-recents.js'

const catalogMenu = '[data-slot="dropdown-menu-content"]:has(> [data-slot="dropdown-menu-search"])'
const menuSurface = ':is([data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"])'
const openMenu = menuSurface + '[data-state="open"]'
const transcript = '[data-slot="aui_thread-content"]'
const radioGroup = '[data-slot="dropdown-menu-radio-group"]'
const radioItem = '[data-slot="dropdown-menu-radio-item"]'
const modelRow = '[data-slot="dropdown-menu-sub-trigger"].group\\/model'
const hide = 'data-hcv-antigravity-hide'
const copy = 'data-hcv-antigravity-copy'
const check = 'data-hcv-antigravity-check'
const grouped = 'data-hcv-antigravity-model'
const groupName = 'data-hcv-antigravity-name'
const providerMatches = value => typeof value === 'string' && isAntigravityProvider(value.trim().toLowerCase())

function findProps(node, match) {
  for (let fiber = committedFiber(node); fiber; fiber = fiber.return) {
    if (match(fiber.memoizedProps)) return fiber.memoizedProps
  }
  return null
}

const catalogProps = node => findProps(node, props =>
  typeof props?.controller?.select === 'function' && typeof props?.profile === 'string' && 'sessionId' in props)
const optionsProps = node => findProps(node, props =>
  providerMatches(props?.provider) && typeof props?.model === 'string' &&
  typeof props?.onSetOptions === 'function' && typeof props?.onSelectModel === 'function')
const effortOf = node => findProps(node, props => typeof props?.value === 'string')?.value

function ownerOf(props) {
  const profile = props?.profile?.trim() || 'default'
  const connectionId = props?.ownerConnectionId || host.state.connectionId.get()
  return { profile, connectionId, key: JSON.stringify([connectionId || '', profile]) }
}

function storedModels(key) {
  try { return localStorage.getItem(key) } catch { return null }
}

function modelKeys(stored, provider) {
  try {
    const keys = JSON.parse(stored || '[]')
    const prefix = provider + '::'
    return Array.isArray(keys) ? keys.filter(key => typeof key === 'string' && key.startsWith(prefix))
      .map(key => key.slice(prefix.length)) : []
  } catch {
    return []
  }
}

function replaceProviders(query, replacements) {
  const project = data => ({ ...data, providers: data.providers.map(row => replacements.get(row) ?? row) })
  // Preserve the host's structural sharing across refreshes. A failed
  // request must stay failed even when the menu restores its original rows.
  if (query.state.status === 'error' || query.state.isInvalidated) {
    const data = project(query.state.data)
    query.setState({ data })
    return data
  }
  return queryClient.setQueryData(query.queryKey, project, { updatedAt: query.state.dataUpdatedAt })
}

function nativeQuery(props) {
  const key = ['model-options', props.profile.trim() || 'default', props.sessionId || 'global']
  if (props.ownerConnectionId) key.push('owner', props.ownerConnectionId)
  return queryClient.getQueryCache().find({ queryKey: key, exact: true })
}

export function registerAntigravityMenu(ctx, active) {
  if (!queryClient) return
  const root = document.documentElement
  const catalogs = new Map()
  const marked = new Map()
  const labels = new Map()
  const notices = new Map()
  const choices = new Map()
  const menus = new Set()
  let observing = false
  let projection, frame = 0, disposed = false
  let touched = new Set()
  const selections = new Map()
  let writingProjection = false

  const style = document.createElement('style')
  style.dataset.hcvAntigravity = ''
  style.textContent = [
    '[' + hide + '] { display: none !important; }',
    '[' + copy + '] { font-size: 0 !important; }',
    '[' + copy + ']::before { content: attr(' + copy + '); font-size: 13px; }',
    '[' + check + '="true"]::after { content: ""; margin-inline-start: auto; width: 12px; height: 12px; flex: none; background: currentColor; mask: ' + codexMask('check') + ' center / contain no-repeat; }',
    '[' + check + '] > span:has(> .codicon-check) { display: none !important; }',
  ].join('\n')
  document.head.append(style)

  function mark(node, key, value) {
    if (!node) return
    touched.add(node)
    let values = marked.get(node)
    if (!values) marked.set(node, values = new Map())
    const previous = values.get(key)
    const original = node.getAttribute(key)
    if (previous?.value === value && original === value) return
    values.set(key, { original: previous && original === previous.value ? previous.original : original, value })
    if (original !== value) node.setAttribute(key, value)
  }

  function restore(node, values) {
    for (const [key, { original, value }] of values) {
      if (node.getAttribute(key) !== value) continue
      if (original === null) node.removeAttribute(key)
      else node.setAttribute(key, original)
    }
    marked.delete(node)
  }

  function decorateName(row, group) {
    const original = row.querySelector(':scope > span > span.min-w-0.truncate:not([' + groupName + '])')
    if (!original) return
    mark(row, grouped, group.key)
    if (original.textContent === group.title && !labels.has(original)) return
    let name = labels.get(original)
    if (!name) {
      name = document.createElement('span')
      name.className = original.className
      name.setAttribute(groupName, '')
      original.before(name)
      labels.set(original, name)
    }
    if (name.textContent !== group.title) name.textContent = group.title
    mark(original, hide, '')
  }

  function restoreProjection() {
    if (!projection) return
    const { query, originals } = projection
    projection = undefined
    if (query.state.data?.providers?.some(row => originals.has(row))) replaceProviders(query, originals)
  }

  function applyProjection(native = catalogProps(projection.input)) {
    const { query, input, modelCatalog, originals } = projection
    const providers = query.state.data?.providers
    if (!providers) return
    const current = native ? native.controller.current : projection.current
    const favorites = storedModels('hermes.desktop.favorite-models')
    const visible = storedModels('hermes.desktop.visible-models')
    const split = projection.menu.hasAttribute('data-hcv-model-list')
    const inputs = [providers, modelCatalog, current?.provider, current?.model, input.value, favorites, visible, split]
    if (projection.inputs?.every((value, index) => value === inputs[index])) return
    // Both the local bridge and OAuth can be connected. Share one CLI
    // listing, but preserve each provider's IDs, preferences and routing.
    const replacements = new Map()
    const sources = new Map()
    const hasBridge = providers.some(row => isAgyGemini(row.slug))
    for (const row of providers) {
      const agy = providerMatches(row.slug)
      if (!agy && row.slug !== 'openai-codex') continue
      const source = originals.get(row) ?? row
      const sameProvider = current?.provider === row.slug || source.aliases?.includes(current?.provider) ||
        (isAgyGemini(row.slug) && isAgyGemini(current?.provider))
      let next = modelCatalog && agy ? projectAntigravityProvider(source, modelCatalog, {
        current: sameProvider ? current.model : null,
        search: input.value,
        favorites: modelKeys(favorites, source.slug),
        visible: modelKeys(visible, source.slug),
      }) : source
      // Hermes sorts groups by name *after* filtering, then builds its
      // keyboard list from that order. Leading spaces collapse in the label.
      // Keep the original identity as an alias until the menu closes.
      const prefix = row.slug === 'openai-codex' ? '  ' : isAgyGemini(row.slug) || !hasBridge ? ' ' : ''
      if (split && prefix && source.name) {
        const name = source.name.trimStart()
        const aliases = source.aliases ?? []
        next = { ...next, name: prefix + name, aliases: aliases.includes(name) ? aliases : [...aliases, name] }
      }
      if (row.name !== next.name || row.models?.length !== next.models?.length ||
          next.models?.some((id, index) => id !== row.models[index] ||
            row.capabilities?.[id]?.reasoning !== next.capabilities?.[id]?.reasoning) ||
          row.featured_models?.join() !== next.featured_models?.join()) replacements.set(row, next)
      if (replacements.has(row) || originals.has(row)) sources.set(row.slug, source)
    }
    if (replacements.size) {
      writingProjection = true
      try {
        inputs[0] = replaceProviders(query, replacements).providers
      } finally {
        writingProjection = false
      }
    }
    // The query cache can structurally share a different object. Restore
    // only rows we still own, never overwrite a later refresh.
    originals.clear()
    for (const row of inputs[0]) if (sources.has(row.slug)) originals.set(row, sources.get(row.slug))
    projection.inputs = inputs
  }

  function loadCatalog(owner, force = false) {
    let entry = catalogs.get(owner.key)
    if (!entry) catalogs.set(owner.key, entry = {})
    if (entry.pending || (!force && (entry.expires || 0) > Date.now())) return entry.catalog
    const path = '/antigravity/models'
    const request = owner.connectionId && window.hermesDesktop?.api
      ? () => window.hermesDesktop.api({ path: '/api/plugins/hermes-codex-visual' + path,
        connectionId: owner.connectionId, profile: owner.profile, passive: true, timeoutMs: 10000 })
      : () => ctx.rest(path, { timeoutMs: 10000 })
    entry.pending = Promise.resolve().then(request).then(response => {
      const rows = response?.data?.models ?? response?.models
      const catalog = response?.ok !== false && Array.isArray(rows) ? antigravityCatalog(rows) : null
      entry.catalog = catalog?.groups.length ? catalog : undefined
    }).catch(() => { entry.catalog = undefined }).finally(() => {
      entry.expires = Date.now() + (entry.catalog?.groups.length ? 60000 : 10000)
      entry.pending = null
      schedule()
    })
    return entry.catalog
  }

  function decorateOptions(menu, props, group, controller, pending, routeKey) {
    const radios = menu.querySelector(radioGroup)
    if (!group || group.kind === 'model') {
      if (!radios && group) return
      for (const node of menu.children) if (node.hasAttribute('data-slot')) mark(node, hide, '')
      const ru = root.lang.startsWith('ru')
      const message = group ? (ru ? 'Нет настроек' : 'No settings') : pending
        ? (ru ? 'Загрузка каталога…' : 'Loading catalog…')
        : (ru ? 'Каталог Antigravity недоступен' : 'Antigravity catalog unavailable')
      let notice = notices.get(menu)
      if (!notice) {
        notice = document.createElement('div')
        notice.className = 'px-2.5 py-3 text-xs text-(--ui-text-tertiary)'
        menu.append(notice)
        notices.set(menu, notice)
      }
      touched.add(notice)
      if (notice.textContent !== message) notice.textContent = message
      return
    }
    if (!radios) return
    const heading = radios.previousElementSibling
    for (const node of menu.children) {
      if (node !== radios && node !== heading && node.hasAttribute('data-slot')) mark(node, hide, '')
    }
    const planner = group.kind === 'planner'
    if (planner) mark(heading, copy, root.lang.startsWith('ru') ? 'Планировщик' : 'Planner')
    const selected = props.isActive ? antigravityChoice(group, props.model, props.effort || props.defaultEffort) : null
    for (const [index, node] of [...radios.querySelectorAll(radioItem)].entries()) {
      const effort = planner ? null : effortOf(node)
      const choice = planner ? group.choices[index] : group.choices.find(choice => choice.effort === effort)
      if (!choice) {
        mark(node, hide, '')
        continue
      }
      if (planner) {
        const label = choice.planner || choice.label
        mark(node, copy, label)
        mark(node, 'aria-label', label)
      }
      mark(node, 'aria-checked', String(choice === selected))
      mark(node, check, String(choice === selected))
      choices.set(node, { props, group, choice, controller, routeKey })
    }
  }

  function sync() {
    touched = new Set()
    choices.clear()
    const enabled = !disposed && root.matches(active)
    let catalog
    if (enabled) for (const menu of menus) {
      if (!menu.matches(catalogMenu)) continue
      // Multiple panes can own portals at once. Keep the host's document order.
      if (!catalog || (catalog.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_PRECEDING)) catalog = menu
    }
    const input = catalog?.querySelector('input')
    const native = catalogProps(input)
    const query = native && nativeQuery(native)
    const owner = native && ownerOf(native)
    const available = owner && query?.state.data?.providers?.some(row => providerMatches(row.slug)) ? loadCatalog(owner) : null
    const project = query && (available || catalog.hasAttribute('data-hcv-model-list'))
    if (projection && (projection.menu !== catalog ||
        (native && (!project || projection.query !== query || projection.owner !== owner.key)))) {
      restoreProjection()
    }
    if (project) {
      projection ??= { menu: catalog, query, owner: owner.key, originals: new Map() }
      if (projection.input !== input || projection.modelCatalog !== available) {
        projection.rowMarks = undefined
        updatePlannerLabel(input, available)
      }
      Object.assign(projection, { input, modelCatalog: available, current: native.controller.current })
      applyProjection(native)
    }
    if (projection?.rowMarks) {
      touched = new Set(projection.rowMarks)
    } else if (projection?.modelCatalog) {
      for (const row of catalog.querySelectorAll(modelRow)) {
        const props = findProps(row, props => props?.family?.id && providerMatches(props?.provider?.slug))
        const group = antigravityGroup(projection.modelCatalog, props?.family.id)
        if (group) decorateName(row, group)
      }
      projection.rowMarks = new Set(touched)
    }
    if (enabled) {
      for (const menu of menus) {
        if (menu === catalog) continue
        const anchor = menu.querySelector(radioItem) || menu.firstElementChild
        const props = optionsProps(anchor)
        if (!props) continue
        const surface = catalogProps(anchor)
        const direct = surface || findProps(anchor, props => typeof props?.requestGateway === 'function')
        const route = direct && ownerOf(direct)
        const available = route && loadCatalog(route)
        const group = antigravityGroup(available, props.model)
        if (group?.kind === 'planner') updatePlannerLabel(anchor, available)
        const key = route && JSON.stringify([route.key, surface?.sessionId ?? sessionView(anchor)?.$runtimeId?.get() ?? null])
        decorateOptions(menu, props, group, surface?.controller, route && catalogs.get(route.key)?.pending, key)
      }
    }
    for (const [node, values] of marked) if (!touched.has(node) || !node.isConnected) restore(node, values)
    for (const [original, name] of labels) {
      if (touched.has(original) && original.isConnected) continue
      name.remove()
      labels.delete(original)
    }
    for (const [menu, notice] of notices) {
      if (touched.has(notice) && notice.isConnected) continue
      notice.remove()
      notices.delete(menu)
    }
  }

  function schedule() {
    if (!disposed && !frame) frame = requestAnimationFrame(() => {
      frame = 0
      sync()
    })
  }

  // Serialize writes per session. Rapid clicks replace only the waiting
  // request, never the active write or another pane's choice.
  async function pick(target) {
    const key = target.routeKey
    const activePick = selections.get(key)
    if (activePick) {
      activePick.next = target
      return
    }
    const state = { next: target }
    selections.set(key, state)
    try {
      while (state.next && selections.get(key) === state) {
        const { props, group, choice, controller } = state.next
        state.next = null
        try {
          if (antigravityFlash(group) && props.isActive) {
            await props.onSetOptions({ effort: choice.effort })
          } else if ((await props.onSelectModel(choice.id)) !== false && antigravityFlash(group) &&
                     selections.get(key) === state && !state.next) {
            controller?.applyPreset({ effort: choice.effort }, { model: choice.id, provider: props.provider })
          }
        } catch (error) {
          console.warn('Antigravity model selection failed', error)
        }
      }
    } finally {
      if (selections.get(key) === state) selections.delete(key)
      schedule()
    }
  }

  function activate(event) {
    if ((event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') ||
        !event.target.closest?.(menuSurface) || !root.matches(active)) return
    // A deliberate model change supersedes any queued level for that pane.
    // A favourite toggle and typing a space into search are not selections.
    if (selections.size && !event.shiftKey && (event.target.closest(modelRow) ||
        (event.key === 'Enter' && event.target.closest('[data-slot="dropdown-menu-search"]')))) {
      const native = catalogProps(event.target)
      if (native) selections.delete(JSON.stringify([ownerOf(native).key, native.sessionId ?? null]))
    }
    const row = event.target.closest?.(radioItem)
    // The host can replace a portal between the last frame and a click.
    const nativeOptions = (row || event.target.closest?.('[role="switch"]')) && optionsProps(event.target)
    if (row && choices.get(row)?.props !== (nativeOptions || undefined)) sync()
    const target = choices.get(row)
    if (target) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (row.isConnected && row.closest(openMenu)) void pick(target)
    } else if (nativeOptions) {
      event.preventDefault()
      event.stopImmediatePropagation()
    } else if (event.type === 'click' && event.target.closest?.('[data-slot="dropdown-menu-item"]:has(> .codicon-sync)')) {
      const native = catalogProps(event.target)
      if (native) loadCatalog(ownerOf(native), true)
    }
  }

  function track(menu) {
    if (menu.isConnected && menu.getAttribute('data-state') === 'open' &&
        (menu.matches(catalogMenu) || optionsProps(menu.querySelector(radioItem) || menu.firstElementChild))) {
      if (menu === projection?.menu) projection.rowMarks = undefined
      menus.add(menu)
      return true
    }
    return menus.delete(menu)
  }

  const observer = new MutationObserver(records => {
    const changed = new Set()
    let removed = false
    for (const { type, target, addedNodes, removedNodes } of records) {
      if (type === 'attributes') {
        if (target.matches(menuSurface)) changed.add(target)
        else if (menus.size && target.matches(radioItem + ', [role="switch"]')) {
          const menu = target.closest(menuSurface)
          if (menus.has(menu)) changed.add(menu)
        }
        continue
      }
      if (target.closest?.(transcript)) continue
      const owner = target.closest?.(menuSurface)
      if (owner) changed.add(owner)
      removed ||= removedNodes.length > 0
      for (const node of addedNodes) {
        if (!(node instanceof Element) || !node.isConnected) continue
        const surface = node.hasAttribute('data-radix-popper-content-wrapper') ? node.firstElementChild : node
        if (surface?.matches(menuSurface)) changed.add(surface)
        else if (target === document.body && node.firstElementChild) {
          for (const menu of node.querySelectorAll(menuSurface)) changed.add(menu)
        }
      }
    }
    if (removed) for (const menu of menus) if (!menu.isConnected) changed.add(menu)
    for (const menu of changed) if (track(menu)) schedule()
  })
  function refreshTheme() {
    const enabled = root.matches(active)
    if (enabled === observing) return
    observing = enabled
    if (enabled) {
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] })
      for (const menu of document.querySelectorAll(openMenu)) track(menu)
      if (menus.size) schedule()
    } else {
      observer.disconnect()
      selections.clear()
      menus.clear()
      schedule()
    }
  }
  const theme = new MutationObserver(refreshTheme)
  theme.observe(root, { attributes: true, attributeFilter: ['data-hermes-theme'] })
  refreshTheme()
  // An existing portal can acquire another pane's cached model query without
  // changing a single DOM node. Re-read its native owner after the host switch.
  const stopOwner = [host.state.connectionId, host.state.profile].map(atom =>
    atom.listen(() => { selections.clear(); if (menus.size) schedule() }))
  const unsubscribe = queryClient.getQueryCache().subscribe(event => {
    if (!menus.size || event.type !== 'updated' || event.query.queryKey[0] !== 'model-options' || writingProjection) return
    const menu = projection?.menu
    // Native refreshes replace the provider row in the shared query. Group the
    // fresh data in the same notification batch, before React can paint it.
    if (event.action?.type === 'success' && event.query === projection?.query && root.matches(active) &&
        menu.isConnected && menu.getAttribute('data-state') === 'open') {
      projection.rowMarks = undefined
      applyProjection()
    }
    schedule()
  })
  ctx.addEventListener(document, 'input', event => {
    if (observing && event.target.matches?.('input') && event.target.closest(catalogMenu)) schedule()
  }, true)
  ctx.addEventListener(document, 'click', activate, true)
  ctx.addEventListener(document, 'keydown', activate, true)
  ctx.onDispose(() => {
    disposed = true
    selections.clear()
    cancelAnimationFrame(frame)
    observer.disconnect()
    theme.disconnect()
    unsubscribe()
    for (const stop of stopOwner) stop()
    sync()
    style.remove()
  })
}
