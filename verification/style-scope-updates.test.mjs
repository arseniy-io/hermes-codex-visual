import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { mountStyle, registerStyleScope } from '../source/style-scope.js'

const require = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))
const { JSDOM } = require('jsdom')
const settle = () => new Promise(resolve => setImmediate(resolve))

function fixture(t, markup) {
  const dom = new JSDOM('<html data-hermes-theme="Codex"><head></head><body>' + markup + '</body></html>', {
    url: 'https://localhost/#/chat',
  })
  const { window } = dom
  const { document } = window
  for (const key of ['window', 'document', 'location', 'MutationObserver']) globalThis[key] = window[key]
  const disposers = []
  const ctx = { onDispose: fn => disposers.push(fn), addEventListener(target, name, fn) {
    target.addEventListener(name, fn)
    disposers.push(() => target.removeEventListener(name, fn))
  } }
  registerStyleScope(ctx, 'Codex')
  const dispose = () => { while (disposers.length) disposers.pop()() }
  t.after(() => {
    dispose()
    dom.window.close()
    for (const key of ['window', 'document', 'location', 'MutationObserver']) delete globalThis[key]
  })
  function sheet(id, conditions) {
    const node = document.createElement('style')
    node.id = id
    node.textContent = 'body { color: inherit }'
    mountStyle(ctx, node, conditions)
    return node
  }
  const at = (route, event) => {
    window.history.replaceState(null, '', '/#/' + route)
    window.dispatchEvent(new window.Event(event))
  }
  const order = () => [...document.head.children].map(node => node.id)
  return { document, sheet, at, order, dispose }
}

test('message changes and new portals resolve only local missing surfaces', async t => {
  const { document, sheet } = fixture(t, '<main data-workspace-chat-layer><div data-chat-surface><div data-detail></div></div></main>')
  const chat = document.querySelector('[data-chat-surface]')
  const detail = chat.firstElementChild
  const held = sheet('detail', { surface: '[data-detail]', retainAcrossChatTabs: true, retainParsed: true })
  const menu = sheet('menu', { surface: '[data-menu]' })
  const other = sheet('special', { surface: '[data-hcv-special]' })
  await settle()
  assert.equal(held.isConnected, true)
  assert.equal(menu.isConnected, false)
  assert.equal(other.isConnected, false)

  const nativeQuery = document.querySelector.bind(document)
  const queries = []
  document.querySelector = selector => { queries.push(selector); return nativeQuery(selector) }
  detail.remove()
  await settle()
  assert.notEqual(held.sheet.disabled, true)
  assert.deepEqual(queries, [])
  const message = document.createElement('article')
  message.innerHTML = '<div data-detail><p>First</p></div>'
  chat.append(message)
  await settle()
  message.firstChild.append(document.createElement('strong'))
  await settle()
  assert.deepEqual(queries, [])

  const portal = document.createElement('div')
  document.body.append(portal)
  await settle()
  portal.innerHTML = '<div><div data-menu>Options</div></div>'
  await settle()
  assert.equal(menu.isConnected, true)
  assert.deepEqual(queries, [])
  portal.remove()
  await settle()
  assert.equal(menu.isConnected, false)
  assert.equal(queries.length, 1)
  assert.match(queries[0], /data-menu/u)
  assert.equal(other.isConnected, false)
  assert.notEqual(held.sheet.disabled, true)
  message.dataset.hcvSpecial = ''
  await settle()
  assert.equal(other.isConnected, true)
  delete message.dataset.hcvSpecial
  await settle()
  assert.equal(other.isConnected, false)
})

