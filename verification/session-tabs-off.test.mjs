import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

const require = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))
const { JSDOM } = require('jsdom')
const source = readFileSync(new URL('../source/session-tabs.js', import.meta.url), 'utf8')
  .replace(/^import\s+\{[^}]*\}\s+from\s+.+$/gm, '').replace(/export function /g, 'function ')
const atom = value => ({ get: () => value, set: next => { value = next } })
const noop = () => {}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('disabled chat tabs release title observers and ignore sidebar and transcript changes', async t => {
  const { window } = new JSDOM(`<html lang="ru" data-hermes-theme="Codex" data-hermes-codex-visual data-hcv-window-chrome>
    <body>
      <aside data-zone-tabstrip="grp-sessions"><button role="tab" data-tree-tab="sessions">Сеансы</button></aside>
      <main data-tree-group="grp-main" data-window-top>
        <div data-panel-header><div data-zone-tabstrip="grp-main"><div role="tablist">
          <button role="tab" data-tree-tab="workspace" aria-selected="true">
            <span class="pane-tab-content"><span class="truncate">New session</span></span>
          </button>
          <button><i class="codicon-add"></i></button>
        </div></div></div>
        <section data-chat-surface></section>
      </main>
    </body></html>`, { url: 'https://localhost/#/chat' })
  const { document, Element, Text } = window
  window.matchMedia = () => ({ matches: true, addEventListener: noop, removeEventListener: noop })
  const side = document.querySelector('aside')
  const transcript = document.querySelector('section')
  const main = document.querySelector('[data-zone-tabstrip="grp-main"]')
  const label = main.querySelector('.truncate')
  const header = main.parentElement
  main.remove()
  const node = { type: 'group', id: 'grp-main', active: 'workspace', panes: ['workspace'], tabStrip: 'auto' }
  const watching = new Map()
  class MutationObserver extends window.MutationObserver {
    observe(node, options) {
      super.observe(node, options)
      if (!watching.has(this)) watching.set(this, new Set())
      watching.get(this).add(node)
    }
    disconnect() { super.disconnect(); watching.delete(this) }
  }
  const watched = node => [...watching.values()].some(nodes => nodes.has(node))
  let measurements = 0
  let measured = []
  const deps = {
    window, document, Element, Text, MutationObserver, atom,
    sessionAncestors: element => element === header.parentElement ? [{ memoizedProps: { node } }] : [],
    requestAnimationFrame: setImmediate, cancelAnimationFrame: clearImmediate,
    BroadcastChannel: class { close() {} }, TITLEBAR_AREAS: {},
    host: { state: { focusedStoredSessionId: atom(null), focusedSessionOwner: atom(null) } },
    createSessionRenamer: noop, createUncertainRpcRegistry: noop,
    trackTitleOverflow: () => (labels = []) => { measured = labels; measurements += labels.length },
  }
  const register = new Function(...Object.keys(deps), source + '\nreturn registerSessionTabs')(...Object.values(deps))
  const disposers = []
  const storage = new Map()
  const ctx = {
    register: noop, onDispose: fn => disposers.push(fn), addEventListener: noop,
    storage: { get: (key, fallback) => storage.get(key) ?? fallback, set: (key, value) => storage.set(key, value) },
  }
  t.after(() => { while (disposers.length) disposers.pop()(); window.close() })
  const tabs = register(ctx, 'html[data-hermes-theme="Codex"]')
  let queries = 0
  const query = document.querySelectorAll.bind(document)
  document.querySelectorAll = selector => { queries++; return query(selector) }

  async function checkIdle(state) {
    assert.equal(tabs.single.get(), state)
    for (const node of [document.body, main, side]) assert.equal(watched(node), false, node.outerHTML)
    assert.equal(measured.length, 0)
    queries = measurements = 0
    transcript.append(document.createElement('article'))
    side.firstElementChild.textContent += '!'
    label.firstChild.data = 'New session'
    await tick()
    await tick()
    assert.equal(queries, 0)
    assert.equal(measurements, 0)
    assert.equal(label.textContent, 'New session')
  }

  tabs.refresh()
  await tick()
  assert.equal(measurements, 0)
  await checkIdle(null)
  header.append(main)
  tabs.refresh()
  await tick()
  assert.equal(tabs.single.get(), true)
  assert.equal(watched(main), true)
  assert.equal(watched(side), false)
  assert.deepEqual(measured, [label])
  assert.equal(label.textContent, 'Новый чат')
  main.remove()
  tabs.refresh()
  await tick()
  await checkIdle(null)

  node.tabStrip = 'never'
  header.append(main)
  tabs.refresh()
  await tick()
  assert.equal(main.hasAttribute('data-hcv-hidden-chat-strip'), true)
  await checkIdle(false)
  tabs.toggleSingle()
  await tick()
  assert.equal(main.hasAttribute('data-hcv-hidden-chat-strip'), false)
  assert.equal(storage.get('showSingleChatTab'), true)
  assert.equal(watched(main), true)
  assert.deepEqual(measured, [label])
  tabs.toggleSingle()
  await tick()
  assert.equal(storage.get('showSingleChatTab'), false)
  await checkIdle(false)

  // A non-chat pane sharing the main strip must remain reachable.
  main.firstElementChild.insertAdjacentHTML('beforeend', '<button role="tab" data-tree-tab="files">Files</button>')
  tabs.refresh()
  await tick()
  assert.equal(tabs.single.get(), null)
  assert.equal(main.hasAttribute('data-hcv-hidden-chat-strip'), false)
})
