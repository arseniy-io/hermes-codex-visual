import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'

const require = createRequire(join(process.env.LOCALAPPDATA, 'hermes/hermes-agent/apps/desktop/package.json'))
const { JSDOM } = require('jsdom')
const source = readFileSync(new URL('../source/draft-setup.js', import.meta.url), 'utf8')
  .replace(/^import [^\n]*\n/gm, '').replace(/^export /gm, '')

async function fixture(cwd, projects, project) {
  const { window } = new JSDOM('<main data-chat-surface data-composer-target="main">' +
    '<div data-slot="aui_thread-content"></div><div data-slot="composer-dock">' +
    '<form data-slot="composer-root"></form></div></main>', { runScripts: 'outside-only' })
  const { document } = window
  const frames = new Map(), disposers = []
  let serial = 0
  const noop = () => {}
  const atom = value => ({ get: () => value, listen: () => noop, subscribe: () => noop })
  const state = { connectionId: atom('local'), profile: atom('default'), gateway: atom('open'), cwd: atom(cwd),
    focusedStoredSessionId: atom(null), activeSessionId: atom(null), busy: atom(false) }
  const matches = window.Element.prototype.matches
  window.Element.prototype.matches = function (selector) {
    return selector === ':popover-open' ? this.hasAttribute('data-open') : matches.call(this, selector)
  }
  window.HTMLElement.prototype.hidePopover = noop
  Object.assign(window, {
    host: { state, request: async method => method === 'projects.tree' ? { projects } : { project }, connections: async () => [] },
    mountCSS: noop, mountStyle: noop, codexIconStyle: () => ({}), codexMask: () => '',
    requestAnimationFrame: fn => { frames.set(++serial, fn); return serial },
    cancelAnimationFrame: id => frames.delete(id),
    matchMedia: () => ({ matches: true, addEventListener: noop, removeEventListener: noop }),
  })
  window.eval(source + '\nwindow.setup = registerDraftSetup')
  window.setup({ i18n: { onLocaleChange: noop }, onDispose: fn => disposers.push(fn) }, 'html')
  async function flush() {
    await Promise.resolve()
    for (const [id, fn] of [...frames]) { frames.delete(id); fn() }
    await new Promise(resolve => setImmediate(resolve))
  }
  await flush()
  const menu = document.querySelector('[data-hcv-draft-menu="projects"]')
  function open() {
    menu.setAttribute('data-open', '')
    menu.dispatchEvent(Object.assign(new window.Event('beforetoggle'), { newState: 'open' }))
  }
  return { document, flush, open,
    selected: () => [...menu.querySelectorAll('button[aria-current="true"]')].map(button => button.title),
    close() { for (const fn of disposers) fn(); window.close() } }
}

test('the setup bar follows a composer undocked and redocked without replacing its form', async () => {
  const f = await fixture('', [])
  try {
    const form = f.document.querySelector('form')
    const count = () => f.document.querySelectorAll('[data-hcv-draft-bar]').length
    assert.equal(count(), 1)
    form.setAttribute('data-popped-out', '')
    await f.flush()
    assert.equal(count(), 0)
    form.removeAttribute('data-popped-out')
    await f.flush()
    assert.equal(count(), 1)
  } finally { f.close() }
})

test('only the deepest project is current, including while searching', async () => {
  const f = await fixture('C:/repo/nested/src', [
    { label: 'Outer', path: 'c:/repo' },
    { label: 'Inner', path: 'C:\\repo\\nested\\' },
  ])
  try {
    f.open()
    assert.deepEqual(f.selected(), ['C:\\repo\\nested\\'])
    const search = f.document.querySelector('input')
    search.value = 'Outer'
    search.dispatchEvent(new f.document.defaultView.Event('input'))
    assert.deepEqual(f.selected(), [])
  } finally { f.close() }
})

test('a project with another primary folder is identified by its native project id', async () => {
  const f = await fixture('/repo/secondary', [
    { label: 'Outer', id: 'a', path: '/repo' },
    { label: 'Chosen', id: 'b', path: '/primary', repos: [{ path: '/repo/secondary' }] },
  ], { id: 'b', name: 'Chosen' })
  try {
    f.open()
    assert.deepEqual(f.selected(), ['/primary'])
  } finally { f.close() }
})

test('a POSIX root project is distinct from a missing folder', async () => {
  const f = await fixture('/', [{ label: 'Root', path: '/' }])
  try {
    f.open()
    assert.deepEqual(f.selected(), ['/'])
  } finally { f.close() }
})

test('a POSIX root cannot stand in for a Windows network share', async () => {
  const f = await fixture('\\\\server\\share\\src', [{ label: 'Root', path: '/' }])
  try {
    f.open()
    assert.deepEqual(f.selected(), [])
  } finally { f.close() }
})
