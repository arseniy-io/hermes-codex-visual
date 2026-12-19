import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createTurnControl, turnControlKey } from '../source/turn-control-state.js'
import { createTurnStopHistory, captureStopAttempt, stoppedPromptRow, stoppedPromptFromHistory } from '../source/turn-stop-history.js'
import { nativeBubbleStop } from '../source/turn-control-native.js'
import { composerRoot as formSelector, composerCompletionDrawer, composerQueuedEdit, composerStopButton,
  composerChatSurface as surfaceSelector, surfaceForComposer as surfaceFor, composerForSurface as formFor, composerAwaitingInput, composerVoiceStartGroup }
  from '../source/composer-native.js'
const require = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))
const { JSDOM } = require('jsdom')
const code = fs.readFileSync(new URL('../source/turn-control.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*? from '[^'\n]+'\r?\n/gm, '').replace('export function registerTurnControl', 'function registerTurnControl')

function fixture(conflict = false, showStop = true, attached = false, waiting = false, reload = {}) {
  const dom = new JSDOM('<html lang="ru" data-hermes-theme="codex"><body><div data-chat-surface data-composer-target="main" data-session-anchor="workspace">' +
    '<div data-slot="aui_user-message-root"><button type="button" id="bubble">Native bubble action</button></div>' +
    '<form data-slot="composer-root"><button type="submit" id="composer"><span class="size-2.5 bg-current"></span></button></form></div></body></html>',
    { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://localhost/' })
  const w = dom.window, notices = [], calls = [], dispose = []
  const atom = value => {
    const listeners = new Set()
    return {
      get: () => value,
      set(next) { value = next; for (const listener of listeners) listener(next) },
      listen(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    }
  }
  const state = { focusedSessionId: atom('runtime'), focusedStoredSessionId: atom('stored'),
    focusedSessionOwner: atom({ connectionId: 'local', profile: 'default' }), busyBySession: atom({ runtime: true }) }
  const native = conflict || attached ? { view: { $runtimeId: atom('runtime'), $storedId: atom('stored'), $busy: atom(true) },
    nativeOwner: conflict ? { connectionId: 'different', profile: 'other' } : state.focusedSessionOwner.get() } : null
  const surface = w.document.querySelector('[data-chat-surface]')
  Object.assign(w, { host: { state, notify: value => notices.push(value), requestProfile: (...args) => {
    calls.push(args)
    return { root_runtime_id: 'runtime', root_stored_id: 'stored', checkpoint_id: 'checkpoint',
      state: args[1] === 'session.interrupt' ? 'stopped' : args[1] === 'session.continue_tree' ? 'resumed' : 'idle' }
  } },
    mountCSS() {}, chatStyles: {}, createTurnControl, turnControlKey, nativeBubbleStop, createTurnStopHistory, captureStopAttempt, stoppedPromptRow, stoppedPromptFromHistory,
    formSelector, composerCompletionDrawer, composerQueuedEdit, composerStopButton, surfaceSelector, surfaceFor, formFor, composerAwaitingInput, composerVoiceStartGroup,
    nativeSessionView: node => node === surface ? native : null,
    committedFiber: node => waiting && node?.matches('form') ? { dependencies: { firstContext: {
      memoizedValue: { target: 'main', attachments: {}, $messages: atom([]), $awaitingInput: atom(true) },
    } } } : { memoizedProps: { showStop, showRestore: !showStop, touch: false,
      messageId: 'native', fullText: 'Goal', onCancel() {} } } })
  const events = new Map()
  const ctx = { storage: reload.storage ?? { get: () => null, set() {} }, onEvent(name, fn) { events.set(name, fn) }, onDispose: fn => dispose.push(fn),
    addEventListener(target, type, callback, options) { target.addEventListener(type, callback, options);
      dispose.push(() => target.removeEventListener(type, callback, options)) } }
  w.queueTest = reload.module ?? { Oi: () => [], Mi: () => { throw new Error('Unexpected queue park') } }
  // Replace only the byte-pinned native import. The Desktop smoke uses
  // the real exported park function and a genuine local-only queue entry.
  w.eval(code.replace(/const asset = durable[\s\S]*?const store = await import.*?\n/,
    'const store = await window.queueTest\n') + ';window.register=registerTurnControl')
  w.sessionAncestors = node => { const fiber = w.committedFiber(node); return fiber ? [fiber] : [] }
  w.register(ctx, '[data-hermes-theme="codex"]')
  return { w, events, notices, calls, view: native?.view, close() { dispose.forEach(fn => fn()); w.close() } }
}

test('recognized composer and bubble Stop with unproved owner cannot fall through to legacy cancel', () => {
  for (const conflict of [false, true]) {
    const f = fixture(conflict)
    try {
      let legacy = 0
      for (const id of ['composer', 'bubble']) {
        const button = f.w.document.getElementById(id)
        button.addEventListener('click', () => legacy++)
        assert.equal(button.dispatchEvent(new f.w.MouseEvent('click', { bubbles: true, cancelable: true })), false)
      }
      assert.equal(legacy, 0)
      assert.equal(f.calls.length, 0)
      assert.equal(f.notices.length, 2)
    } finally { f.close() }
  }
})

test('a native restore action remains under its own handler', () => {
  const f = fixture(false, false)
  try {
    let native = 0
    const button = f.w.document.getElementById('bubble')
    button.addEventListener('click', () => native++)
    button.dispatchEvent(new f.w.MouseEvent('click', { bubbles: true, cancelable: true }))
    assert.equal(native, 1)
    assert.equal(f.notices.length, 0)
    assert.equal(f.calls.length, 0)
  } finally { f.close() }
})

test('a submit event with an unproved Stop owner cannot invoke native cancel', () => {
  for (const conflict of [false, true]) {
    const f = fixture(conflict)
    try {
      let legacy = 0
      const form = f.w.document.querySelector('form')
      form.addEventListener('submit', () => legacy++)
      assert.equal(form.dispatchEvent(new f.w.SubmitEvent('submit', {
        bubbles: true, cancelable: true, submitter: f.w.document.getElementById('composer'),
      })), false)
      assert.equal(legacy, 0)
      assert.equal(f.calls.length, 0)
      assert.equal(f.notices.length, 1)
    } finally { f.close() }
  }
})

test('Escape leaves completion, queue editing and IME to the composer', async () => {
  const f = fixture(false, true, true)
  try {
    const form = f.w.document.querySelector('form')
    let handled = 0
    form.addEventListener('keydown', () => handled++)
    const surface = f.w.document.createElement('div')
    surface.dataset.slot = 'composer-surface'
    form.append(surface)
    const escape = options => form.dispatchEvent(new f.w.KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true, ...options,
    }))
    surface.innerHTML = '<div data-slot="composer-completion-drawer" role="listbox"></div>'
    assert.equal(escape(), true)
    surface.innerHTML = '<div class="bg-accent/18"><div><button></button><button></button></div></div>'
    assert.equal(escape(), true)
    surface.replaceChildren()
    assert.equal(escape({ isComposing: true }), true)
    assert.equal(handled, 3)
    assert.equal(escape(), false)
    // The pinned Desktop queue bridge must resolve before the interrupt.
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.calls.filter(call => call[1] === 'session.interrupt').length, 1)
  } finally { f.close() }
})

test('Pause and Resume use the primary slot in the owning floating composer', async () => {
  const f = fixture(false, true, true)
  try {
    const doc = f.w.document
    const surface = doc.querySelector('[data-chat-surface]')
    surface.dataset.composerSurfaceId = 'owner'
    const portal = doc.createElement('div')
    portal.dataset.floatingComposerTarget = 'main'
    portal.dataset.composerOwner = 'owner'
    const form = surface.querySelector('form')
    portal.append(form)
    doc.body.append(portal)
    // Let the mount check finish so its idle result cannot race with the click.
    const paint = () => new Promise(resolve => f.w.requestAnimationFrame(resolve))
    await paint()
    const stop = doc.getElementById('composer')
    const controls = doc.createElement('div')
    controls.className = '[grid-area:controls]'
    controls.append(stop)
    const composer = doc.createElement('div')
    composer.dataset.slot = 'composer-surface'
    composer.append(controls)
    form.append(composer)
    // The same selector also covers a portal that moves into this row after mounting.
    f.w.document.documentElement.lang = 'en'
    f.w.document.documentElement.lang = 'ru'
    await paint()
    const action = controls.querySelector('[data-hcv-turn-composer-action="pause"]')
    assert.equal(action.getAttribute('aria-label'), 'Приостановить')
    assert.equal(action.querySelector('svg').getAttribute('viewBox'), '0 0 20 20')
    assert.equal(action.querySelector('path').getAttribute('d'), 'M4.5 5.75C4.5 5.05964 5.05964 4.5 5.75 4.5H14.25C14.9404 4.5 15.5 5.05964 15.5 5.75V14.25C15.5 14.9404 14.9404 15.5 14.25 15.5H5.75C5.05964 15.5 4.5 14.9404 4.5 14.25V5.75Z')
    assert.equal(action.previousElementSibling, stop)
    assert(stop.hasAttribute('data-hcv-turn-native-stop'))
    action.click()
    await paint()
    assert.equal(f.calls.filter(call => call[1] === 'session.interrupt').length, 1)
    assert.equal(f.calls.find(call => call[1] === 'session.interrupt')[2].session_id, 'runtime')
    const panel = form.querySelector('[data-hcv-turn-control-panel]')
    assert.equal(surface.dataset.hcvTurnControl, 'stopped')
    assert.equal(panel.hidden, true)
    assert.equal(panel.querySelector('[role="status"]').textContent, '')
    assert.equal(panel.querySelector('button').hidden, true)
    const voice = doc.createElement('span')
    voice.innerHTML = '<button type="button"><svg class="tabler-icon-wave-sine"></svg></button>'
    stop.replaceWith(voice)
    await paint()
    assert.equal(action.previousElementSibling, voice)
    assert.equal(action.getAttribute('aria-label'), 'Возобновить')
    const start = { session_id: 'runtime', connectionId: 'local', profile: 'default' }
    f.events.get('message.start')({ ...start, replayed: true })
    await paint()
    assert.equal(surface.dataset.hcvTurnControl, 'stopped')
    assert(action.isConnected)
    assert.equal(action.getAttribute('aria-label'), 'Возобновить')
    assert.equal(action.querySelector('path').getAttribute('d'), 'M6 14.7227V5.27693C6 4.29057 7.08894 3.6928 7.9211 4.22235L15.3428 8.94526C16.1147 9.43645 16.1147 10.5632 15.3428 11.0544L7.92109 15.7773C7.08894 16.3069 6 15.7091 6 14.7227Z')
    assert(!stop.hasAttribute('data-hcv-turn-native-stop'))
    action.click()
    await paint()
    assert.equal(f.calls.filter(call => call[1] === 'session.continue_tree').length, 1)
    assert.equal(action.isConnected, false)
  } finally { f.close() }
})

test('a second pause survives the native Stop button lingering after its receipt', async () => {
  const f = fixture(false, true, true)
  try {
    const doc = f.w.document
    const paint = () => new Promise(resolve => f.w.requestAnimationFrame(resolve))
    const form = doc.querySelector('form')
    const surface = form.closest('[data-chat-surface]')
    const stop = doc.getElementById('composer')
    const controls = doc.createElement('div')
    controls.className = '[grid-area:controls]'
    controls.dataset.slot = 'composer-surface'
    controls.append(stop)
    form.append(controls)
    const voice = doc.createElement('span')
    voice.innerHTML = '<button type="button"><svg class="tabler-icon-wave-sine"></svg></button>'
    const start = () => f.events.get('message.start')({ session_id: 'runtime', connectionId: 'local', profile: 'default' })
    await paint()
    for (let turn = 1; turn <= 2; turn++) {
      start()
      voice.replaceWith(stop)
      await paint()
      controls.querySelector('[data-hcv-turn-composer-action="pause"]').click()
      await paint()
      assert.equal(f.calls.filter(([, method]) => method === 'session.interrupt').length, turn)
      assert.equal(surface.dataset.hcvTurnControl, 'stopped')
      stop.replaceWith(voice)
      await paint()
      assert(controls.querySelector('[data-hcv-turn-composer-action="resume"]'))
    }
    // Without a fresh start event, the native transition back to running
    // still invalidates the last checkpoint once that same turn was idle.
    voice.replaceWith(stop)
    await paint()
    assert.equal(surface.dataset.hcvTurnControl, 'idle')
  } finally { f.close() }
})

test('Escape does not stop a turn that is waiting for the user', async () => {
  const f = fixture(false, true, true, true)
  try {
    const form = f.w.document.querySelector('form')
    assert.equal(form.dispatchEvent(new f.w.KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true,
    })), true)
    await Promise.resolve()
    assert.equal(f.calls.filter(call => call[1] === 'session.interrupt').length, 0)
  } finally { f.close() }
})

