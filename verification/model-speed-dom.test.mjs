import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))
const { JSDOM } = require('jsdom')
const React = require('react')
const { createRoot } = require('react-dom/client')
const project = process.env.HCV_MODEL_SPEED_REPOSITORY || path.resolve(import.meta.dirname, '..')
const source = process.env.HCV_MODEL_SPEED_SOURCE || path.join(project, 'source/model-speed.js')
const projectRequire = createRequire(path.join(project, 'package.json'))
const { build } = projectRequire('esbuild')
const atom = initial => {
  let value = initial
  const listeners = new Set()
  return { get: () => value, set: next => { value = next; for (const fn of listeners) fn(next) },
    listen: fn => { listeners.add(fn); return () => listeners.delete(fn) } }
}
const host = { state: { connectionId: atom('local'), profile: atom('default') } }
globalThis.__hcvTestHost = host
globalThis.__hcvTestReact = React
let cachedCatalog
const catalogRefreshes = []
const catalogKey = ['model-options', 'default', 'fixture-session', 'owner', 'local']
const otherCatalogs = new Map()
const queryFor = key => JSON.stringify(key) === JSON.stringify(catalogKey) ? cachedCatalog : otherCatalogs.get(JSON.stringify(key))
const queryListeners = new Set()
globalThis.__hcvTestQueryClient = {
  getQueryCache: () => ({
    find: ({ queryKey, exact }) => exact ? queryFor(queryKey) : null,
    subscribe: listener => { queryListeners.add(listener); return () => queryListeners.delete(listener) },
  }),
  setQueryData: (key, update) => {
    const query = queryFor(key)
    assert.ok(query)
    query.state.data = update(query.state.data)
    query.state.status = 'success'
    query.state.error = null
    for (const listener of queryListeners) listener({ type: 'updated', action: { type: 'success' }, query })
    return query.state.data
  },
  refetchQueries: async options => { catalogRefreshes.push(options) },
}
// Bundle the real source and real committedFiber, replacing only host SDK/React imports.
const bundled = await build({
  stdin: { contents: `export { registerModelSpeed } from ${JSON.stringify(source)};
    export { registerAntigravityMenu } from ${JSON.stringify(path.join(path.dirname(source), 'antigravity-menu.js'))};
    export { registerStyleScope } from ${JSON.stringify(path.join(path.dirname(source), 'style-scope.js'))};`,
    resolveDir: project, sourcefile: 'model-speed-test-entry.js' },
  bundle: true, platform: 'node', format: 'esm', write: false,
  plugins: [{ name: 'test-only-host', setup(plugin) {
    plugin.onResolve({ filter: /^@hermes\/plugin-sdk$/ }, () => ({ path: 'sdk', namespace: 'test-only' }))
    plugin.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'test-only' }))
    plugin.onLoad({ filter: /.*/, namespace: 'test-only' }, args => ({ contents: args.path === 'sdk'
      ? 'export const host = globalThis.__hcvTestHost; export const queryClient = globalThis.__hcvTestQueryClient'
      : 'export const { version, createElement, isValidElement, useSyncExternalStore } = globalThis.__hcvTestReact',
      loader: 'js' }))
  } }],
})
const { registerModelSpeed, registerAntigravityMenu, registerStyleScope } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].contents).toString('base64'))
const h = React.createElement
const wait = () => new Promise(resolve => setTimeout(resolve, 100))

function setupDom() {
  const dom = new JSDOM('<html lang="ru" data-hermes-theme="Codex"><head></head><body><main></main></body></html>', {
    pretendToBeVisual: true, url: 'https://localhost/',
  })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.location = dom.window.location
  globalThis.Node = dom.window.Node
  globalThis.Element = dom.window.Element
  globalThis.MutationObserver = dom.window.MutationObserver
  globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window)
  globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window)
  return dom
}

