import { host, queryClient } from '@hermes/plugin-sdk'
import { codexMask } from './codex-reference.js'
import { antigravityCatalog, antigravityChoice, antigravityFlash, antigravityGroup, projectAntigravityProvider } from './antigravity-catalog.js'
import { isAntigravityProvider } from './model-speed-data.js'
import { committedFiber } from './sidebar-recents.js'

const catalogMenu = '[data-slot="dropdown-menu-content"]:has(> [data-slot="dropdown-menu-search"])'
const menuSurface = ':is([data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"])'
const openMenu = menuSurface + '[data-state="open"]'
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

function modelKeys(storageKey, provider) {
  try {
    const keys = JSON.parse(localStorage.getItem(storageKey) || '[]')
    const prefix = provider + '::'
    return Array.isArray(keys) ? keys.filter(key => typeof key === 'string' && key.startsWith(prefix))
      .map(key => key.slice(prefix.length)) : []
  } catch {
    return []
  }
}

function providerRow(data) {
  return data?.providers?.find(provider => providerMatches(provider.slug))
}

function replaceProvider(query, from, to) {
  return queryClient.setQueryData(query.queryKey, data => data?.providers?.includes(from)
    ? { ...data, providers: data.providers.map(row => row === from ? to : row) } : data)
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
  let projection, frame = 0, disposed = false
  let touched = new Set()
  let selecting = false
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
    const { query, original, applied } = projection
    projection = undefined
    const current = providerRow(query.state.data)
    if (current === applied) replaceProvider(query, current, original)
  }

  function applyProjection() {
    const { query, input, modelCatalog, original, applied } = projection
    const currentRow = providerRow(query.state.data)
    if (!currentRow) return
    const source = currentRow === applied ? original : currentRow
    const current = catalogProps(input)?.controller.current ?? projection.current
    const next = projectAntigravityProvider(source, modelCatalog, {
      current: providerMatches(current?.provider) ? current.model : null,
      search: input.value,
      favorites: modelKeys('hermes.desktop.favorite-models', source.slug),
      visible: modelKeys('hermes.desktop.visible-models', source.slug),
    })
    if (currentRow.models?.length === next.models.length &&
        next.models.every((id, index) => id === currentRow.models[index] &&
          currentRow.capabilities?.[id]?.reasoning === next.capabilities[id].reasoning)) return
    writingProjection = true
    try {
      projection.original = source
      projection.applied = providerRow(replaceProvider(query, currentRow, next))
    } finally {
      writingProjection = false
    }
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

  function decorateOptions(menu, props, group, controller, pending) {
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
      const choice = planner ? group.choices[index] : group.choices.find(choice => choice.effort === effortOf(node))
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
      choices.set(node, { props, group, choice, controller })
    }
  }

  function sync() {
    touched = new Set()
    choices.clear()
    const enabled = !disposed && root.matches(active)
    const catalog = enabled ? document.querySelector(catalogMenu + '[data-state="open"]') : null
    const input = catalog?.querySelector('input')
    const native = catalogProps(input)
    const query = native && nativeQuery(native)
    const owner = native && ownerOf(native)
    const available = owner && providerRow(query?.state.data) ? loadCatalog(owner) : null
    if (projection && (projection.menu !== catalog || (native && (!available || projection.query !== query)))) {
      restoreProjection()
    }
    if (available) {
      projection ??= { menu: catalog, query }
      Object.assign(projection, { input, modelCatalog: available, current: native.controller.current })
      applyProjection()
    }
    if (projection) {
      for (const row of catalog.querySelectorAll(modelRow)) {
        const props = findProps(row, props => props?.family?.id && providerMatches(props?.provider?.slug))
        const group = antigravityGroup(projection.modelCatalog, props?.family.id)
        if (group) decorateName(row, group)
      }
    }
    if (enabled) {
      for (const menu of document.querySelectorAll(openMenu)) {
        if (menu === catalog) continue
        const anchor = menu.querySelector(radioItem) || menu.firstElementChild
        const props = optionsProps(anchor)
        if (!props) continue
        const surface = catalogProps(anchor)
        const direct = surface || findProps(anchor, props => typeof props?.requestGateway === 'function')
        const route = direct && ownerOf(direct)
        const group = route && antigravityGroup(loadCatalog(route), props.model)
        decorateOptions(menu, props, group, surface?.controller, route && catalogs.get(route.key)?.pending)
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

  async function pick({ props, group, choice, controller }) {
    if (selecting) return
    selecting = true
    try {
      if (antigravityFlash(group) && props.isActive) {
        props.onSetOptions({ effort: choice.effort })
      } else if ((await props.onSelectModel(choice.id)) !== false && antigravityFlash(group)) {
        controller?.applyPreset({ effort: choice.effort }, { model: choice.id, provider: props.provider })
      }
    } finally {
      selecting = false
      schedule()
    }
  }

  function activate(event) {
    if (!root.matches(active) || (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ')) return
    const row = event.target.closest?.(radioItem)
    const target = choices.get(row)
    if (target) {
      event.preventDefault()
      event.stopImmediatePropagation()
      void pick(target).catch(() => {})
    } else if ((row || event.target.closest?.('[role="switch"]')) && optionsProps(event.target)) {
      event.preventDefault()
      event.stopImmediatePropagation()
    } else if (event.type === 'click' && event.target.closest?.('[data-slot="dropdown-menu-item"]:has(> .codicon-sync)')) {
      const native = catalogProps(event.target)
      if (native) loadCatalog(ownerOf(native), true)
    }
  }

  const observer = new MutationObserver(records => {
    if (!root.matches(active)) return
    if (records.some(record => record.target.closest?.(menuSurface) ||
      [...record.addedNodes, ...record.removedNodes].some(node => node.matches?.(menuSurface) ||
        (record.target === document.body && node.querySelector?.(menuSurface))))) schedule()
  })
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] })
  const theme = new MutationObserver(schedule)
  theme.observe(root, { attributes: true, attributeFilter: ['data-hermes-theme'] })
  const unsubscribe = queryClient.getQueryCache().subscribe(event => {
    if (event.type !== 'updated' || event.query.queryKey[0] !== 'model-options' || writingProjection) return
    const menu = projection?.menu
    // Native refreshes replace the provider row in the shared query. Group the
    // fresh data in the same notification batch, before React can paint it.
    if (event.action?.type === 'success' && event.query === projection?.query && root.matches(active) &&
        menu.isConnected && menu.getAttribute('data-state') === 'open') applyProjection()
    schedule()
  })
  ctx.addEventListener(document, 'input', event => {
    if (event.target.closest?.(catalogMenu)) schedule()
  }, true)
  ctx.addEventListener(document, 'click', activate, true)
  ctx.addEventListener(document, 'keydown', activate, true)
  ctx.onDispose(() => {
    disposed = true
    cancelAnimationFrame(frame)
    observer.disconnect()
    theme.disconnect()
    unsubscribe()
    sync()
    style.remove()
  })
}