test('streamed text and busy map snapshots leave composer controls alone', async () => {
  const f = fixture(false, true, true)
  try {
    const { document: doc, host } = f.w
    const paint = () => new Promise(resolve => f.w.requestAnimationFrame(resolve))
    const form = doc.querySelector('form')
    const stop = doc.getElementById('composer')
    const controls = doc.createElement('div')
    controls.className = '[grid-area:controls]'
    controls.append(stop)
    form.append(controls)
    const thread = doc.createElement('div')
    thread.dataset.slot = 'aui_thread-content'
    form.before(thread)
    await paint()
    await paint()
    const action = controls.querySelector('[data-hcv-turn-composer-action="pause"]')
    assert(action)

    let surfaceScans = 0, textScans = 0
    const findAll = doc.querySelectorAll.bind(doc)
    doc.querySelectorAll = selector => {
      if (selector === surfaceSelector) surfaceScans++
      return findAll(selector)
    }
    const paragraph = doc.createElement('p')
    paragraph.textContent = 'New text'
    const find = paragraph.querySelector.bind(paragraph)
    paragraph.querySelector = selector => { textScans++; return find(selector) }
    const writes = []
    const observer = new f.w.MutationObserver(records => writes.push(...records))
    observer.observe(action, { attributes: true })
    host.state.busyBySession.set({ runtime: true, elsewhere: true })
    thread.append(paragraph)
    await paint()
    assert.equal(surfaceScans, 0)
    assert.equal(textScans, 0)

    // A real native controls update can require discovery without changing the action.
    controls.append(doc.createElement('button'))
    await paint()
    assert(surfaceScans > 0)
    assert.equal(writes.length, 0)
    stop.disabled = true
    await paint()
    assert.equal(action.isConnected, false)
    stop.disabled = false
    await paint()
    assert.equal(action.previousElementSibling, stop)
    f.view.$runtimeId.set('new-owner')
    await paint()
    assert(f.calls.some(([, method, params]) => method === 'session.tree_status' && params.session_id === 'new-owner'))
    assert.equal(action.isConnected, false, 'A runtime change replaces the action bound to the old owner')
    observer.disconnect()
  } finally { f.close() }
})

