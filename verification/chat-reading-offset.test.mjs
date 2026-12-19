import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { createChatReadingOffset } from '../source/chat-reading-offset.js'

const require = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))
const { JSDOM } = require('jsdom')
const marker = 'data-hcv-confirmed-tail'

function fixture(t) {
  const { window } = new JSDOM(`
    <aside data-sessions-project><button data-slot="row-button">Chat</button></aside>
    <main data-tree-group="grp-main">
      <div data-chat-surface data-session-anchor="workspace" data-composer-target="main">
        <div data-slot="aui_thread-viewport" data-following="true">
          <div data-slot="aui_thread-content">
            <div data-slot="aui_turn-pair">
              <div data-slot="aui_user-message-root" data-message-id="u1">Question</div>
              <div data-slot="aui_assistant-message-root" data-message-id="a1">
                <div data-slot="aui_assistant-message-content"><p>Final line</p></div>
              </div>
            </div>
          </div>
        </div>
        <div data-slot="composer-dock"></div>
      </div>
    </main>`, { url: 'https://localhost/#/long' })
  const { document, location } = window
  const frames = new Map()
  let serial = 0
  window.requestAnimationFrame = fn => { frames.set(++serial, fn); return serial }
  window.cancelAnimationFrame = id => frames.delete(id)
  const globals = ['window', 'document', 'location', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']
  for (const key of globals) globalThis[key] = window[key]
  const dispose = () => offset.reset()
  t.after(() => {
    dispose()
    window.close()
    for (const key of globals) delete globalThis[key]
  })
  const surface = document.querySelector('[data-chat-surface]')
  const viewport = document.querySelector('[data-slot="aui_thread-viewport"]')
  const reply = document.querySelector('[data-slot="aui_assistant-message-root"]')
  const prompt = document.querySelector('[data-slot="aui_user-message-root"]')
  Object.defineProperties(viewport, {
    clientHeight: { value: 749 }, clientWidth: { value: 900, writable: true }, scrollHeight: { value: 5007, writable: true },
  })
  viewport.scrollTop = 4258
  const owner = { connectionId: 'local', profile: 'default' }
  const state = { connectionId: { get: () => 'local' }, profile: { get: () => 'default' } }
  const rows = [{ id: 'u1', role: 'user' }, { id: 'a1', role: 'assistant' }]
  const view = { kind: 'primary', $busy: { get: () => false }, $messages: { get: () => rows } }
  const current = { surface, view, owner, storedId: 'long', empty: false }
  const layoutKey = (hash = location.hash) => JSON.stringify([hash, state.connectionId.get(), state.profile.get()])
  let lookups = 0
  const offset = createChatReadingOffset({ state, enabled: () => true, focus: () => { lookups++; return current }, layoutKey })
  const fire = (type, options = {}) => offset.input({ type, ...options }, viewport)
  function navigate(id) {
    fire('pointerdown', { isTrusted: true, button: 0, target: document.querySelector('button') })
    const url = new URL('#/' + id, location.href).href
    offset.navigate('#/' + id)
    window.history.replaceState(null, '', url)
    current.storedId = id
    surface.setAttribute('data-session-switching', '')
  }
  function frame() {
    const pending = [...frames.values()]
    frames.clear()
    for (const callback of pending) callback()
    return viewport.hasAttribute(marker)
  }
  function reopen() {
    navigate('short')
    frame()
    surface.removeAttribute('data-session-switching')
    frame()
    viewport.scrollHeight = 749
    viewport.scrollTop = 0
    navigate('long')
    viewport.scrollHeight = 3577
    viewport.scrollTop = 2828
  }
  return { viewport, surface, current, view, owner, reply, prompt, rows, offset, lookups: () => lookups,
    fire, frame, navigate, reopen, dispose, frames }
}

const clearanceProperty = '--thread-last-message-clearance'

// Reproduce the measured return to a reader 2475 px above the bottom.
// The native restore alone writes scrollTop, including when history grows.
function middle(t, before = () => {}) {
  const f = fixture(t)
  const { viewport, surface, prompt, rows } = f
  const content = viewport.querySelector('[data-slot="aui_thread-content"]')
  const spacer = document.createElement('div')
  spacer.dataset.slot = 'aui_composer-clearance'
  spacer.style.height = 'var(--thread-last-message-clearance)'
  content.append(spacer)
  const property = () => spacer.style.getPropertyValue(clearanceProperty)
  let natural = 130
  const height = () => parseFloat(property()) || natural
  Object.defineProperty(spacer, 'clientHeight', { get: () => Math.round(height()) })
  const compute = window.getComputedStyle.bind(window)
  window.getComputedStyle = node => node === spacer ? { height: height() + 'px' } : compute(node)
  const first = prompt.closest('[data-slot="aui_turn-pair"]').cloneNode(true)
  first.querySelector('[data-slot="aui_user-message-root"]').dataset.messageId = 'u0'
  first.querySelector('[data-slot="aui_assistant-message-root"]').dataset.messageId = 'a0'
  content.prepend(first)
  rows.unshift({ id: 'u0', role: 'user' }, { id: 'a0', role: 'assistant' })
  viewport.dataset.following = 'false'
  viewport.scrollTop = 1783
  before(spacer)
  f.reopen()
  first.remove()
  viewport.scrollHeight = 3608
  viewport.scrollTop = 384
  natural = 160.140625
  const restore = (total, top) => {
    viewport.scrollHeight = total
    viewport.scrollTop = top
    assert.equal(f.frame(), false)
    assert.equal(viewport.scrollTop, top)
  }
  return { ...f, spacer, property, restore,
    unchanged() { natural = 130 },
    prepend() { content.prepend(first) },
    settled() { surface.removeAttribute('data-session-switching') },
  }
}

test('middle restoration holds the spacer through backfill without writing scrollTop or revealing a tail', t => {
  const f = middle(t)
  assert.equal(f.frame(), false)
  assert.equal(f.property(), '130.140625px')
  assert.equal(f.spacer.clientHeight, 130)
  assert.equal(f.viewport.scrollTop, 384)
  assert.equal(f.surface.style.getPropertyValue(clearanceProperty), '')
  assert.equal(f.viewport.style.getPropertyValue(clearanceProperty), '')
  assert.equal(f.spacer.style.height, 'var(--thread-last-message-clearance)')
  f.restore(3834, 610)
  f.settled()
  f.restore(3834, 610)
  assert.equal(f.property(), '130.140625px')
  f.prepend()
  f.restore(4922, 1698)
  for (let i = 0; i < 5; i++) f.restore(5007, 1783)
  assert.equal(f.property(), '')
  assert.equal(f.spacer.clientHeight, 160)
  assert.equal(f.frames.size, 0)
})

for (const [reason, stop] of Object.entries({
  wheel: f => f.fire('wheel'),
  typing: f => f.fire('keydown'),
  'layout reset': f => f.offset.reset(),
  click: f => f.fire('pointerdown'),
  'profile change': f => { f.owner.profile = 'other'; f.frame() },
  'spacer replacement': f => { f.spacer.replaceWith(f.spacer.cloneNode(false)); f.frame() },
  navigation: f => f.navigate('other'),
  'viewport resize': f => { f.viewport.clientWidth--; f.frame() },
  timeout: f => { for (let i = 0; i < 60; i++) assert.equal(f.frame(), false) },
})) {
  test('middle restoration releases its own spacer on ' + reason, t => {
    const f = middle(t)
    assert.equal(f.frame(), false)
    assert.equal(f.property(), '130.140625px')
    stop(f)
    assert.equal(f.property(), '')
    assert.equal(f.frames.size, 0)
    assert.equal(f.viewport.scrollTop, 384)
  })
}

for (const [reason, change] of Object.entries({
  'different connection': f => { f.owner.connectionId = 'remote' },
  'different width': f => { f.viewport.clientWidth++ },
  'edited message': f => f.viewport.setAttribute('data-editing', ''),
  'overlapping load': f => { f.view.$busy.get = () => true },
  'a tile': f => { f.view.kind = 'tile' },
  'hidden surface': f => f.surface.setAttribute('hidden', ''),
  'unready reply': f => { f.rows.at(-1).pending = true },
  'mismatched DOM': f => { f.reply.dataset.messageId = 'stale' },
  'no native restoration': f => f.settled(),
  'another profile': f => { f.owner.profile = 'other' },
  'a new last answer': f => { f.reply.dataset.messageId = f.rows.at(-1).id = 'a2' },
  'a different reading offset': f => { f.viewport.scrollTop += 45 },
  'unchanged clearance': f => { f.unchanged(); f.viewport.scrollHeight -= 30; f.viewport.scrollTop -= 30 },
})) {
  test('middle restoration skips ' + reason, t => {
    const f = middle(t)
    change(f)
    for (let i = 0; i < 7; i++) {
      assert.equal(f.frame(), false)
      assert.equal(f.property(), '')
    }
  })
}

for (const [name, value] of [['min-block-size', '161px'], [clearanceProperty, '160.140625px']]) {
  test('middle restoration respects existing ' + name, t => {
    const f = middle(t, spacer => spacer.style.setProperty(name, value))
    const original = f.spacer.style.cssText
    for (let i = 0; i < 7; i++) {
      assert.equal(f.frame(), false)
      assert.equal(f.spacer.style.cssText, original)
    }
  })
}

test('middle restoration leaves a later replacement of its spacer value intact', t => {
  const f = middle(t)
  assert.equal(f.frame(), false)
  assert.equal(f.property(), '130.140625px')
  f.spacer.style.setProperty(clearanceProperty, '188px')
  f.fire('wheel')
  f.dispose()
  assert.equal(f.property(), '188px')
})

test('bottom-following chats do not request the store or start restoration', t => {
  const f = fixture(t)
  f.reopen()
  assert.equal(f.lookups(), 0)
  assert.equal(f.frames.size, 0)
})

test('temporary value replaced with an important override is left intact', t => {
  const f = middle(t)
  f.frame()
  f.spacer.style.setProperty(clearanceProperty, f.property(), 'important')
  f.dispose()
  assert.equal(f.property(), '130.140625px')
  assert.equal(f.spacer.style.getPropertyPriority(clearanceProperty), 'important')
})

// A render-budget update can reapply the frozen offset after all rows
// have reached their final height. No timer or further resize is involved.
function afterRelease(t) {
  const f = middle(t)
  f.frame()
  f.settled()
  f.prepend()
  f.restore(5007, 1783)
  f.restore(5007, 1783)
  assert.equal(f.property(), '')
  assert.equal(f.frames.size, 0)
  const { viewport } = f
  viewport.scrollHeight = 5037
  const scroll = top => {
    viewport.scrollTop = top
    viewport.dispatchEvent(new window.Event('scroll'))
    return viewport.scrollTop
  }
  return { ...f, scroll }
}

test('a late frozen distance is corrected just once before native scroll listeners', t => {
  const f = afterRelease(t)
  assert.equal(f.scroll(1783), 1783)
  const seen = []
  f.viewport.addEventListener('scroll', () => seen.push(f.viewport.scrollTop))
  assert.equal(f.scroll(1813), 1783)
  assert.equal(f.scroll(1813), 1813)
  assert.deepEqual(seen, [1783, 1813])
  assert.equal(f.property(), '')
})

for (const [reason, change] of Object.entries({
  wheel: f => f.fire('wheel'),
  key: f => f.fire('keydown'),
  pointer: f => f.fire('pointerdown'),
  navigation: f => f.offset.navigate('#/other'),
  disposal: f => f.dispose(),
  'changed total': f => f.viewport.scrollHeight++,
  'other message': f => { f.reply.dataset.messageId = f.rows.at(-1).id = 'a2' },
  'other profile': f => { f.owner.profile = 'other' },
  'shifted by another amount': f => assert.equal(f.scroll(1815), 1815),
  'selected text': f => window.getSelection().selectAllChildren(f.reply),
})) {
  test('late correction yields to ' + reason, t => {
    const f = afterRelease(t)
    change(f)
    assert.equal(f.scroll(1813), 1813)
  })
}
