import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'

const require = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))
const { JSDOM } = require('jsdom')
const host = globalThis.__hcvProfileHost = {}
const bundle = await build({
  entryPoints: ['source/profile-switch.js'], bundle: true, write: false, platform: 'node', format: 'esm',
  plugins: [{ name: 'profile-host', setup(b) {
    b.onResolve({ filter: /^@hermes\/plugin-sdk$|^\.\/(sidebar-session-state|style-scope)\.js$/ },
      args => ({ path: args.path, namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents:
      'export const host=globalThis.__hcvProfileHost, mountCSS=()=>{}, sessionAncestors=el=>[{memoizedProps:el.testProps}]' }))
  } }],
})
const { registerProfileSwitch } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const tick = () => new Promise(resolve => setImmediate(resolve))
function atom(value) {
  const subs = new Set()
  return { get: () => value, set(next) { value = next; for (const fn of subs) fn(next) },
    listen(fn) { subs.add(fn); return () => subs.delete(fn) } }
}

function setup(t) {
  const dom = new JSDOM('<html lang="ru" class="active"><body><div data-slot="profile-rail"></div></body></html>', { pretendToBeVisual: true })
  const { window } = dom, { document } = window
  const bindings = { window, document, MutationObserver: window.MutationObserver,
    requestAnimationFrame: window.requestAnimationFrame.bind(window), cancelAnimationFrame: window.cancelAnimationFrame.bind(window) }
  const old = Object.fromEntries(Object.keys(bindings).map(k => [k, globalThis[k]]))
  Object.assign(globalThis, bindings)
  const disposers = [], picked = [], notices = [], probes = []
  const dispose = () => { for (const fn of disposers.splice(0).reverse()) fn() }
  t.after(() => { dispose(); window.close(); Object.assign(globalThis, old) })
  host.state = { profile: atom('default'), connectionId: atom('local'), gateway: atom('open') }
  host.notify = notice => notices.push(notice)
  const desktop = window.hermesDesktop = {
    getVersion: async () => ({ hermesHome: 'C:/Test', platform: 'win32' }),
    getConnectionConfig: async () => ({ mode: 'local' }),
    readFileText: async path => {
      probes.push(path)
      if (!path.includes('/worker/')) return { path, ok: false, error: 'ENOENT' }
      return { path: path.replaceAll('/', '\\'), text: '' }
    },
  }
  const control = (name, radio = false) => {
    const button = document.createElement('button')
    button.innerHTML = '<span>Alias</span>'
    if (radio) {
      button.setAttribute('role', 'menuitemradio')
      button.testProps = { name, unserved: true, isDefault: false }
    } else {
      button.setAttribute('aria-pressed', 'false')
      button.testProps = { name, active: false, onSelect() {}, onRecolor() {} }
    }
    button.onclick = () => picked.push(name)
    document.querySelector('[data-slot="profile-rail"]').append(button)
    return button
  }
  registerProfileSwitch({ onDispose: fn => disposers.push(fn), addEventListener(target, name, fn, options) {
    target.addEventListener(name, fn, options)
    disposers.push(() => target.removeEventListener(name, fn, options))
  } }, ':root.active')
  return { control, notices, picked, desktop, probes, dispose }
}

test('local stop marker preserves the active chat in either picker, other choices are native', async t => {
  const e = setup(t)
  e.control('worker').firstChild.click()
  await tick()
  e.control('worker', true).click()
  await tick()
  assert.equal(e.notices.length, 2)
  assert.match(e.notices[0].title, /worker.*остановлен/)
  assert.equal(e.probes[0], 'C:/Test/profiles/worker/gateway.parked')
  e.control('active').click()
  await tick()
  assert.deepEqual(e.picked, ['active'])
  e.desktop.readFileText = async () => ({ path: 'C:/Other/gateway.parked', text: '' })
  e.control('worker').click()
  await tick()
  assert.deepEqual(e.picked, ['active', 'worker'])
})