test('a new turn supersedes a pending initial status even before the first receipt', async () => {
  const f = fixture(false, true, true)
  try {
    const paint = () => new Promise(resolve => f.w.requestAnimationFrame(resolve))
    const request = f.w.host.requestProfile
    let late
    f.w.host.requestProfile = (...args) => args[1] === 'session.tree_status'
      ? new Promise(resolve => { late = resolve }) : request(...args)
    await paint()
    f.events.get('message.start')({ session_id: 'runtime', connectionId: 'local', profile: 'default' })
    await paint()
    late({ root_runtime_id: 'runtime', root_stored_id: 'stored', state: 'stopped', checkpoint_id: 'old' })
    await paint()
    await paint()
    assert.equal(f.w.document.querySelector('[data-chat-surface]').dataset.hcvTurnControl, 'idle')
    f.w.document.querySelector('[data-hcv-turn-composer-action="pause"]').click()
    await paint()
    assert.equal(f.calls.filter(([, method]) => method === 'session.interrupt').length, 1)
  } finally { f.close() }
})

test('a fresh start for this runtime clears a stopped turn, replay and neighbors do not', async () => {
  const f = fixture(false, true, true)
  try {
    const paint = () => new Promise(resolve => f.w.requestAnimationFrame(resolve))
    await paint()
    const button = f.w.document.getElementById('composer')
    const surface = button.closest('[data-chat-surface]')
    button.click()
    button.remove()
    await paint()
    const start = f.events.get('message.start')
    const event = { session_id: 'runtime', connectionId: 'local', profile: 'default' }
    for (const change of [{ replayed: true }, { session_id: 'other' }, { profile: 'other' }]) {
      start({ ...event, ...change })
      await paint()
      assert.equal(surface.dataset.hcvTurnControl, 'stopped')
    }
    start(event)
    await paint()
    assert.equal(surface.dataset.hcvTurnControl, 'idle')
  } finally { f.close() }
})