test('options label native speed and effort controls, even when the fast catalog loads late', async () => {
  const dom = setupDom()
  const SessionView = React.createContext(null)
  const model = atom('gpt-6.2-sol'), fast = atom(false), tier = atom('normal'), catalogAvailable = atom(false), resetVisible = atom(true), showMenu = atom(true)
  const view = { $model: model, $fast: fast, $serviceTier: tier, $runtimeId: atom('fixture-session') }
  cachedCatalog = {
    queryKey: catalogKey,
    state: { status: 'success', fetchStatus: 'idle', data: {
      providers: [{ slug: 'openai-codex', capabilities: { 'gpt-6.2-sol': { fast: false, ultrafast: false }, 'gpt-6.1-terra': { fast: false, ultrafast: false } } }],
    } },
  }
  const useAtom = a => React.useSyncExternalStore(a.listen, a.get, a.get)
  function Pill() {
    const state = React.useContext(SessionView)
    const selected = useAtom(state.$serviceTier), on = useAtom(state.$fast)
    const slug = useAtom(state.$model)
    const text = `${slug.endsWith('-fast') ? 'GPT-6.2-sol' : slug}${selected === 'ultrafast' ? ' · Ultrafast' : on || slug.endsWith('-fast') ? ' · Fast' : ''}`
    const tooltip = `Модель · ChatGPT or Codex Subscription: ${slug}`
    return h('div', { 'data-slot': 'composer-surface' },
      h('button', { 'data-tour': 'model-pill', 'aria-describedby': 'model-tooltip', 'aria-label': tooltip,
        onKeyDown: event => { if (event.key === 'Enter') showMenu.set(true) } }, h('span', { className: 'truncate' }, text),
        h('span', { 'data-testid': 'model-pinned-dot', role: 'img', 'aria-label': 'Модель закреплена' })),
      h('button', { 'data-testid': 'reasoning-pill', 'aria-label': 'Усилия: Максимум (на этом маршруте отправляется Очень высокое)' },
        h('span', null, 'Max→XHigh')),
      h('div', { 'data-slot': 'tooltip-content' },
        h('div', { 'data-slot': 'tooltip-label' }, tooltip),
        h('span', { role: 'tooltip', id: 'model-tooltip' }, tooltip)))
  }
  function ModelOptions(props) {
    const selected = useAtom(tier)
    const available = useAtom(catalogAvailable)
    const offerReset = useAtom(resetVisible)
    // Approximate the host menu's own arrow navigation for ordinary items;
    // the plugin has to insert Standard between those native items.
    const nativeArrows = event => {
      if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return
      const current = event.target.closest('[role^="menuitem"]')
      const items = [...event.currentTarget.children].filter(node => node.matches('[role^="menuitem"]'))
      const next = items[items.indexOf(current) + (event.key === 'ArrowDown' ? 1 : -1)]
      if (next) { event.preventDefault(); next.focus() }
    }
    return h('div', { 'data-slot': 'dropdown-menu-sub-content', onKeyDown: nativeArrows },
      h('div', { 'data-slot': 'dropdown-menu-label' }, 'Опции'),
      h('div', { 'data-slot': 'dropdown-menu-item', role: 'menuitem', tabIndex: -1, 'data-previous-option': '' }, 'Размышление'),
      available ? h('div', { 'data-slot': 'dropdown-menu-item', role: 'menuitem', tabIndex: -1 }, 'Быстрая',
        h('button', { 'data-slot': 'switch', role: 'switch', 'aria-label': 'Быстрая',
          'aria-checked': selected === 'priority', onClick: () => { const value = tier.get() === 'priority' ? 'normal' : 'priority'; tier.set(value); fast.set(value !== 'normal') } })) : null,
      available ? h('div', { 'data-slot': 'dropdown-menu-item', role: 'menuitem', tabIndex: -1 }, 'Ультрабыстрая',
        h('button', { 'data-slot': 'switch', role: 'switch', 'aria-label': 'Ультрабыстрая',
          'aria-checked': selected === 'ultrafast', onClick: () => { const value = tier.get() === 'ultrafast' ? 'normal' : 'ultrafast'; tier.set(value); fast.set(value !== 'normal') } })) : null,
      !available && selected !== 'normal' && offerReset ? h('div', { 'data-slot': 'dropdown-menu-item', role: 'menuitem',
        'data-native-standard': '', onClick: () => { tier.set('normal'); fast.set(false) } }, 'Использовать стандартную скорость') : null,
      h('div', { 'data-slot': 'dropdown-menu-separator', role: 'separator' }),
      h('div', { 'data-slot': 'dropdown-menu-radio-item', role: 'menuitemradio', tabIndex: -1 }, 'Максимум (на этом маршруте отправляется Очень высокое)'))
  }
  function Catalog(props) {
    React.useContext(SessionView)
    const serviceTier = useAtom(tier)
    return h(ModelOptions, { model: useAtom(model), provider: 'openai-codex', serviceTier, onSetOptions: patch => {
      tier.set(patch.serviceTier)
      fast.set(patch.serviceTier !== 'normal')
    } })
  }
  function App() {
    const show = useAtom(showMenu)
    return h(SessionView.Provider, { value: view }, h(Pill),
      show && h(Catalog, { profile: 'default', ownerConnectionId: 'local', requestGateway() {} }))
  }
  const reactRoot = createRoot(document.querySelector('main'))
  reactRoot.render(h(App))
  await wait()
  const disposers = [], requests = []
  const ctx = { onDispose: fn => disposers.push(fn), addEventListener: (target, name, fn) => {
    target.addEventListener(name, fn); disposers.push(() => target.removeEventListener(name, fn))
  }, rest: async path => {
    requests.push(path)
    return { models: { 'gpt-6.2-sol': { fast: { multiplier: 2, increased_usage: true } } } }
  } }
  registerStyleScope(ctx, 'Codex')
  registerModelSpeed(ctx, 'html[data-hermes-theme="Codex"]')
  await wait()
  const button = document.querySelector('[data-tour="model-pill"]')
  const label = button.querySelector('span')
  const pinDot = button.querySelector('[data-testid="model-pinned-dot"]')
  assert.equal(window.getComputedStyle(pinDot).display, 'none')
  assert.equal(window.getComputedStyle(document.querySelector('[data-slot="tooltip-content"]')).display, 'none')
  assert.equal(button.getAttribute('aria-label'), 'Модель GPT-6.2 Sol')
  assert.equal(label.textContent, 'GPT-6.2 Sol')
  assert.equal(label.dataset.hcvModelLabel, 'GPT-6.2 Sol')
  assert.equal(button.dataset.hcvModelSpeed, undefined)
  assert.equal(document.querySelector('[data-hcv-standard-speed]'), null)
  assert.equal(document.querySelector('[data-hcv-speed-heading]'), null)
  assert.equal(document.querySelector('[data-hcv-speed-option]'), null)
  assert.deepEqual(catalogRefreshes, [{ queryKey: catalogKey, exact: true, type: 'active' }])
  // A failed refresh leaves the previous capabilities cached. It must not
  // stop all remaining attempts while the same model menu stays open.
  cachedCatalog.state.status = 'error'
  await new Promise(resolve => setTimeout(resolve, 1150))
  const afterFailure = catalogRefreshes.length
  cachedCatalog.state.status = 'success'
  showMenu.set(false)
  await wait()
  assert.equal(afterFailure, 2)
  // Closing cancels future attempts. Reopening and changing the model
  // starts a new retry window.
  await new Promise(resolve => setTimeout(resolve, 1150))
  assert.equal(catalogRefreshes.length, 2)
  button.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }))
  await wait()
  assert.equal(catalogRefreshes.length, 3)
  model.set('gpt-6.1-terra')
  await wait()
  assert.equal(catalogRefreshes.length, 4)
  model.set('gpt-6.2-sol')
  await wait()
  assert.equal(catalogRefreshes.length, 5)
  catalogAvailable.set(true)
  await wait()
  await new Promise(resolve => setTimeout(resolve, 1150))
  assert.equal(catalogRefreshes.length, 5)
  await wait()
  // Hovering another control may mount a tooltip beside the model menu. It
  // must leave the rest of the window alone, including a long chat behind it.
  let documentScans = 0
  const nativeQueryAll = document.querySelectorAll
  document.querySelectorAll = function (...args) {
    documentScans++
    return nativeQueryAll.apply(this, args)
  }
  const otherMenu = document.createElement('div')
  otherMenu.setAttribute('data-radix-popper-content-wrapper', '')
  otherMenu.innerHTML = '<div data-slot="dropdown-menu-content"><div data-slot="tooltip-content">Other control</div></div>'
  const nativePopupQuery = otherMenu.querySelectorAll
  let popupMountScans = 0
  otherMenu.querySelectorAll = function (selector) {
    if (selector.includes('model-pill')) popupMountScans++
    return nativePopupQuery.call(this, selector)
  }
  document.body.append(otherMenu)
  await wait()
  otherMenu.remove()
  await wait()
  document.querySelectorAll = nativeQueryAll
  assert.equal(documentScans, 0)
  assert.equal(popupMountScans, 0)

  const messages = document.createElement('div')
  messages.dataset.slot = 'aui_thread-content'
  const reply = document.createElement('div')
  reply.innerHTML = '<p>Streaming <strong>text</strong></p>'
  const nativeSubtreeQuery = reply.querySelectorAll
  let messageMenuScans = 0
  reply.querySelectorAll = function (selector) {
    if (selector.includes('dropdown-menu')) messageMenuScans++
    return nativeSubtreeQuery.call(this, selector)
  }
  document.querySelector('main').append(messages)
  messages.append(reply)
  await wait()
  assert.equal(messageMenuScans, 0)
  messages.remove()

  const standard = document.querySelector('[data-hcv-standard-speed]')
  assert.equal(document.querySelector('[data-hcv-speed-description]'), null)
  assert.equal(standard.hasAttribute('aria-disabled'), false)
  const previous = document.querySelector('[data-previous-option]')
  previous.focus()
  previous.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' }))
  assert.equal(document.activeElement, standard)
  standard.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowUp' }))
  assert.equal(document.activeElement, previous)
  standard.focus()
  standard.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' }))
  assert.equal(document.activeElement.dataset.hcvSpeedOption, 'fast')
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' }))
  assert.equal(document.activeElement.dataset.hcvSpeedOption, 'ultrafast')
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' }))
  assert.equal(document.activeElement.getAttribute('data-slot'), 'dropdown-menu-radio-item')
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowUp' }))
  assert.equal(document.activeElement.dataset.hcvSpeedOption, 'ultrafast')
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowUp' }))
  assert.equal(document.activeElement.dataset.hcvSpeedOption, 'fast')
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowUp' }))
  assert.equal(document.activeElement, standard)
  assert.equal(document.querySelector('[data-testid="reasoning-pill"] > span').textContent, 'Max')
  assert.equal(document.querySelector('[data-testid="reasoning-pill"]').getAttribute('aria-label'), 'Усилия: Max')
  assert.equal(document.querySelector('[data-slot="dropdown-menu-radio-item"]').textContent, 'Max')
  assert.deepEqual(requests, [])
  document.querySelector('[aria-label="Быстрая"]').click()
  await wait()
  assert.equal(button.dataset.hcvModelSpeed, 'fast')
  assert.equal(label.dataset.hcvModelLabel, 'GPT-6.2 Sol')
  assert.equal(document.querySelector('[data-hcv-standard-speed]').getAttribute('aria-checked'), 'false')
  document.querySelector('[aria-label="Ультрабыстрая"]').click()
  await wait()
  assert.equal(button.dataset.hcvModelSpeed, 'ultrafast')
  assert.equal(label.dataset.hcvModelLabel, 'GPT-6.2 Sol')
  document.querySelector('[data-hcv-standard-speed]').click()
  await wait()
  assert.equal(button.dataset.hcvModelSpeed, undefined)
  assert.equal(document.querySelector('[data-hcv-standard-speed]').getAttribute('aria-checked'), 'true')
  model.set('gpt-6.2-sol-fast')
  await wait()
  assert.equal(button.dataset.hcvModelSpeed, undefined)
  assert.equal(label.dataset.hcvModelLabel, 'GPT-6.2 Sol · Fast')
  model.set('gpt-6.2-sol')
  await wait()
  host.state.profile.set('different')
  await wait()
  assert.deepEqual(requests, [])
  tier.set('ultrafast'); fast.set(true); catalogAvailable.set(false)
  await wait()
  assert.equal(document.querySelector('[data-hcv-standard-speed]'), null)
  assert.equal(document.querySelector('[data-native-standard]').textContent, 'Использовать стандартную скорость')
  document.querySelector('[data-native-standard]').click()
  await wait()
  assert.equal(tier.get(), 'normal')
  assert.equal(button.hasAttribute('data-hcv-model-speed'), false)
  tier.set('ultrafast'); fast.set(true); resetVisible.set(false)
  await wait()
  const activeStandard = document.querySelector('[data-hcv-standard-speed]')
  assert.equal(activeStandard.getAttribute('aria-checked'), 'false')
  activeStandard.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }))
  await wait()
  assert.equal(tier.get(), 'normal')
  assert.equal(activeStandard.isConnected, false)
  assert.equal(catalogRefreshes.length, 6)

  // A settled catalog with no acceleration is a valid result. Only the
  // explicit pending state is retried, and a revoked grant disappears
  // even if the native switches still exist in the mounted React tree.
  const updateAccess = (status, fast, ultrafast) => globalThis.__hcvTestQueryClient.setQueryData(catalogKey,
    () => ({ providers: [{ slug: 'openai-codex', hcv_catalog: status,
      capabilities: { 'gpt-6.2-sol': { fast, ultrafast, reasoning: true } },
      hcv_efforts: { 'gpt-6.2-sol': { levels: ['medium', 'high'], default: 'medium' } } }] }))
  updateAccess('ready', false, false)
  await wait()
  assert.equal(document.querySelector('[data-hcv-speed-heading]'), null)
  assert.equal(catalogRefreshes.length, 6)
  updateAccess('pending', false, false)
  await wait()
  assert.equal(catalogRefreshes.length, 7)
  updateAccess('ready', true, true)
  catalogAvailable.set(true)
  await wait()
  assert.equal(document.querySelectorAll('[data-hcv-speed-option]').length, 2)
  updateAccess('ready', true, false)
  await wait()
  assert.equal(document.querySelector('[data-hcv-speed-option="ultrafast"]'), null)
  assert.equal(window.getComputedStyle(document.querySelector('[aria-label="Ультрабыстрая"]').parentElement).display, 'none')
  updateAccess('unavailable', true, true)
  await wait()
  assert.equal(document.querySelector('[data-hcv-speed-heading]'), null)
  assert.equal(document.querySelector('[data-hcv-speed-option]'), null)
  assert.equal(catalogRefreshes.length, 7)
  document.documentElement.dataset.hermesTheme = 'other'
  await wait()
  assert.equal(document.querySelector('[data-hcv-standard-speed]'), null)
  assert.notEqual(window.getComputedStyle(pinDot).display, 'none')
  assert.equal(button.getAttribute('aria-label'), 'Модель · ChatGPT or Codex Subscription: gpt-6.2-sol')
  assert.equal(document.querySelector('[data-hcv-speed-heading]'), null)
  assert.equal(document.querySelector('[data-testid="reasoning-pill"] > span').textContent, 'Max→XHigh')
  assert.equal(document.querySelector('[data-slot="dropdown-menu-radio-item"]').textContent, 'Максимум (на этом маршруте отправляется Очень высокое)')
  for (const dispose of disposers.reverse()) dispose()
  assert.equal(button.hasAttribute('data-hcv-model-speed'), false)
  reactRoot.unmount()
  dom.window.close()
})