test('remote, default, non-profile, disabled theme and disposed controls stay native', async t => {
  const e = setup(t)
  const remote = e.control('worker')
  remote.testProps.remoteHost = 'example'
  remote.click()
  e.control('default').click()
  const menu = e.control('appearance', true)
  menu.testProps = { name: 'appearance' }
  menu.click()
  host.state.connectionId.set('remote')
  e.control('worker').click()
  host.state.connectionId.set('local')
  document.documentElement.className = ''
  e.control('worker').click()
  document.documentElement.className = 'active'
  host.state.profile.set('agent')
  assert.ok(document.documentElement.hasAttribute('data-hcv-agent-profile'))
  e.dispose()
  assert.ok(!document.documentElement.hasAttribute('data-hcv-agent-profile'))
  e.control('worker').click()
  await tick()
  assert.equal(e.picked.length, 6)
  assert.deepEqual(e.probes, [])
})

test('a known live profile keeps the original click after an early pointer probe', async t => {
  const e = setup(t)
  const control = e.control('live')
  control.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }))
  await tick()
  const original = new window.MouseEvent('click', { bubbles: true, cancelable: true })
  control.dispatchEvent(original)
  assert.equal(original.defaultPrevented, false)
  assert.deepEqual(e.picked, ['live'])
  assert.equal(e.probes.length, 1)
})

test('one placeholder spans two empty reads, actual rows and errors appear immediately', async t => {
  const e = setup(t)
  const frame = () => new Promise(resolve => setTimeout(resolve, 40))
  const pending = () => panel.hasAttribute('data-hcv-profile-loading')
  const rows = '<div data-sessions-mode="projects"><div data-row-actions><div data-slot="skeleton"></div></div></div>'
  const empty = '<div class="grid"><span class="codicon-root-folder"></span></div>'
  document.body.insertAdjacentHTML('beforeend', '<aside data-tour="sessions-sidebar"><div data-slot="sidebar-content"></div></aside>')
  const panel = document.querySelector('[data-slot="sidebar-content"]')
  panel.innerHTML = rows
  host.state.profile.set('one')
  await frame()
  assert.ok(pending())
  panel.innerHTML = empty
  await frame()
  assert.ok(pending())
  panel.innerHTML = rows
  await frame()
  assert.ok(pending())
  panel.innerHTML = empty
  await frame()
  assert.ok(!pending())
  for (const element of ['<i class="codicon-error"></i>', '<div data-slot="row-button"><span class="hover-marquee">Chat</span></div>']) {
    panel.innerHTML = rows
    host.state.profile.set('two')
    assert.ok(pending())
    panel.firstChild.insertAdjacentHTML('beforeend', element)
    await frame()
    assert.ok(!pending())
  }
  panel.innerHTML = '<div data-sessions-mode="projects"><div data-sessions-project="old"><button data-slot="row-button"><span class="hover-marquee">Old chat</span></button></div></div>'
  host.state.profile.set('empty')
  await frame()
  assert.ok(pending(), 'old project still present after profile publication')
  panel.innerHTML = '<div data-sessions-mode="projects"><button data-slot="row-button"><span class="hover-marquee">New chat</span></button></div>'
  await frame()
  assert.ok(!pending(), 'new session can be shown')
  host.state.profile.set('default')
  assert.ok(pending())
  e.dispose()
  assert.ok(!pending())
})

test('failed local stop checks protect the draft and a missing marker preserves the native pick', async t => {
  const e = setup(t)
  const worker = e.control('worker')
  for (const read of [
    async () => { throw new Error('EACCES: permission denied') },
    async path => ({ path, ok: false, error: 'EIO' }),
    async () => null,
  ]) {
    e.desktop.readFileText = read
    worker.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    await tick()
    worker.click()
    await tick()
    assert.deepEqual(e.picked, [])
    assert.match(e.notices.at(-1).title, /проверить агента/)
  }
  for (const error of ['ENOENT', 'ENOTDIR']) {
    e.desktop.readFileText = async path => ({ path, ok: false, error })
    worker.click()
    await tick()
  }
  e.desktop.readFileText = async () => { throw Object.assign(new Error(), { code: 'ENOENT' }) }
  worker.click()
  await tick()
  assert.deepEqual(e.picked, ['worker', 'worker', 'worker'])
})