test('native queue parking precedes interrupt for click and Escape in a normal and floating composer', async () => {
  for (const portal of [false, true]) for (const escape of [false, true]) for (const server of [false, true]) {
    const f = fixture(false, true, true)
    try {
      const w = f.w
      const surface = w.document.querySelector('[data-chat-surface]')
      const form = surface.querySelector('form')
      if (portal) {
        surface.dataset.composerSurfaceId = 'owner'
        const host = w.document.createElement('div')
        host.dataset.floatingComposerTarget = 'main'
        host.dataset.composerOwner = 'owner'
        host.append(form)
        w.document.body.append(host)
      }
      const queue = { stored: [{ id: 'preserve', ...(server ? { serverStatus: 'queued' } : {}) }],
        neighbor: [{ id: 'different' }] }
      // A quota failure can leave the queue available only in the live atom.
      if (!escape) w.localStorage.setItem('hermes.desktop.composerQueue.v1', JSON.stringify(queue))
      const order = []
      const request = w.host.requestProfile
      w.host.requestProfile = (...args) => { if (args[1] === 'session.interrupt') order.push('stop'); return request(...args) }
      w.queueTest = { Oi: key => queue[key] || [], Mi: key => { order.push(key); return true } }
      if (escape) form.dispatchEvent(new w.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }))
      else w.document.getElementById('composer').click()
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(order, server ? ['stop'] : ['stored', 'stop'])
      assert.deepEqual(f.notices.map(n => n.id), server ? [] : ['hcv-turn-volatile-queue'])
      assert.equal(w.localStorage.getItem('hermes.desktop.composerQueue.v1'), escape ? null : JSON.stringify(queue))
    } finally { f.close() }
  }
})