test('model switches preserve the profile effort and reset an inherited speed', async t => {
  const dom = setupDom()
  const Context = React.createContext(null), calls = []
  const view = { $model: atom('old'), $provider: atom('openai-codex'), $fast: atom(false),
    $runtimeId: atom('chat-1'), $reasoningEffort: atom('high'), $reasoningEffortWire: atom('high'),
    $serviceTier: atom('normal') }
  const controller = { daybreak: { on: false }, presetFor: (_, id) => id === 'second' ? { effort: 'low' } : {},
    applyPreset: patch => calls.push(patch) }
  const entry = { levels: ['low', 'medium', 'high'], default: 'medium' }
  const provider = { slug: 'openai-codex', hcv_catalog: 'ready',
    hcv_efforts: { first: entry, second: entry, third: entry },
    capabilities: { second: { reasoning: true, daybreak: true },
      third: { reasoning: true, fast: true, ultrafast: true }, fixed: { reasoning: false, fast: true } } }
  const root = createRoot(document.querySelector('main'))
  const disposers = []
  const ctx = { onDispose: fn => disposers.push(fn), addEventListener(target, name, fn) {
    target.addEventListener(name, fn)
    disposers.push(() => target.removeEventListener(name, fn))
  } }
  t.after(() => {
    for (const dispose of disposers.reverse()) dispose()
    root.unmount()
    dom.window.close()
  })
  const Row = ({ family }) => h('div', { 'data-slot': 'dropdown-menu-sub-trigger',
    'aria-haspopup': 'menu', className: 'group/model' }, family.id)
  root.render(h(Context.Provider, { value: view },
    h('div', { 'data-slot': 'composer-surface' },
      h('button', { 'data-tour': 'model-pill', id: 'trigger' }, h('span', { className: 'truncate' }, 'Old'))),
    h('div', { 'data-slot': 'dropdown-menu-content', 'aria-labelledby': 'trigger' },
      h('div', { 'data-slot': 'dropdown-menu-search' }, h('input')),
      ...['first', 'second', 'third', 'fixed'].map(id => h(Row, { key: id, family: { id }, defaultEffort: 'high', controller, provider })))))
  await wait()
  registerStyleScope(ctx, 'Codex')
  registerModelSpeed(ctx, 'html[data-hermes-theme="Codex"]')
  await wait()
  const rows = document.querySelectorAll('[data-slot="dropdown-menu-sub-trigger"]')
  assert.deepEqual([...rows].map(row => row.getAttribute('aria-haspopup')), [null, 'menu', null, 'menu'])
  const opened = []
  for (const row of rows) {
    row.addEventListener('pointermove', () => opened.push(row.textContent))
    row.dispatchEvent(new window.Event('pointermove', { bubbles: true }))
  }
  assert.deepEqual(opened, ['second', 'fixed'])
  for (const row of [...rows].slice(0, 3)) {
    row.click()
    if (row.textContent === 'third') view.$serviceTier.set('ultrafast')
    view.$model.set(row.textContent)
    await wait()
  }
  assert.deepEqual(calls, [{ effort: 'low' }, { serviceTier: 'normal' }])
  view.$serviceTier.set('normal')
  view.$model.set('second')
  view.$provider.set('other')
  rows[1].click()
  view.$provider.set('openai-codex')
  await wait()
  assert.deepEqual(calls.pop(), { effort: 'low' })
  // A tile can paint the requested model before the gateway rejects it.
  view.kind = 'tile'
  view.$model.set('first')
  rows[1].click()
  view.$model.set('second')
  view.$reasoningEffortWire.set('')
  await wait()
  view.$model.set('first')
  await wait()
  assert.equal(calls.length, 2)
})

