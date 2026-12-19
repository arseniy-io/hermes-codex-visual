import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { registerSystemStaticRussian } from '../source/system-hardcoded-ru.js'
import { registerMcpCatalogRussian } from '../source/mcp-catalog-ru.js'
import { registerSystemToastRussian } from '../source/system-toast-ru.js'
import { interfaceTextEdits } from '../source/dom-changes.js'
import { tooltipCopy } from '../source/tooltip-copy.js'

const { JSDOM } = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))('jsdom')
const flush = () => new Promise(resolve => setImmediate(resolve))

function page(t, route, markup, register) {
  const { window } = new JSDOM('<html lang="ru"><body>' + markup + '</body></html>', {
    url: 'https://example.invalid/#/' + route,
  })
  const { document, location, Node, MutationObserver, NodeFilter, Element } = window
  const globals = { window, document, location, Node, MutationObserver, NodeFilter, Element }
  const old = Object.getOwnPropertyDescriptors(globalThis)
  Object.assign(globalThis, globals)
  const cleanups = []
  const dispose = () => { while (cleanups.length) cleanups.pop()() }
  t.after(() => {
    dispose()
    window.close()
    for (const key of Object.keys(globals)) {
      if (old[key]) Object.defineProperty(globalThis, key, old[key])
      else delete globalThis[key]
    }
  })
  register({ onDispose: fn => cleanups.push(fn), addEventListener: (target, ...args) => target.addEventListener(...args) }, dispose)
  return document.querySelector('p')
}

const about = 'To uninstall, go to Windows Settings → Apps → Installed apps.'
const mcp = 'Use Example through Hermes'
const toast = 'The gateway is running a turn in this chat and this kind of message cannot join its queue. Nothing was sent. Send it again when the current turn ends.'
for (const [label, route, markup, original, register] of [
  ['settings', 'settings?tab=about', '<div data-overlay-surface><main><p>' + about + '</p></main></div>', about, registerSystemStaticRussian],
  ['catalog', 'capabilities', '<div data-slot="connector-row-card"><p class="line-clamp-2">' + mcp + '</p></div>', mcp, registerMcpCatalogRussian],
  ['notification', 'chat', '<div role="region" aria-label="Notifications"><div role="status"><p>' + toast + '</p></div></div>', toast, registerSystemToastRussian],
]) {
  test(label + ' returns in the new language after a hidden panel is reused', async t => {
    const p = page(t, route, markup, register)
    const parent = p.parentElement
    assert.notEqual(p.textContent, original)
    p.remove()
    await flush()
    document.documentElement.lang = 'en'
    await flush()
    parent.append(p)
    await flush()
    assert.equal(p.textContent, original)
    document.documentElement.lang = 'ru'
    await flush()
    assert.notEqual(p.textContent, original)
    p.firstChild.data = 'Replacement'
    p.remove()
    await flush()
    assert.equal(p.textContent, 'Replacement')
  })
}

test('server-provided tool descriptions are not catalog copy when a dialog mounts', t => {
  const p = page(t, 'capabilities', '<div data-slot="dialog-content"><div data-slot="tools-list"><p>' + mcp + '</p></div></div>', registerMcpCatalogRussian)
  assert.equal(p.textContent, mcp)
})

// Load the real copy observer without the desktop SDK imported by tooltips.
const copy = fs.readFileSync(new URL('../source/interface-copy.js', import.meta.url), 'utf8')
  .replace(/^import[^\n]*\n/gm, '').replace('export function ', 'function ')
const registerInterfaceCopy = new Function('tooltipCopy', 'tooltipSurfaces', 'interfaceTextEdits',
  copy + '\nreturn registerInterfaceCopy')(tooltipCopy, '[data-slot="tooltip-content"]', interfaceTextEdits)

for (const initial of ['ru', 'en']) {
  test('MCP catalog keeps its exact source across language switches starting in ' + initial, async t => {
    const original = 'Official Figma remote MCP — design context, Code Connect, and write-to-canvas via https://mcp.figma.com/mcp (OAuth).'
    const different = original.replace('—', '-')
    const card = value => '<div data-slot="connector-row-card"><p class="line-clamp-2">' + value + '</p></div>'
    let dispose
    const p = page(t, 'capabilities?tab=connectors', card(original) + card(different) +
      card('Use AC — BC through Hermes'), (ctx, cleanup) => {
      dispose = cleanup
      const root = document.documentElement
      root.lang = initial
      root.setAttribute('data-hermes-theme', 'codex-workspace')
      registerMcpCatalogRussian(ctx)
      root.setAttribute('data-hermes-codex-visual', '')
      registerInterfaceCopy(ctx, ':root[data-hermes-codex-visual][data-hermes-theme="codex-workspace"]', () => {})
    })
    const [, other, custom] = document.querySelectorAll('p')
    for (const lang of initial === 'ru' ? ['ru', 'en', 'ru'] : ['en', 'ru', 'en', 'ru']) {
      document.documentElement.lang = lang
      await flush()
      if (lang === 'ru') assert.match(p.textContent, /^Официальный сервер Figma MCP/)
      else assert.equal(p.textContent, different)
      assert.equal(other.textContent, different, 'A server description with a real hyphen stays untouched')
      assert.equal(custom.textContent, lang === 'ru' ? 'Работа с AC - BC через Hermes' : 'Use AC - BC through Hermes')
    }
    dispose()
    await flush()
    assert.equal(p.textContent, original)
    assert.equal(other.textContent, different)
    assert.equal(custom.textContent, 'Use AC — BC through Hermes')
  })
}
