import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { sessionRowOwner } from '../source/session-rename.js'

const require = createRequire(join(process.env.LOCALAPPDATA, 'hermes/hermes-agent/apps/desktop/package.json'))
const { JSDOM } = require('jsdom')
const source = name => readFileSync(new URL('../source/' + name + '.js', import.meta.url), 'utf8')
  .replace(/^import \{[^}]+\} from [^\n]+\n/gm, '').replace(/^export /gm, '')
const fixture = html => new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/' }).window

function loadChrome(window) {
  Object.assign(window, {
    codexIconStyle: () => ({}), sidebarHeaderEvent: 'sidebar-mounted',
    atom: value => ({ get: () => value, set: next => { value = next } }),
  })
  window.eval(source('chrome') + '\nwindow.setup = attachSidebarHeader; window.copy = sidebarCopy; window.view = viewCommands')
}

test('sidebar search and notifications follow locale changes on the mounted header', () => {
  const window = fixture('<main><div data-panel-header></div></main>')
  try {
    loadChrome(window)
    const group = window.document.querySelector('main')
    let lang = 'en'
    const header = window.setup(group, key => window.copy[lang][key])
    header.sync(group)
    const search = group.querySelector('[data-hcv-search-toggle]')
    const bell = group.querySelector('[data-hcv-notifications]')
    for (lang of ['en', 'ru', 'en']) {
      header.localize()
      const expected = lang === 'ru' ? ['Поиск чатов', 'Уведомления'] : ['Search chats', 'Notifications']
      assert.deepEqual([search.title, bell.title], expected)
      assert.deepEqual([search.getAttribute('aria-label'), bell.getAttribute('aria-label')], expected)
    }
    header.remove()
  } finally { window.close() }
})

test('View forwards native layout clicks with modifiers and only offers available tools', () => {
  const window = fixture('<div data-titlebar-cluster="right">' +
    '<button data-size="icon-titlebar" aria-label="Layout editor"><span class="codicon-layout"></span></button>' +
    '<button data-size="icon-titlebar" aria-label="Settings"><span class="codicon-settings-gear"></span></button>' +
    '</div>')
  try {
    loadChrome(window)
    const clicks = []
    const button = window.document.querySelector('button')
    button.addEventListener('click', event => clicks.push([event.ctrlKey, event.metaKey]))
    const commands = () => window.view({ right: 'Right', summary: 'Summary' }, {}, [])
    for (const [ctrlKey, metaKey] of [[false, false], [true, false], [false, true]]) {
      const [[label, select, , , props]] = commands()
      assert.equal(label, 'Layout editor')
      props.onClickCapture({ ctrlKey, metaKey })
      select()
    }
    assert.deepEqual(clicks, [[false, false], [true, false], [false, true]])
    button.remove()
    const remaining = commands()
    assert.deepEqual(Array.from(remaining, ([label]) => label), ['Right', 'Summary'])
    assert(remaining.every(([, , disabled]) => disabled))
  } finally { window.close() }
})

test('deferred View commands target replacement controls and skip a disabled layout reset', () => {
  const window = fixture('<div data-titlebar-cluster="right">' +
    '<button data-size="icon-titlebar" aria-label="Layout"><span class="codicon-layout"></span></button>' +
    '<button data-tour="right-pane-toggle"></button><button data-hcv-context-toggle></button></div>')
  try {
    loadChrome(window)
    const toolbar = window.document.querySelector('div')
    const clicks = []
    const controls = () => {
      const buttons = Array.from(toolbar.children)
      buttons[1].getClientRects = () => [{}]
      return buttons
    }
    const old = controls()
    const menu = new Map(Array.from(window.view({ right: 'Right', summary: 'Summary' }, {}, []),
      ([label, run, , , props]) => [label, { run, props }]))
    for (const button of old) {
      button.addEventListener('click', () => clicks.push('stale'))
      button.replaceWith(button.cloneNode(true))
    }
    const current = controls()
    current.forEach((button, index) => button.addEventListener('click', event => clicks.push([index, event.ctrlKey])))
    menu.get('Layout').props.onClickCapture({ ctrlKey: true })
    for (const name of ['Layout', 'Right', 'Summary']) menu.get(name).run()
    current[0].disabled = true
    menu.get('Layout').run()
    assert.deepEqual(clicks, [[0, true], [1, false], [2, false]])
  } finally { window.close() }
})