test('a second pane has no tour marker and keeps the effort only on the right', async t => {
  const dom = setupDom()
  const Context = React.createContext(null)
  const view = { $model: atom('gemini-4-carbon-medium'), $fast: atom(false),
    $provider: atom('antigravity-oauth'), $reasoningEffort: atom('high') }
  const reactRoot = createRoot(document.querySelector('main'))
  const disposers = []
  const ctx = { onDispose: fn => disposers.push(fn), addEventListener(target, name, fn) {
    target.addEventListener(name, fn)
    disposers.push(() => target.removeEventListener(name, fn))
  } }
  t.after(() => {
    for (const dispose of disposers.reverse()) dispose()
    reactRoot.unmount()
    dom.window.close()
  })
  const render = name => reactRoot.render(h(Context.Provider, { value: view },
    h('div', { 'data-slot': 'composer-surface' },
      h('button', { 'aria-haspopup': 'menu', 'aria-label': 'Модель antigravity-oauth: ' + view.$model.get() },
        h('span', { className: 'truncate' }, name)),
      h('button', { 'data-testid': 'reasoning-pill', 'aria-label': 'Усилия: High' }, h('span', null, 'High')))))
  registerStyleScope(ctx, 'Codex')
  registerModelSpeed(ctx, 'html[data-hermes-theme="Codex"]')
  render('Gemini 4 Carbon Medium')
  await wait()
  const [model, effort] = document.querySelectorAll('button')
  assert.equal(model.textContent, 'Gemini 4 Carbon')
  assert.equal(model.getAttribute('aria-label'), 'Модель Gemini 4 Carbon')
  assert.equal(effort.textContent, 'Medium')
  view.$model.set('gemini-4-neon-xhigh')
  render('Gemini 4 Neon Extra High')
  await wait()
  assert.equal(model.textContent, 'Gemini 4 Neon')
  assert.equal(effort.textContent, 'Extra High')
  document.documentElement.dataset.hermesTheme = 'other'
  await wait()
  assert.equal(model.textContent, 'Gemini 4 Neon Extra High')
  assert.equal(effort.textContent, 'High')
})

