import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const appRequire = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/hermes-agent/apps/desktop/package.json'))
const { JSDOM } = appRequire('jsdom')
const React = appRequire('react')
const { createRoot } = appRequire('react-dom/client')
const atom = value => ({ get: () => value, listen: () => () => {} })
const focusState = { focusedStoredSessionId: atom('stored'), focusedSessionId: atom('runtime'),
  focusedSessionOwner: atom({ connectionId: 'local', profile: 'default' }) }
const bundled = await build({
  stdin: { contents: "export { useChatSources } from './summary-sources.js'; export { useFocusedWorkspace } from './workspace-focus.js'",
    resolveDir: fileURLToPath(new URL('../source/', import.meta.url)) },
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['react', '@hermes/plugin-sdk'],
})
const compiled = { exports: {} }
new Function('module', 'exports', 'require', bundled.outputFiles[0].text)(compiled, compiled.exports,
  name => name === '@hermes/plugin-sdk' ? { host: { state: focusState },
    useValue: store => React.useSyncExternalStore(store.listen, store.get) } : appRequire(name))
const { useChatSources, useFocusedWorkspace } = compiled.exports

function fixture() {
  const dom = new JSDOM('<body><section></section><section></section><main></main></body>', { url: 'https://example.invalid/' })
  const { window } = dom, { document } = window
  const [first, second, output] = document.body.children
  const frames = new Map()
  let nextFrame = 0
  const globals = { window, document, MutationObserver: window.MutationObserver, Element: window.Element,
    HTMLImageElement: window.HTMLImageElement, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: callback => { frames.set(++nextFrame, callback); return nextFrame },
    cancelAnimationFrame: id => frames.delete(id) }
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.assign(globalThis, globals)
  const root = createRoot(output)
  function List({ surface }) {
    const rows = useChatSources(surface, 'same-workspace', true)
    return React.createElement('ul', null, rows.map(row =>
      React.createElement('li', { key: row.key, 'data-url': row.meta, 'data-kind': row.kind }, row.name)))
  }
  function thread() {
    const body = document.createElement('article')
    body.dataset.slot = 'aui_thread-content'
    body.innerHTML = '<div class="aui-md"><p>Streaming text</p></div>'
    const markdown = body.firstElementChild, text = markdown.firstElementChild.firstChild
    function link(name, url) {
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.textContent = name
      markdown.append(anchor)
      return anchor
    }
    return { body, markdown, text, link }
  }
  return { document, first, second, thread,
    kinds: () => [...output.firstElementChild.children].map(node => node.dataset.kind),
    show: surface => React.act(() => root.render(React.createElement(List, { surface }))),
    render: element => React.act(() => root.render(element)),
    rows: () => [...output.firstElementChild.children].map(node => [node.textContent, node.dataset.url]),
    flush: () => React.act(async () => {
      await Promise.resolve()
      const pending = [...frames.values()]
      frames.clear()
      for (const frame of pending) frame()
    }),
    async close() {
      await React.act(() => root.unmount())
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else delete globalThis[key]
      }
      window.close()
    } }
}

function countQueries(...roots) {
  let calls = 0
  for (const root of roots) for (const key of ['querySelector', 'querySelectorAll']) {
    const original = root[key]
    root[key] = function(...args) { calls++; return original.apply(this, args) }
  }
  return () => calls
}

test('ordinary streamed text leaves the source search idle; real links can appear, change and disappear', async () => {
  const f = fixture()
  try {
    const thread = f.thread()
    f.first.append(thread.body)
    const url = 'https://example.invalid/guide'
    const anchor = thread.link('Guide', url)
    await f.show(f.first)
    await f.flush()
    assert.deepEqual(f.rows(), [['Guide', url]])
    const transcriptQueries = countQueries(thread.body)
    const documentQueries = countQueries(f.document, f.document.body, f.document.documentElement)
    thread.text.data += ' continues'
    thread.markdown.append(f.document.createElement('p'))
    f.second.append(f.document.createElement('aside'))
    await f.flush()
    assert.equal(transcriptQueries(), 0)
    assert.equal(documentQueries(), 0)
    assert.deepEqual(f.rows(), [['Guide', url]])

    const newer = thread.link('New', url + '/new')
    await f.flush()
    assert.deepEqual(f.rows(), [['New', url + '/new'], ['Guide', url]])
    anchor.firstChild.data = 'Renamed'
    await f.flush()
    assert.deepEqual(f.rows(), [['New', url + '/new'], ['Renamed', url]])
    anchor.href = url + '/renamed'
    await f.flush()
    assert.deepEqual(f.rows(), [['New', url + '/new'], ['Renamed', url + '/renamed']])
    newer.remove()
    await f.flush()
    assert.deepEqual(f.rows(), [['Renamed', url + '/renamed']])
  } finally { await f.close() }
})

