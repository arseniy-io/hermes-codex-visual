import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attachChatStreamFollow } from '../source/chat-stream-follow.js'

function events() {
  const handlers = new Map()
  return {
    addEventListener(type, handler) { handlers.set(type, handler) },
    removeEventListener(type, handler) { if (handlers.get(type) === handler) handlers.delete(type) },
    emit(type, fields) { handlers.get(type)?.({ type, isTrusted: true, ...fields }) },
    handlers,
  }
}

function atom(value) {
  const listeners = new Set()
  return {
    get: () => value,
    listen(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    set(next) {
      if (next === value) return
      value = next
      for (const listener of listeners) listener(next)
    },
    listeners,
  }
}

function selection(start, end = start, collapsed = false) {
  return { isCollapsed: collapsed, anchorNode: start, focusNode: end, rangeCount: 1,
    getRangeAt() { return { collapsed, startContainer: start, endContainer: end } } }
}

function fixture({ initialLayout = true, initiallySelected = false } = {}) {
  const frames = new Map()
  const timers = new Map()
  const observed = new Set()
  let resize
  let id = 0
  let top = 4141
  let height = 4890
  let readsAllowed = true
  const counts = { geometry: 0, contentQueries: 0, streamingQueries: 0, requestedFrames: 0, selectionReads: 0 }
  function read(value) {
    assert.equal(readsAllowed, true, 'startup tried to read viewport geometry')
    counts.geometry++
    return value
  }
  const writes = []
  const transcript = {
    dataset: { slot: 'aui_thread-content' },
    streaming: true,
    querySelector(selector) {
      assert.equal(selector, '[data-message-streaming="true"]')
      counts.streamingQueries++
      return this.streaming ? {} : null
    },
  }
  const doc = {
    ...events(),
    selection: initiallySelected ? selection(transcript) : null,
    getSelection() { counts.selectionReads++; return this.selection },
    defaultView: {
      ResizeObserver: class {
        constructor(callback) { resize = callback }
        observe(target) { observed.add(target) }
        disconnect() { observed.clear() }
      },
      requestAnimationFrame(fn) { counts.requestedFrames++; frames.set(++id, fn); return id },
      cancelAnimationFrame(key) { frames.delete(key) },
      setTimeout(fn) { timers.set(++id, fn); return id },
      clearTimeout(key) { timers.delete(key) },
    },
  }
  const viewport = {
    ...events(),
    ownerDocument: doc,
    isConnected: true,
    hidden: false,
    editing: false,
    dataset: { following: 'true' },
    get clientHeight() { return read(749) },
    get scrollHeight() { return read(height) },
    get scrollTop() { return read(top) },
    set scrollTop(value) { top = value; writes.push(value) },
    closest() { return this.hidden ? {} : null },
    hasAttribute(name) { return name === 'data-editing' && this.editing },
    contains(node) { return node === transcript },
    content: transcript,
    get firstElementChild() { return this.leading || this.content },
    querySelector(selector) {
      assert.equal(selector, ':scope > [data-slot="aui_thread-content"]')
      counts.contentQueries++
      return this.content
    },
  }
  const busy = atom(false)
  const sessionId = atom('stored-chat')
  const follow = attachChatStreamFollow(viewport, { $busy: busy, $storedId: sessionId })
  if (initialLayout) resize()
  return {
    viewport, doc, transcript, busy, sessionId, follow, writes, frames, timers, observed, counts,
    nativeMetrics(maxHeight, position) { height = maxHeight; top = position },
    startWithoutReadingGeometry() {
      readsAllowed = false
      try {
        busy.set(true)
      } finally {
        readsAllowed = true
      }
    },
    resize: () => resize?.(),
    paint() {
      const queued = [...frames.values()]
      frames.clear()
      for (const fn of queued) fn()
    },
    expire() { for (const fn of [...timers.values()]) fn() },
  }
}

test('starts following from confirmed idle layout without reading geometry at busy start', () => {
  const f = fixture()
  f.startWithoutReadingGeometry()
  assert.equal(f.observed.size, 0, 'idle observation stops while Hermes streams')
  f.busy.set(false)
  f.transcript.streaming = false
  f.nativeMetrics(6077, 5205.5)
  f.resize()
  f.paint()
  assert.deepEqual(f.writes, [5328])
})

test('starts following from the last passive scroll at the physical bottom', () => {
  const f = fixture({ initialLayout: false })
  f.viewport.emit('scroll')
  f.startWithoutReadingGeometry()
  f.busy.set(false)
  f.transcript.streaming = false
  f.nativeMetrics(6077, 5205.5)
  f.paint()
  assert.deepEqual(f.writes, [5328])
})

test('editor caret navigation leaves the idle bottom evidence intact', () => {
  const f = fixture()
  f.doc.emit('keydown', { key: 'Home', target: {} })
  f.startWithoutReadingGeometry()
  f.busy.set(false)
  f.transcript.streaming = false
  f.nativeMetrics(6077, 5205.5)
  f.paint()
  assert.deepEqual(f.writes, [5328])
})

test('an upward gesture invalidates a cached bottom before native scroll is delivered', () => {
  const f = fixture()
  f.viewport.emit('wheel', { deltaY: -120, deltaX: 0 })
  f.startWithoutReadingGeometry()
  f.nativeMetrics(5955, 4000)
  f.busy.set(false)
  f.transcript.streaming = false
  f.nativeMetrics(6077, 4000)
  f.paint()
  assert.deepEqual(f.writes, [])
})

test('rejoins the bottom when the finalized tail regrows after a native clamp', () => {
  const f = fixture()
  f.busy.set(true)
  f.nativeMetrics(5955, 5205.5)
  f.busy.set(false)
  f.paint()
  assert.deepEqual(f.writes, [], 'native still owns the live stream')
  f.transcript.streaming = false
  f.nativeMetrics(6077, 5205.5)
  f.viewport.dataset.following = 'false'
  f.resize()
  f.paint()
  assert.deepEqual(f.writes, [5328])

  // React can remount the tail again and return to the same final height.
  f.nativeMetrics(6077, 5205.5)
  f.follow.refresh()
  assert.equal(f.frames.size, 1, 'a same-height remount must still check a clamped position')
  f.paint()
  assert.deepEqual(f.writes, [5328, 5328])
  f.expire()
  f.nativeMetrics(6199, 5328)
  f.resize()
  f.paint()
  assert.deepEqual(f.writes, [5328, 5328], 'late idle layout cannot keep following after the deadline')
  f.follow.dispose()
  assert.equal(f.observed.size, 0)
  assert.equal(f.viewport.handlers.size, 0)
  assert.equal(f.doc.handlers.size, 0)
})

test('starts watching the replacement content and cancels pending work on disposal', () => {
  const f = fixture()
  f.busy.set(true)
  f.busy.set(false)
  f.viewport.content = { ...f.transcript, streaming: false }
  f.follow.refresh()
  assert.deepEqual([...f.observed], [f.viewport, f.viewport.content])
  assert.equal(f.frames.size, 1)
  f.follow.dispose()
  assert.equal(f.busy.listeners.size, 0)
  assert.equal(f.sessionId.listeners.size, 0)
  assert.equal(f.frames.size, 0)
  assert.equal(f.timers.size, 0)
  assert.equal(f.observed.size, 0)
})

test('ordinary refreshes locate the direct native content without searching through the transcript', () => {
  const f = fixture()
  const before = f.counts.contentQueries
  for (let i = 0; i < 4; i++) f.follow.refresh()
  assert.equal(f.counts.contentQueries - before, 0)
  f.viewport.leading = { dataset: {}, get nextElementSibling() { return f.viewport.content } }
  f.viewport.content = { ...f.transcript }
  f.follow.refresh()
  assert.deepEqual([...f.observed], [f.viewport, f.viewport.content])
  f.viewport.content = null
  f.follow.refresh()
  assert.equal(f.observed.size, 0)
  f.follow.dispose()
})

test('four settled resizes at the physical bottom read each position only once', () => {
  const f = fixture()
  f.busy.set(true)
  f.transcript.streaming = false
  f.busy.set(false)
  f.paint()
  const before = { ...f.counts }
  for (let i = 0; i < 4; i++) { f.resize(); f.paint() }
  assert.deepEqual({
    geometry: f.counts.geometry - before.geometry,
    streamingQueries: f.counts.streamingQueries - before.streamingQueries,
    requestedFrames: f.counts.requestedFrames - before.requestedFrames,
    writes: f.writes,
  }, { geometry: 12, streamingQueries: 0, requestedFrames: 0, writes: [] })
  f.follow.dispose()
})

test('a normal editor caret permits following without touching the browser selection on submit', () => {
  const f = fixture()
  const editor = {}
  f.doc.selection = selection(editor, editor, true)
  f.doc.emit('selectionchange')
  const before = f.counts.selectionReads
  f.startWithoutReadingGeometry()
  assert.equal(f.counts.selectionReads - before, 0)
  f.transcript.streaming = false
  f.busy.set(false)
  f.nativeMetrics(6077, 5205.5)
  f.paint()
  assert.deepEqual(f.writes, [5328])
  f.follow.dispose()
})

test('a transcript selection already present on attach keeps the reading position after the selection clears', () => {
  const f = fixture({ initiallySelected: true })
  f.startWithoutReadingGeometry()
  f.doc.selection = null
  f.doc.emit('selectionchange')
  f.transcript.streaming = false
  f.busy.set(false)
  f.nativeMetrics(6077, 5205.5)
  f.resize()
  f.paint()
  assert.deepEqual(f.writes, [])
  f.follow.dispose()
})

test('a new selection during a reply preserves intent even if released before completion', () => {
  const f = fixture()
  f.startWithoutReadingGeometry()
  f.doc.selection = selection(f.transcript)
  f.doc.emit('selectionchange')
  f.doc.selection = null
  f.doc.emit('selectionchange')
  f.transcript.streaming = false
  f.busy.set(false)
  f.nativeMetrics(6077, 5205.5)
  f.resize()
  f.paint()
  assert.deepEqual(f.writes, [])
  f.follow.dispose()
})

test('keeps the position of a reader who starts above the bottom', () => {
  const f = fixture()
  f.nativeMetrics(4890, 4000)
  f.viewport.emit('scroll')
  f.startWithoutReadingGeometry()
  f.busy.set(false)
  f.transcript.streaming = false
  f.nativeMetrics(6100, 4000)
  f.follow.refresh()
  f.paint()
  assert.equal(f.viewport.scrollTop, 4000)
  assert.deepEqual(f.writes, [])
})

for (const [description, leave] of [
  ['a wheel scroll up during the answer', f => f.viewport.emit('wheel', { deltaY: -120, deltaX: 0 })],
  ['a pointer press on the transcript or scrollbar', f => f.viewport.emit('pointerdown')],
  ['a PageUp shortcut before layout finishes', f => f.doc.emit('keydown', { key: 'PageUp' })],
  ['a change of the saved chat', f => f.sessionId.set('another-chat')],
  ['a hidden outgoing pane', f => { f.viewport.hidden = true }],
  ['a superseding navigation', f => f.follow.cancel()],
  ['a text selection in the visible transcript', f => {
    f.doc.selection = selection(f.transcript)
  }],
]) {
  test('preserves the position after ' + description, () => {
    const f = fixture()
    f.busy.set(true)
    f.busy.set(false)
    f.transcript.streaming = false
    leave(f)
    f.nativeMetrics(6077, 3000)
    f.resize()
    f.paint()
    assert.equal(f.viewport.scrollTop, 3000)
    assert.deepEqual(f.writes, [])
  })
}