test('scoped sheets follow hidden ancestors, moves, native tabs, routes and theme in cascade order', async t => {
  const { document, sheet, order, at, dispose } = fixture(t, '<main><div id="left" hidden><div data-menu></div></div><div id="right"></div></main>')
  const { body } = document
  const left = document.getElementById('left'), right = document.getElementById('right')
  const first = left.firstElementChild
  const base = sheet('base')
  const menu = sheet('menu', { surface: '[data-menu]' })
  const settings = sheet('settings', { screens: ['settings'], retainParsed: true })
  const specific = sheet('providers', { screens: ['settings'], tabs: ['providers'] })
  const dialog = sheet('dialog', { surface: '[data-dialog]', retainAfterFirstUse: true })
  const terminal = sheet('terminal', { surface: '[data-tree-tab="terminal"][aria-selected="true"]' })
  const held = sheet('table', { surface: '[data-detail]', retainAcrossChatTabs: true, retainParsed: true })
  await settle()
  assert.deepEqual(order(), ['base'])
  left.hidden = false
  await settle()
  assert.equal(menu.isConnected, true)
  const second = right.appendChild(first.cloneNode())
  let hiddenBranchSearches = 0
  const searchLeft = left.querySelector.bind(left)
  left.querySelector = selector => { hiddenBranchSearches++; return searchLeft(selector) }
  left.setAttribute('data-pane-hidden', '')
  await settle()
  assert.equal(menu.isConnected, true)
  assert.equal(hiddenBranchSearches, 0)
  left.append(second)
  await settle()
  assert.equal(menu.isConnected, false)
  left.removeAttribute('data-pane-hidden')
  await settle()
  assert.equal(menu.isConnected, true)

  const strip = document.createElement('div')
  strip.dataset.zoneTabstrip = 'grp-main'
  strip.innerHTML = '<button role="tab" data-tree-tab="session-tile:one"></button><button role="tab" data-tree-tab="terminal" aria-selected="false"></button>'
  body.append(strip)
  const tab = strip.lastElementChild
  const detail = document.createElement('div')
  detail.setAttribute('data-detail', '')
  body.append(detail)
  tab.setAttribute('aria-selected', 'true')
  await settle()
  detail.remove()
  await settle()
  assert.notEqual(held.sheet.disabled, true)
  assert.equal(terminal.isConnected, true)
  tab.setAttribute('aria-selected', 'false')
  strip.hidden = true
  await settle()
  assert.equal(terminal.isConnected, false)
  assert.equal(held.sheet.disabled, true)
  body.append(detail)
  await settle()
  assert.equal(held.sheet.disabled, false)

  at('settings?tab=providers', 'hashchange')
  const layer = document.createElement('div')
  layer.setAttribute('data-dialog', '')
  body.append(layer)
  await settle()
  assert.deepEqual(order(), ['base', 'menu', 'settings', 'providers', 'dialog', 'table'])
  layer.remove()
  at('settings?tab=general', 'popstate')
  await settle()
  assert.equal(specific.isConnected, false)
  assert.equal(dialog.isConnected, true)
  at('chat', 'hashchange')
  await settle()
  assert.equal(settings.sheet.disabled, true)
  document.documentElement.dataset.hermesTheme = 'Nous'
  await settle()
  assert.deepEqual(order(), [])
  document.documentElement.dataset.hermesTheme = 'Codex'
  await settle()
  assert.deepEqual(order(), ['base', 'menu', 'table'])
  assert.equal(base.isConnected, true)
  dispose()
  body.append(layer)
  await settle()
  assert.equal(document.head.childNodes.length, 0)
})

test('navigation rechecks classes, roles and inline styles on existing elements', async t => {
  const { document, sheet, at } = fixture(t, '<main><div id="card" draggable="true"></div></main>')
  const card = document.getElementById('card')
  const table = sheet('table', { surface: '.aui-md-table' })
  const menu = sheet('menu', { surface: '[role="menu"]' })
  const tone = sheet('tone', { surface: 'div[draggable][style*="--kanban-tone:"]' })
  await settle()
  card.classList.add('aui-md-table')
  card.setAttribute('role', 'menu')
  card.style.setProperty('--kanban-tone', 'red')
  at('capabilities', 'hashchange')
  await settle()
  assert.ok(table.isConnected && menu.isConnected && tone.isConnected)
  card.className = ''
  card.removeAttribute('role')
  card.removeAttribute('style')
  at('chat', 'popstate')
  await settle()
  assert.ok(!table.isConnected && !menu.isConnected && !tone.isConnected)
})