test('a reused directive follows its new path and type even with the same label', async () => {
  const f = fixture()
  try {
    const thread = f.thread()
    const chip = f.document.createElement('button')
    Object.assign(chip.dataset, { slot: 'aui_directive-chip', ref: 'folder', directiveId: 'C:/a/app' })
    chip.textContent = 'app'
    thread.body.append(chip)
    f.first.append(thread.body)
    await f.show(f.first)
    await f.flush()
    assert.deepEqual(f.rows(), [['app', 'C:/a/app']])
    assert.deepEqual(f.kinds(), ['folder'])
    chip.dataset.directiveId = 'C:/b/app'
    await f.flush()
    assert.deepEqual(f.rows(), [['app', 'C:/b/app']])
    chip.dataset.ref = 'file'
    await f.flush()
    assert.deepEqual(f.kinds(), ['artifacts'])
    delete chip.dataset.ref
    await f.flush()
    assert.deepEqual(f.rows(), [])
  } finally { await f.close() }
})

test('late and replaced transcripts follow the active surface even if two surfaces share the same scope key', async () => {
  const f = fixture()
  try {
    await f.show(f.first)
    await f.flush()
    assert.deepEqual(f.rows(), [])
    const wrapper = f.document.createElement('div')
    const old = f.thread(), replacement = f.thread(), other = f.thread()
    const url = 'https://example.invalid/'
    old.link('Old', url + 'old')
    replacement.link('Replacement', url + 'replacement')
    other.link('Other pane', url + 'other')
    wrapper.append(old.body)
    f.first.append(wrapper)
    await f.flush()
    assert.deepEqual(f.rows(), [['Old', url + 'old']])
    wrapper.replaceWith(replacement.body)
    await f.flush()
    assert.deepEqual(f.rows(), [['Replacement', url + 'replacement']])
    f.second.append(other.body)
    await f.show(f.second)
    assert.deepEqual(f.rows(), [])
    await f.flush()
    assert.deepEqual(f.rows(), [['Other pane', url + 'other']])
    const searches = countQueries(other.body, old.body, replacement.body)
    old.link('Detached', url + 'detached')
    replacement.link('Inactive', url + 'inactive')
    await f.flush()
    assert.equal(searches(), 0)
    assert.deepEqual(f.rows(), [['Other pane', url + 'other']])
  } finally { await f.close() }
})

test('moving the same native chat between equal-sized panes republishes its pane, while streamed Markdown skips focus discovery', async () => {
  const f = fixture()
  const nativeMount = f.document.createElement('div')
  const nativeRoot = createRoot(nativeMount)
  try {
    f.document.body.dataset.treeGroup = 'tree'
    f.first.dataset.paneHost = 'left'
    f.second.dataset.paneHost = 'right'
    f.first.append(nativeMount)
    const view = { kind: 'primary', $storedId: focusState.focusedStoredSessionId, $runtimeId: focusState.focusedSessionId,
      $messagesEmpty: atom(false), $cwd: atom('/fixture') }
    const SessionView = React.createContext(null)
    function NativeChat() {
      React.useContext(SessionView)
      return React.createElement('article', { 'data-chat-surface': '', 'data-session-anchor': 'workspace' },
        React.createElement('div', { 'data-slot': 'aui_thread-content' }))
    }
    await React.act(() => nativeRoot.render(React.createElement(SessionView.Provider, { value: view }, React.createElement(NativeChat))))
    const surface = nativeMount.firstElementChild
    let focus
    function WatchFocus() { focus = useFocusedWorkspace(true); return null }
    await f.render(React.createElement(WatchFocus))
    await f.flush()
    assert.equal(focus?.pane, f.first)
    assert.equal(focus?.view, view)
    assert(surface.hasAttribute('data-hcv-summary-focused'))

    const prose = f.document.createElement('p')
    prose.innerHTML = '<strong>More words</strong>'
    const documentSearches = countQueries(f.document), proseSearches = countQueries(prose)
    surface.firstElementChild.append(prose)
    await f.flush()
    assert.equal(proseSearches(), 0)
    assert.equal(documentSearches(), 0)
    assert.deepEqual(f.first.getBoundingClientRect(), f.second.getBoundingClientRect())
    f.second.append(nativeMount)
    await f.flush()
    assert.equal(focus?.surface, surface)
    assert.equal(focus?.view, view)
    assert.equal(focus?.pane, f.second)
    assert(surface.hasAttribute('data-hcv-summary-focused'))
  } finally { await React.act(() => nativeRoot.unmount()); await f.close() }
})