test('project commands expire on refresh, failed lookup and return to the same folder', async () => {
  const window = fixture('<main></main>')
  const { act, createElement, useEffect, useMemo, useState } = require('react')
  const globals = { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.getOwnPropertyDescriptors(globalThis)
  let root
  const pending = [], calls = []
  const api = {
    revision: 0,
    actions: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    run: async item => { calls.push(item.id) },
  }
  let latest, commands = []
  const copy = {}
  const render = cwd => act(async () => { root.render(createElement(Commands, { cwd })) })
  function Commands({ cwd }) {
    latest = window.useCommands(cwd, api, copy)
    return null
  }
  try {
    Object.assign(globalThis, globals)
    root = require('react-dom/client').createRoot(window.document.querySelector('main'))
    Object.assign(window, { useEffect, useMemo, useState, useValue: value => value,
      viewProjectActions: { get: () => commands, set: value => { commands = value } } })
    window.eval(source('workspace-card') + '\nwindow.useCommands = useProjectActions')
    await render('A')
    await act(async () => pending.shift().resolve([{ id: 'old' }]))
    const old = commands[0]
    api.revision++
    await render('A')
    assert.equal(latest, null)
    await act(async () => pending.shift().reject(new Error('offline')))
    assert.equal(commands.length, 0)
    assert.equal(latest, null)
    api.revision++
    await render('A')
    await act(async () => pending.shift().resolve([{ id: 'intermediate' }]))
    const intermediate = latest.named[0]
    await render('B')
    await render('A')
    assert.equal(latest, null)
    await act(async () => pending.shift().resolve([{ id: 'wrong folder' }]))
    assert.equal(commands.length, 0)
    await act(async () => pending.shift().resolve([{ id: 'current' }, { id: 'setup' }]))
    assert.equal(commands.length, 1)
    old.run()
    intermediate.run()
    commands[0].run()
    assert.deepEqual(calls, ['current'])
  } finally {
    try { await act(async () => root?.unmount()) } finally {
      for (const key of Object.keys(globals)) {
        if (previous[key]) Object.defineProperty(globalThis, key, previous[key])
        else delete globalThis[key]
      }
      window.close()
    }
  }
  assert.equal(commands.length, 0)
})

function preview(session) {
  const window = fixture('<main><div class="row-hover">' +
    '<button data-slot="row-button"><span class="hover-marquee-inner">Chat</span></button>' +
    '<span data-hcv-preview-session="lineage"></span></div></main>')
  const content = window.document.querySelector('main')
  const row = content.firstElementChild
  row.getBoundingClientRect = () => ({ top: 10, bottom: 30, width: 100 })
  const requests = []
  const atom = value => ({ get: () => value, listen: () => () => {} })
  Object.assign(window, {
    committedFiber: button => button === row.firstElementChild && { memoizedProps: { session, onResume() {} } },
    sessionRowOwner, matchMedia: () => ({ matches: true }), positionSidebarPreview() {},
    host: { state: { connectionId: atom('local'), profile: atom('default') } },
    hermesDesktop: { api: async request => { requests.push(request); return { last_active: 100 } } },
    setTimeout: fn => fn(),
  })
  window.eval(source('sidebar-session-state') + '\n' + source('sidebar-chat-preview') +
    '\nwindow.attachPreview = attachChatPreview')
  const watcher = window.attachPreview(content)
  row.dispatchEvent(Object.assign(new window.Event('pointerover', { bubbles: true }), { pointerType: 'mouse' }))
  return { requests, card: window.document.querySelector('[data-hcv-chat-preview]'),
    close() { watcher.dispose(); window.close() } }
}

test('preview of a remote project chat uses the current row time and device even after compression', () => {
  const f = preview({ id: 'tip', _lineage_root_id: 'lineage', connection_id: 'remote', profile: 'research', last_active: 500 })
  try {
    assert.equal(f.card.hidden, false)
    assert.equal(f.card.querySelector('[data-hcv-chat-preview-computer]').hidden, true)
    assert.equal(f.card.querySelector('time').dateTime, new Date(500000).toISOString())
    assert.equal(f.requests.length, 0)
  } finally { f.close() }
})

test('missing preview time is requested for the row owner and current id', async () => {
  const f = preview({ id: 'tip', _lineage_root_id: 'lineage', connection_id: 'remote', profile: 'research' })
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.requests.length, 1)
    assert.equal(f.requests[0].connectionId, 'remote')
    assert.equal(f.requests[0].profile, 'research')
    assert.equal(f.requests[0].path, '/api/sessions/tip?profile=research')
    assert.equal(f.card.querySelector('time').dateTime, new Date(100000).toISOString())
  } finally { f.close() }
})

test('a late response does not update a row reused for a different chat', async () => {
  const session = { id: 'tip', connection_id: 'remote', profile: 'research' }
  const f = preview(session)
  try {
    assert.equal(f.requests.length, 1)
    session.id = 'other'
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.card.querySelector('time').hidden, true)
  } finally { f.close() }
})

test('a native row without an identifiable owner only shows the title', () => {
  const f = preview(null)
  try {
    assert.equal(f.card.hidden, false)
    assert.equal(f.requests.length, 0)
    assert.equal(f.card.querySelector('[data-hcv-chat-preview-computer]').hidden, true)
  } finally { f.close() }
})
