import { host } from '@hermes/plugin-sdk'
import { committedFiber } from './sidebar-recents.js'

const anchorSelector = '[id="setting-field-display.show_reasoning"]'
const rowId = 'setting-field-hcv-interim-comments'
const rpc = 'plugin.hermes-codex-visual.commentary'
const timeout = 12000
const copy = {
  ru: {
    title: 'Промежуточные комментарии',
    description: 'Показывать комментарии о ходе работы для всех моделей профиля. Изменение действует со следующего запроса. Когда настройка выключена, итоговый текст появится после завершения ответа.',
    loading: 'Загрузка…',
    saving: 'Сохранение…',
    loadError: 'Не удалось загрузить настройку.',
    saveError: 'Не удалось подтвердить сохранение.',
  },
  en: {
    title: 'Interim commentary',
    description: 'Show progress comments for all models in this profile. Changes apply to the next turn. When off, the final text appears when the response is complete.',
    loading: 'Loading…',
    saving: 'Saving…',
    loadError: 'Could not load this setting.',
    saveError: 'Could not confirm the change.',
  },
}
const language = () => document.documentElement.lang.toLowerCase().startsWith('ru') ? 'ru' : 'en'

function inChatBehavior() {
  const [inspectPath, query = ''] = location.hash.slice(1).split('?')
  const params = new URLSearchParams(query)
  return inspectPath === '/settings' && params.get('tab') === 'config:chat' &&
    ['behavior', null].includes(params.get('page'))
}

function settingsOwner(anchor) {
  const connection = host.state.connectionId.get()
  const activeProfile = host.state.profile.get()
  if (typeof connection !== 'string' || !connection || typeof activeProfile !== 'string' || !activeProfile) return null
  // ConfigSettingsInner is keyed by connection and request profile. An old
  // Settings tree can still be on screen while the gateway changes.
  for (let node = committedFiber(anchor); node; node = node.return) {
    const props = node.memoizedProps
    if (props?.activeSectionId !== 'chat' || props.subpage !== 'behavior' || !Object.hasOwn(props, 'scopeProfile')) continue
    const scope = props.scopeProfile
    if (node.key !== JSON.stringify([connection, scope ?? '__active__'])) return null
    if (scope === undefined && activeProfile === 'custom') return { connection, activeProfile, profile: 'custom', ambient: true }
    if (typeof scope === 'string' && scope && scope !== 'custom') return { connection, activeProfile, profile: scope, ambient: false }
    return null
  }
  return null
}

function sameOwner(a, b) {
  return Boolean(a && b && a.connection === b.connection && a.activeProfile === b.activeProfile &&
    a.profile === b.profile && a.ambient === b.ambient)
}

function insertRow(anchor) {
  const template = anchor.firstElementChild
  const gridTemplate = template?.firstElementChild
  const [textTemplate, actionTemplate] = gridTemplate?.children || []
  const toggleTemplate = actionTemplate?.querySelector('button[role="switch"][data-slot="switch"]')
  const thumbTemplate = toggleTemplate?.querySelector('[data-slot="switch-thumb"]')
  if (!textTemplate?.firstElementChild || !thumbTemplate) return null

  // Use the current Settings row classes for spacing, the narrow layout,
  // focus rings and both themes. All controls and IDs belong to this row.
  const append = (parent, tag, className = '') => {
    const element = document.createElement(tag)
    element.className = className
    parent.append(element)
    return element
  }
  const row = document.createElement('div')
  row.className = anchor.className
  row.id = rowId
  const container = append(row, 'div', template.className)
  const grid = append(container, 'div', gridTemplate.className)
  const text = append(grid, 'div', textTemplate.className)
  const label = append(text, 'div', textTemplate.firstElementChild.className)
  const description = append(text, 'div', textTemplate.children[1]?.className ||
    'mt-1 text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)')
  const status = append(text, 'div', 'text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)')
  const action = append(grid, 'div', actionTemplate.className)
  const toggle = append(action, 'button', toggleTemplate.className)
  const thumb = append(toggle, 'span', thumbTemplate.className)
  label.id = rowId + '-label'
  description.id = rowId + '-description'
  status.setAttribute('role', 'status')
  toggle.type = 'button'
  toggle.disabled = true
  toggle.dataset.slot = 'switch'
  toggle.setAttribute('role', 'switch')
  toggle.setAttribute('aria-checked', 'false')
  toggle.setAttribute('aria-labelledby', label.id)
  toggle.setAttribute('aria-describedby', description.id)
  thumb.dataset.slot = 'switch-thumb'
  thumb.setAttribute('aria-hidden', 'true')
  anchor.after(row)
  return { row, label, description, status, toggle, thumb }
}

function show(view) {
  const strings = copy[language()]
  const update = (node, value) => { if (node.textContent !== value) node.textContent = value }
  update(view.label, strings.title)
  update(view.description, strings.description)
  update(view.status, strings[view.message] ?? '')
  const enabled = view.enabled === true
  view.toggle.dataset.state = view.thumb.dataset.state = enabled ? 'checked' : 'unchecked'
  view.toggle.setAttribute('aria-checked', String(enabled))
  view.toggle.disabled = typeof view.enabled !== 'boolean'
  view.toggle.setAttribute('aria-disabled', String(view.busy || view.toggle.disabled))
}