test('Antigravity follows open portals, native refreshes and keyboard choices without rescanning the chat or catalog', async t => {
  const dom = setupDom()
  globalThis.localStorage = dom.window.localStorage
  const provider = 'antigravity-oauth'
  const low = 'gemini-4-neon-low', high = 'gemini-4-neon-high'
  const original = { slug: provider, models: [low, high], capabilities: {} }
  cachedCatalog = { queryKey: catalogKey, state: { data: { providers: [original] } },
    setState(patch) { Object.assign(this.state, patch) } }
  const remoteKey = [...catalogKey.slice(0, -1), 'remote']
  const remoteOriginal = { ...original }
  const remote = { queryKey: remoteKey, state: { data: { providers: [remoteOriginal] } },
    setState: cachedCatalog.setState }
  otherCatalogs.set(JSON.stringify(remoteKey), remote)
  const models = () => cachedCatalog.state.data.providers[0].models
  const controller = { current: null, select() {} }
  const owner = { profile: 'default', ownerConnectionId: 'local', sessionId: 'fixture-session', controller }
  const roots = [], disposers = [], selected = []
  const rowRevision = atom(0)
  const optionsReady = atom(false)
  const apiOwners = []
  window.hermesDesktop = { api: async ({ connectionId }) => {
    apiOwners.push(connectionId)
    const choices = connectionId === 'local' ? [low, high] : [high]
    return { data: { models: choices.map(id => ({ id, label: id === low ? 'Gemini 4 Neon (Low)' : 'Gemini 4 Neon (High)' })) } }
  } }
  function portal(component, before) {
    const node = document.createElement('div')
    node.setAttribute('data-radix-popper-content-wrapper', '')
    if (before) before.before(node)
    else document.querySelector('main').append(node)
    const root = createRoot(node)
    roots.push(root)
    root.render(component)
    return node
  }
  function ModelRow() {
    return h('div', { 'data-slot': 'dropdown-menu-sub-trigger', className: 'group/model' },
      h('span', null, h('span', { className: 'min-w-0 truncate' }, 'Gemini 4 Neon (Low)')))
  }
  function Catalog({ search = '' }) {
    const revision = React.useSyncExternalStore(rowRevision.listen, rowRevision.get, rowRevision.get)
    return h('div', { 'data-slot': 'dropdown-menu-content', 'data-state': 'open' },
      h('div', { 'data-slot': 'dropdown-menu-search' }, h('input', { defaultValue: search })),
      h(ModelRow, { key: revision, family: { id: low }, provider: { slug: provider } }))
  }
  function OwnedCatalog() {
    const connection = host.state.connectionId
    const ownerConnectionId = React.useSyncExternalStore(connection.listen, connection.get, connection.get)
    return h(Catalog, { ...owner, ownerConnectionId })
  }
  function Options() {
    const ready = React.useSyncExternalStore(optionsReady.listen, optionsReady.get, optionsReady.get)
    return h('div', { 'data-slot': 'dropdown-menu-sub-content', 'data-state': 'open' },
      ready && h('div', { 'data-slot': 'dropdown-menu-label' }, 'Effort'),
      ready && h('div', { 'data-slot': 'dropdown-menu-radio-group' }, ['low', 'high'].map(value =>
        h('div', { key: value, value, 'data-slot': 'dropdown-menu-radio-item', 'aria-checked': 'false' }, value))))
  }
  const Owner = ({ children }) => children
  const ctx = { onDispose: fn => disposers.push(fn), addEventListener(target, type, fn, options) {
    target.addEventListener(type, fn, options)
    disposers.push(() => target.removeEventListener(type, fn, options))
  } }
  t.after(() => {
    for (const dispose of disposers.reverse()) dispose()
    for (const root of roots) root.unmount()
    otherCatalogs.clear()
    delete globalThis.localStorage
    dom.window.close()
  })

  const first = portal(h(OwnedCatalog))
  await wait()
  registerAntigravityMenu(ctx, 'html[data-hermes-theme="Codex"]')
  await wait()
  assert.deepEqual(models(), [low])

  const catalog = first.firstElementChild
  const groupedLabel = () => catalog.querySelector('[data-hcv-antigravity-name]')
  assert.equal(groupedLabel().textContent, 'Gemini 4 Neon')
  const nativeQueryAll = document.querySelectorAll
  const nativeCatalogQuery = catalog.querySelectorAll
  let documentMenuScans = 0, catalogRowScans = 0
  document.querySelectorAll = function (selector) {
    if (selector.includes('dropdown-menu')) documentMenuScans++
    return nativeQueryAll.call(this, selector)
  }
  catalog.querySelectorAll = function (selector) {
    if (selector.includes('dropdown-menu-sub-trigger')) catalogRowScans++
    return nativeCatalogQuery.call(this, selector)
  }
  const unrelated = document.createElement('div')
  unrelated.setAttribute('data-radix-popper-content-wrapper', '')
  unrelated.innerHTML = '<div data-slot="dropdown-menu-content" data-state="open"><div data-slot="dropdown-menu-sub-trigger"></div></div>'
  const nativePopupQuery = unrelated.querySelectorAll
  let popupMountScans = 0
  unrelated.querySelectorAll = function (selector) {
    if (selector.includes('dropdown-menu')) popupMountScans++
    return nativePopupQuery.call(this, selector)
  }
  document.body.append(unrelated)
  unrelated.firstChild.firstChild.dataset.state = 'open'
  await wait()
  unrelated.remove()
  let delayed
  const options = portal(h(Owner, owner, h(Options, { model: low, provider, isActive: true, onSetOptions() {},
    onSelectModel: id => { selected.push(id); controller.current = { model: id, provider }; return delayed || true } })))
  await wait()
  assert.equal(options.querySelector('[value="high"]'), null)
  optionsReady.set(true)
  await wait()
  const highRadio = options.querySelector('[value="high"]')
  assert.equal(highRadio.getAttribute('data-hcv-antigravity-check'), 'false')
  highRadio.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }))
  await wait()
  assert.deepEqual(selected, [high])
  assert.deepEqual(models(), [high])
  assert.equal(documentMenuScans, 0)
  assert.equal(popupMountScans, 0)
  assert.equal(catalogRowScans, 0)
  const lowRadio = options.querySelector('[value="low"]')
  let complete
  delayed = new Promise(resolve => { complete = resolve })
  lowRadio.click()
  lowRadio.click()
  highRadio.click()
  assert.deepEqual(selected, [high, low])
  const picks = []
  const other = portal(h(Owner, { ...owner, sessionId: 'independent' }, h(Options, {
    model: high, provider, isActive: true, onSetOptions() {}, onSelectModel: id => picks.push(id),
  })))
  await wait()
  other.querySelector('[value="low"]').click()
  assert.deepEqual(picks, [low])
  other.remove()
  delayed = null
  complete(false)
  await wait()
  assert.deepEqual(selected, [high, low, high])
  assert.deepEqual(models(), [high])
  controller.current = null
  globalThis.__hcvTestQueryClient.setQueryData(catalogKey, data => data)
  assert.deepEqual(models(), [low])
  const originalLabel = groupedLabel()
  rowRevision.set(1)
  await wait()
  assert.equal(originalLabel.isConnected, false)
  assert.equal(groupedLabel().textContent, 'Gemini 4 Neon')

  const competing = portal(h(Catalog, { ...owner, search: 'high' }), first)
  await wait()
  assert.deepEqual(models(), [high])
  competing.remove()
  await wait()
  assert.deepEqual(models(), [low])
  const input = first.querySelector('input')
  globalThis.localStorage.setItem('hermes.desktop.favorite-models', JSON.stringify([provider + '::' + high]))
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  await wait()
  assert.deepEqual(models(), [high])
  const fresh = { ...original, capabilities: { [high]: { fast: true } } }
  globalThis.__hcvTestQueryClient.setQueryData(catalogKey, () => ({ providers: [fresh] }))
  assert.deepEqual(models(), [high])
  assert.equal(cachedCatalog.state.data.providers[0].capabilities[high].fast, true)
  const bridge = { name: 'agy-gemini', slug: 'custom:agy-gemini', models: [low, high], aliases: ['agy-gemini'] }
  const gpt = { name: 'ChatGPT or Codex Subscription', slug: 'openai-codex', models: ['gpt-6.1-sol-900k'] }
  catalog.setAttribute('data-hcv-model-list', '')
  globalThis.__hcvTestQueryClient.setQueryData(catalogKey, () => ({ providers: [fresh, bridge, gpt] }))
  const rows = () => cachedCatalog.state.data.providers
  assert.deepEqual(rows().map(row => row.models), [[high], [low], gpt.models])
  const sorted = () => [...rows(), { name: 'Anthropic', slug: 'anthropic' }].filter(row => row.name)
    .sort((a, b) => a.name.localeCompare(b.name)).map(row => row.slug)
  assert.deepEqual(sorted(), [gpt.slug, bridge.slug, 'anthropic'])
  assert.deepEqual(rows()[2].aliases, [gpt.name])
  assert.deepEqual(rows()[1].aliases, bridge.aliases)
  const routed = []
  const localMenu = portal(h(Owner, owner, h(Options, {
    model: low, provider: bridge.slug, isActive: false, onSetOptions: () => assert.fail('Generic effort on agy'),
    onSelectModel(id) { routed.push([this.provider, id]); controller.current = { provider: 'agy-gemini', model: id } },
  })))
  await wait()
  localMenu.querySelector('[value="high"]').click()
  await wait()
  assert.deepEqual(routed, [[bridge.slug, high]])
  assert.deepEqual(rows()[1].models, [high])
  assert.deepEqual(sorted(), [gpt.slug, bridge.slug, 'anthropic'])
  assert.equal(rows()[2].name.trimStart(), gpt.name)
  assert.deepEqual(apiOwners, ['local'])
  localMenu.remove()
  controller.current = null
  host.state.connectionId.set('remote')
  await wait()
  assert.deepEqual(apiOwners, ['local', 'remote'])
  assert.equal(cachedCatalog.state.data.providers[0], fresh)
  assert.equal(rows()[1], bridge)
  assert.equal(rows()[2], gpt)
  assert.deepEqual(remote.state.data.providers[0].models, [high])
  host.state.connectionId.set('local')
  await wait()
  assert.equal(remote.state.data.providers[0], remoteOriginal)
  assert.deepEqual(models(), [high])
  const offline = new Error('offline')
  Object.assign(cachedCatalog.state, { status: 'error', error: offline })
  catalog.dataset.state = 'closed'
  await wait()
  assert.equal(cachedCatalog.state.status, 'error')
  assert.equal(cachedCatalog.state.error, offline)
  assert.equal(cachedCatalog.state.data.providers[0], fresh)
  catalog.dataset.state = 'open'
  await wait()
  assert.deepEqual(models(), [high])
  assert.equal(documentMenuScans, 0)
  document.documentElement.dataset.hermesTheme = 'other'
  await wait()
  assert.equal(cachedCatalog.state.data.providers[0], fresh)
  assert.equal(highRadio.hasAttribute('data-hcv-antigravity-check'), false)
  assert.equal(groupedLabel(), null)
  document.documentElement.dataset.hermesTheme = 'Codex'
  await wait()
  assert.deepEqual(models(), [high])
  assert.equal(highRadio.getAttribute('data-hcv-antigravity-check'), 'false')
})