test('a late native queue import cannot park or interrupt the next turn in the same chat', async () => {
  for (const change of ['prompt', 'clock', 'clock without prompt', 'assistant progress']) {
    const f = fixture(false, true, true)
    try {
      let start = 1000
      const messages = change === 'clock without prompt' ? [] : [{ role: 'user', id: 'user-first' }]
      f.view.$turnStartedAt = { get: () => start }
      f.view.$messages = { get: () => messages }
      let ready
      f.w.queueTest = new Promise(resolve => { ready = resolve })
      const parked = []
      f.w.document.getElementById('composer').click()
      if (change.startsWith('clock')) start = 2000
      else if (change === 'prompt') messages.push({ role: 'user', id: 'user-second' })
      else messages.push({ role: 'assistant', id: 'answer' })
      ready({ Oi: key => key === 'stored' ? [{ id: 'pending' }] : [], Mi: key => parked.push(key) })
      await new Promise(resolve => setImmediate(resolve))
      const sameTurn = change === 'assistant progress'
      assert.deepEqual(parked, sameTurn ? ['stored'] : [], change)
      assert.equal(f.calls.filter(([, method]) => method === 'session.interrupt').length, sameTurn ? 1 : 0, change)
      assert.equal(f.notices.length, 1, change)
      assert.equal(f.notices[0].id, sameTurn ? 'hcv-turn-volatile-queue' : 'hcv-turn-control', change)
    } finally { f.close() }
  }
})