test('an unknown local connection preserves the chat while a confirmed remote profile stays native', async t => {
  const e = setup(t)
  const button = e.control('worker')
  for (const config of [null, { mode: 'local' }, { mode: 'ssh' }]) {
    e.desktop.getConnectionConfig = async () => config
    e.desktop.getVersion = async () => ({})
    button.click()
    await tick()
  }
  assert.equal(e.notices.length, 2)
  assert.deepEqual(e.picked, ['worker'])
  assert.deepEqual(e.probes, [])
})

test('a late stop check must not implicitly switch agents or discard a draft', async t => {
  const e = setup(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let finish
  e.desktop.readFileText = path => new Promise(resolve => { finish = () => resolve({ path, text: '' }) })
  e.control('worker').click()
  await tick()
  t.mock.timers.tick(1000)
  await tick()
  assert.deepEqual(e.picked, [])
  assert.equal(e.notices.length, 1)
  assert.match(e.notices[0].title, /проверить/)
  finish()
  await tick()
  assert.deepEqual(e.picked, [])
  assert.equal(e.notices.length, 1)
  e.desktop.readFileText = async path => ({ path, text: '' })
  e.control('worker').click()
  await tick()
  assert.match(e.notices[1].title, /остановлен/)
  assert.equal(e.notices[0].id, e.notices[1].id, 'retry replaces the timeout notice in the native stack')
})

test('a round trip to a different profile invalidates a deferred click', async t => {
  const e = setup(t)
  let finish
  e.desktop.readFileText = () => new Promise(done => { finish = done })
  e.control('first').click()
  await tick()
  host.state.profile.set('another')
  host.state.profile.set('default')
  finish({ ok: false, error: 'ENOENT' })
  await tick()
  assert.deepEqual(e.picked, [])
})

test('reusing the project container must not hide a fresh session in another profile', async t => {
  setup(t)
  document.body.insertAdjacentHTML('beforeend', '<aside data-tour="sessions-sidebar"><div data-slot="sidebar-content"><div data-sessions-mode="projects"><div data-sessions-project="shared"></div></div></div></aside>')
  const panel = document.querySelector('[data-slot="sidebar-content"]')
  const folder = panel.querySelector('[data-sessions-project]')
  const show = name => { folder.innerHTML = '<button data-slot="row-button"><span class="hover-marquee">' + name + '</span></button>' }
  show('Old')
  folder.append(folder.firstChild.cloneNode(true))
  host.state.profile.set('second')
  await new Promise(resolve => requestAnimationFrame(resolve))
  assert.ok(panel.hasAttribute('data-hcv-profile-loading'))
  folder.firstChild.remove()
  await tick()
  await new Promise(resolve => requestAnimationFrame(resolve))
  assert.ok(panel.hasAttribute('data-hcv-profile-loading'), 'the second outgoing row is still mounted')
  show('New')
  await tick()
  await new Promise(resolve => requestAnimationFrame(resolve))
  assert.ok(!panel.hasAttribute('data-hcv-profile-loading'))
})

test('late filesystem reply cannot undo a more recent selection or a profile change', async t => {
  const e = setup(t)
  const resolve = []
  e.desktop.readFileText = () => new Promise(done => resolve.push(done))
  e.control('first').click()
  await tick()
  e.control('second').click()
  await tick()
  resolve[1]({ ok: false, error: 'ENOENT' })
  resolve[0]({ ok: false, error: 'ENOENT' })
  await tick()
  assert.deepEqual(e.picked, ['second'])
  e.control('third').click()
  await tick()
  host.state.profile.set('other')
  resolve[2]({ ok: false, error: 'ENOENT' })
  await tick()
  assert.deepEqual(e.picked, ['second'])
})