export function registerCommentarySettings(ctx) {
  if (!host.state.connectionId || !host.state.profile || !host.state.gateway || !host.request || !host.requestProfile || !host.profileRoutes) return

  let view = null
  let observed = null
  let scheduled = false
  let disposed = false
  const writes = new Map()
  const observer = new MutationObserver(schedule)
  const localeObserver = new MutationObserver(schedule)

  const isCurrent = entry => !disposed && view === entry && entry.row.isConnected &&
    inChatBehavior() && host.state.gateway.get() === 'open' && sameOwner(entry.owner, settingsOwner(entry.anchor))

  async function request(entry, operation, params) {
    if (!isCurrent(entry)) throw new Error('Settings scope changed')
    const method = rpc + '.' + operation
    if (entry.owner.ambient) return host.request(method, params, timeout)

    const routes = await host.profileRoutes()
    const matches = routes.filter(route => route.connectionId === entry.owner.connection &&
      route.profile === entry.owner.profile && typeof route.targetProfile === 'string' && route.targetProfile)
    if (!isCurrent(entry) || matches.length !== 1) throw new Error('Settings profile unavailable')
    const route = matches[0]
    if (entry.targetProfile && entry.targetProfile !== route.targetProfile) throw new Error('Settings profile route changed')
    entry.targetProfile = route.targetProfile
    return host.requestProfile(route, method, params, timeout)
  }

  async function read(entry) {
    const result = await request(entry, 'get', {})
    if (typeof result?.enabled !== 'boolean') throw new Error('Invalid commentary setting')
    return result.enabled
  }

  async function load(entry) {
    try {
      await writes.get(entry.key)?.catch(() => undefined)
      const enabled = await read(entry)
      if (!isCurrent(entry)) return
      entry.enabled = enabled
      entry.message = ''
    } catch {
      entry.message = 'loadError'
    }
    if (isCurrent(entry)) {
      entry.busy = false
      show(entry)
    }
  }

  async function save(entry) {
    if (!isCurrent(entry) || entry.busy || typeof entry.enabled !== 'boolean') return
    const enabled = !entry.enabled
    entry.busy = true
    entry.message = 'saving'
    show(entry)
    const write = request(entry, 'set', { enabled })
    writes.set(entry.key, write)
    try {
      const result = await write
      if (result?.enabled !== enabled) throw new Error('Unconfirmed commentary setting')
      entry.enabled = enabled
      entry.message = ''
    } catch {
      // A dropped reply can follow a successful write. Re-read before
      // offering another toggle, keeping it disabled if the state is unknown.
      entry.enabled = undefined
      try { entry.enabled = await read(entry) } catch {}
      entry.message = entry.enabled === enabled ? '' : 'saveError'
    } finally {
      if (writes.get(entry.key) === write) writes.delete(entry.key)
      entry.busy = false
      if (isCurrent(entry)) show(entry)
    }
  }

  function observe(target) {
    if (observed === target) return
    observer.disconnect()
    observed = target
    if (!target) return
    observer.observe(target, { childList: true, subtree: true })
    if (target !== document.body && target.parentElement) {
      observer.observe(target.parentElement, { childList: true })
    }
  }

  function sync() {
    scheduled = false
    if (disposed) return
    const active = inChatBehavior()
    const anchor = active ? document.querySelector('[data-overlay-surface] ' + anchorSelector) : null
    observe(active ? anchor?.closest('[data-overlay-surface]') || document.body : null)
    const owner = settingsOwner(anchor)
    if (view && (view.anchor !== anchor || !view.row.isConnected ||
      !sameOwner(view.owner, owner) || host.state.gateway.get() !== 'open')) {
      view.row.remove()
      view = null
    }
    if (view) {
      if (anchor.nextElementSibling !== view.row) anchor.after(view.row)
      show(view)
    } else if (owner && host.state.gateway.get() === 'open') {
      const nodes = insertRow(anchor)
      if (!nodes) return
      const entry = { ...nodes, anchor, owner, key: JSON.stringify([owner.connection, owner.profile]),
        enabled: undefined, busy: true, message: 'loading' }
      view = entry
      entry.toggle.addEventListener('click', () => void save(entry))
      show(entry)
      void load(entry)
    }
  }

  function schedule() {
    if (scheduled || disposed) return
    scheduled = true
    queueMicrotask(sync)
  }

  localeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
  ctx.addEventListener(window, 'hashchange', schedule)
  ctx.addEventListener(window, 'popstate', schedule)
  if (window.navigation) ctx.addEventListener(window.navigation, 'currententrychange', schedule)
  const stops = [host.state.profile, host.state.connectionId, host.state.gateway].map(atom => atom.listen(schedule))
  ctx.onDispose(() => {
    disposed = true
    observer.disconnect()
    localeObserver.disconnect()
    stops.forEach(stop => stop())
    view?.row.remove()
    view = null
  })
  sync()
}