test('restoring local pauses holds only their entries and releases native listeners', async () => {
  const values = new Map()
  const storage = { get: key => values.get(key), set: (key, value) => values.set(key, value), remove: key => values.delete(key) }
  const watches = new Set()
  const watch = { listen: fn => { watches.add(fn); return () => watches.delete(fn) } }
  const queued = { stored: [{ id: 'one', text: 'private text' }], other: [{ id: 'two' }] }
  let parks = {}
  const reload = { storage, module: { Mi: key => (parks[key] = true), Oi: key => queued[key] ?? [], wi: watch,
    Ci: { ...watch, get: () => parks } } }
  let f = fixture(false, true, true, false, reload)
  try {
    f.w.document.getElementById('composer').click()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(parks, { stored: true })
    assert.deepEqual(JSON.parse(JSON.stringify(values.get('turn-held-local-v1'))), [['stored', ['one']]])
  } finally { f.close() }
  assert.equal(watches.size, 0)
  for (const change of ['same', 'moved', 'manual', 'new', 'server', 'absent']) {
    values.set('turn-held-local-v1', [['stored', ['one']]])
    queued.stored = change === 'absent' ? [] : change === 'server' ? [{ id: 'one', serverStatus: 'queued' }]
      : change === 'new' ? [{ id: 'one' }, { id: 'new' }] : [{ id: 'one' }]
    parks = {}
    f = fixture(false, true, true, false, reload)
    try {
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(parks, ['same', 'moved', 'manual'].includes(change) ? { stored: true } : {}, change)
      if (change === 'moved' || change === 'manual') {
        parks = {}
        for (const fn of watches) fn()
        if (change === 'moved') { queued.root = queued.stored; queued.stored = []; parks.root = true }
        for (const fn of watches) fn()
        await new Promise(resolve => setImmediate(resolve))
      }
      const wanted = change === 'same' ? [['stored', ['one']]] : change === 'moved' ? [['root', ['one']]] : null
      assert.deepEqual(JSON.parse(JSON.stringify(values.get('turn-held-local-v1') ?? null)), wanted, change)
      assert.equal(f.calls.filter(([, method]) => method === 'session.interrupt').length, 0)
    } finally { f.close() }
    assert.equal(watches.size, 0)
  }
})

test('durable Desktop owns pause on restart and must confirm it before interrupt', async () => {
  for (const result of ['parked', 'refused', 'unmarked']) {
    const f = fixture(false, true, true)
    try {
      const entry = { id: 'local' }
      const script = f.w.document.createElement('script')
      script.type = 'module'
      script.src = './assets/index-CLq3AQVv.js'
      f.w.document.head.append(script)
      f.w.queueTest = { Oi: key => key === 'stored' ? [entry] : [], Mi: () => {
        if (result === 'parked') entry.parkedByUser = true
        return result !== 'refused'
      } }
      f.w.document.getElementById('composer').click()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(f.calls.filter(call => call[1] === 'session.interrupt').length, result === 'parked' ? 1 : 0)
      assert.deepEqual(f.notices.map(n => n.id), result === 'parked' ? [] : ['hcv-turn-control'])
    } finally { f.close() }
  }
})
