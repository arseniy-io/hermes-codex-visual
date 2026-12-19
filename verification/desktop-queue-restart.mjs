// Run from the project root with node verification/desktop-queue-restart.mjs.
// Only the verified TypeScript sources below are read from Desktop. Apply the
// reviewed patch in memory for the old build, or test the exact installed fix.
// All submissions end in a local recorder, never IPC.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const root = process.env.LOCALAPPDATA
assert.ok(root && path.isAbsolute(root), 'Missing LOCALAPPDATA')
const desktop = path.join(root, 'hermes/hermes-agent/apps/desktop/src')
const files = [
  ['store/composer-queue.ts', '7fabb0dd8d76bee10f3b35aa99c010a074cade8b35cc59e62188764ceb1caa2c'],
  [
    'app/chat/composer/hooks/use-composer-queue.ts',
    '5f46bf8e28a1e0cefa66f9af23df8296d18d60c76a96ad5ea8c3edc975d297f1',
  ],
  [
    'app/session/hooks/use-background-queue-drain.ts',
    '73cdd311d7d972b241411aa2b71ca287c72102488b18f80a748f6981954b4943',
  ],
  ['lib/use-session-slice.ts', '98ce5ab9469825f044d79e563e04aee10a336d12f9c58551971ff7bfcbe14119'],
]
const digest = (input) => createHash('sha256').update(input).digest('hex')
const fixedHash = 'fbf6c76cd6303adb9d466f10eee06dc40d3efc4628136b25b4dcd8ef99c4959b'
const sources = new Map()
for (const [name, hash] of files) {
  const raw = fs.readFileSync(path.join(desktop, name))
  const actual = digest(raw)
  if (name !== 'store/composer-queue.ts' || actual !== fixedHash) {
    assert.equal(actual, hash, 'Unexpected Desktop source ' + name)
  }
  sources.set(path.basename(name, '.ts'), raw.toString('utf8'))
}

// Single file, exact line positions, no fuzzy matching or filesystem output.
function applyQueuePatch(source) {
  const patch = fs
    .readFileSync(new URL('./desktop-queue-restart.patch', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n')
  assert.equal(
    digest(patch),
    '4c53ed7e871f933eb88f7a9ece340b63da421e1bc8953382acf3e269330f7df6',
    'Unexpected queue patch',
  )
  const [from, to, ...lines] = patch.trimEnd().split('\n')
  assert.equal(from, '--- a/apps/desktop/src/store/composer-queue.ts')
  assert.equal(to, '+++ b/apps/desktop/src/store/composer-queue.ts')
  if (digest(source) === fixedHash) return source
  const original = source.split('\n'),
    output = []
  let cursor = 0
  for (let n = 0; n < lines.length;) {
    const header = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(lines[n++])
    assert.ok(header, 'Invalid patch header')
    const [, oldStart, oldLength, newStart, newLength] = header.map(Number)
    assert.ok(oldStart > cursor, 'Overlapping hunks')
    output.push(...original.slice(cursor, oldStart - 1))
    cursor = oldStart - 1
    assert.equal(output.length, newStart - 1)
    while (n < lines.length && !lines[n].startsWith('@@ ')) {
      const line = lines[n++],
        text = line.slice(1)
      assert.ok([' ', '-', '+'].includes(line[0]))
      if (line[0] !== '+') assert.equal(original[cursor++], text, 'Queue context changed')
      if (line[0] !== '-') output.push(text)
    }
    assert.equal(cursor, oldStart - 1 + oldLength)
    assert.equal(output.length, newStart - 1 + newLength)
  }
  const fixed = [...output, ...original.slice(cursor)].join('\n')
  assert.equal(digest(fixed), fixedHash, 'Unexpected patched queue')
  return fixed
}
sources.set('composer-queue', applyQueuePatch(sources.get('composer-queue')))
const local = createRequire(import.meta.url)
const req = createRequire(
  path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'),
)
const { transformSync } = local('esbuild')
const { JSDOM } = req('jsdom')
const React = req('react')
const { act } = React
const { createRoot } = req('react-dom/client')
const { atom } = req('nanostores')
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const storageKey = 'hermes.desktop.composerQueue.v1'
const turns = () => new Promise((resolve) => setImmediate(resolve))
const ts = new Map()
for (const [name, text] of sources) {
  ts.set(name, transformSync(text, { loader: 'ts', format: 'cjs', target: 'es2022' }).code)
}
// Mount the real queue and both drain hooks against synthetic session state.
// A reload recreates the window, React tree, stores and effects from storage.
const setup = (snapshot = {}) => {
  const dom = new JSDOM('<div id="view"></div>', { url: 'https://localhost/', pretendToBeVisual: true })
  const w = dom.window
  globalThis.window = w
  globalThis.document = w.document
  for (const [k, v] of Object.entries(snapshot)) w.localStorage.setItem(k, v)
  const events = []
  const t = { composer: {} }
  const session = {
    $sessionsLoading: atom(false),
    $sessions: atom([]),
    $sessionsLoadError: atom(null),
    $sessionProfilesTruncated: atom({}),
    idsShareLineage: (a, b) => a === b,
    $connection: atom(null),
  }
  const composer = {
    draftHasTerminalChips: () => false,
    isFreshDraftScope: () => false,
    revokeAttachmentPreviewUrls() {},
    revokeDiscardedAttachmentPreviews() {},
  }
  const deps = {
    '@hermes/shared': { randomUuid: () => crypto.randomUUID(), SLASH_COMMAND_RE: /^\/[a-z]/ },
    nanostores: req('nanostores'),
    '@nanostores/react': req('@nanostores/react'),
    react: React,
    '@/i18n': { useI18n: () => ({ t }) },
    './composer': composer,
    '@/store/composer': composer,
    './session': session,
    '@/store/session': session,
    './connection-wire': { connectionWire: () => null },
    './session-states': { knownOwnerForSession: () => null },
    '@/store/session-states': { $workingSessionIds: atom(new Set()) },
    '@/store/composer-input-history': { resetBrowseState() {} },
    '@/store/notifications': { notify: (n) => events.push({ notice: n.id }) },
    '../scope': { useComposerScope: () => ({ attachments: {} }) },
  }
  function evaluate(name) {
    const module = { exports: {} }
    new Function('module', 'require', 'window', ts.get(name))(module, (id) => deps[id] || {}, w)
    return module.exports
  }
  const q = (deps['@/store/composer-queue'] = evaluate('composer-queue'))
  deps['@/lib/use-session-slice'] = evaluate('use-session-slice')
  const { useComposerQueue } = evaluate('use-composer-queue')
  const { useBackgroundQueueDrain } = evaluate('use-background-queue-drain')
  const root = createRoot(w.document.getElementById('view'))
  const submit = (text, opts) => {
    events.push({ text, id: opts.submission_id, runtime: opts.sessionId, stored: opts.storedSessionId })
    return true
  }
  const edit = { current: null },
    draft = { current: '' }
  let controls
  function Front({ runtime, stored, busy }) {
    controls = useComposerQueue({
      activeQueueSessionKey: stored || runtime,
      queueSessionKey: stored,
      sessionId: runtime,
      busy,
      attachments: [],
      onSubmit: submit,
      queueEditRef: edit,
      draftRef: draft,
      clearDraft() {},
      focusInput() {},
      loadIntoComposer() {},
    })
    return null
  }
  function Back({ runtime, stored }) {
    useBackgroundQueueDrain({
      enabled: true,
      runtimeIdByStoredSessionIdRef: { current: new Map([[stored || runtime, runtime]]) },
      selectedStoredSessionId: 'another',
      submitText: submit,
    })
    return null
  }
  const tick = async (fn) => {
    await act(async () => {
      await fn()
      await turns()
    })
    await act(async () => {
      await turns()
    })
  }
  return {
    q,
    w,
    events,
    controls: () => controls,
    tick,
    render: (runtime, stored, busy = false, background = false) =>
      tick(() => root.render(React.createElement(background ? Back : Front, { runtime, stored, busy }))),
    close: async () => {
      try {
        const snapshot = { ...w.localStorage }
        await tick(() => root.unmount())
        return snapshot
      } finally {
        w.close()
        delete globalThis.window
        delete globalThis.document
      }
    },
  }
}
function enqueue(q, key, id = 'one') {
  q.enqueueQueuedPrompt(key, { text: 'synthetic ' + id, id, attachments: [] })
}
async function run(kind) {
  let app = setup()
  let key = kind === 'rekey' ? 'runtime-a' : 'stored'
  try {
    enqueue(app.q, key)
    await app.render('runtime-a', key === 'stored' ? key : null, true)
    assert.equal(app.events.length, 0)
    await app.tick(() => assert.equal(app.q.parkQueuedPrompts(key), true))
    assert.equal(app.q.isQueueParked(key), true)
    if (kind === 'stable') await app.render('runtime-b', 'stored')
    else if (kind === 'rekey') {
      key = 'runtime-b'
      await app.render('runtime-b', null)
      assert.equal(app.q.getQueuedPrompts('runtime-a').length, 0)
    } else if (kind === 'stored-migration') {
      await app.tick(() => assert.equal(app.q.migrateQueuedPrompts(key, 'root'), true))
      key = 'root'
      await app.render('runtime-b', key)
    } else {
      const snapshot = await app.close()
      app = setup(snapshot)
      assert.equal(app.q.getQueuedPrompts(key)[0].id, 'one')
      await app.render('runtime-b', key, false, kind === 'reload-background')
    }
    assert.deepEqual(app.events, [])
    assert.equal(app.q.getQueuedPrompts(key)[0].id, 'one')
    assert.equal(app.q.isQueueParked(key), true)
    if (kind === 'manual') {
      await app.tick(() => app.controls().drainNextQueued())
      assert.deepEqual(
        app.events.map((e) => e.id),
        ['one'],
      )
      assert.equal(app.q.getQueuedPrompts(key).length, 0)
      assert.equal(app.q.isQueueParked(key), false)
      const snapshot = await app.close()
      app = setup(snapshot)
      await app.render('runtime-c', key)
      assert.deepEqual(app.events, [])
    }
  } finally {
    await app.close()
  }
}
for (const kind of [
  'stable',
  'rekey',
  'stored-migration',
  'reload-foreground',
  'reload-background',
  'manual',
]) {
  test('restart ' + kind, () => run(kind))
}

async function safety(kind) {
  let app = setup()
  const key = 'mine'
  const stored = (q, key) => q.getQueuedPrompts(key).map((e) => e.id)
  function quota(on) {
    if (on)
      Object.defineProperty(app.w.Storage.prototype, 'setItem', {
        value() {
          throw new app.w.DOMException('Quota', 'QuotaExceededError')
        },
        configurable: true,
      })
  }
  try {
    if (kind === 'no-queue') {
      assert.equal(app.q.parkQueuedPrompts(key), false)
      assert.equal(app.q.isQueueParked(key), false)
    } else if (kind === 'memory-only') {
      quota(true)
      enqueue(app.q, key)
      assert.equal(app.q.parkQueuedPrompts(key), true)
      assert.equal(app.q.isQueueParked(key), true)
      assert.equal(app.w.localStorage.getItem(storageKey), null)
      await app.render('r', key)
      assert.deepEqual(app.events, [])
    } else if (kind === 'quota-with-old') {
      enqueue(app.q, key)
      const original = app.w.localStorage.getItem(storageKey)
      quota(true)
      assert.equal(app.q.parkQueuedPrompts(key), false)
      assert.equal(app.w.localStorage.getItem(storageKey), original)
      assert.equal(app.q.isQueueParked(key), true)
    } else if (kind === 'unreadable') {
      enqueue(app.q, key)
      const before = app.w.localStorage.getItem(storageKey)
      const getter = Object.getOwnPropertyDescriptor(app.w.Storage.prototype, 'getItem')
      Object.defineProperty(app.w.Storage.prototype, 'getItem', { configurable: true, value() { throw Error('unreadable') } })
      assert.equal(app.q.parkQueuedPrompts(key), false)
      assert.equal(app.q.isQueueParked(key), true)
      Object.defineProperty(app.w.Storage.prototype, 'getItem', getter)
      assert.equal(app.w.localStorage.getItem(storageKey), before)
    } else if (kind === 'duplicate-migration' || kind === 'stale-receipt' || kind === 'after-release') {
      enqueue(app.q, key)
      const snapshot = app.q.getQueuedPrompts(key)
      assert.equal(app.q.parkQueuedPrompts(key), true)
      if (kind === 'duplicate-migration') {
        app.q.enqueueQueuedPrompt('source', { id: 'one', text: 'updated', attachments: [] })
        app.q.migrateQueuedPrompts(key, 'source')
        app.q.migrateQueuedPrompts('source', key)
        assert.equal(app.q.getQueuedPrompts(key)[0].text, 'updated')
      } else if (kind === 'after-release') {
        const held = app.q.getQueuedPrompts(key)
        app.q.unparkQueuedPrompts(key)
        app.q.writeSessionQueue(key, held)
      } else {
        app.q.writeSessionQueue(key, snapshot)
      }
      app = setup(await app.close())
      assert.deepEqual(stored(app.q, key), ['one'])
      assert.equal(app.q.isQueueParked(key), kind !== 'after-release')
      await app.render('r', key, false, true)
      assert.deepEqual(app.events.map(e => e.id), kind === 'after-release' ? ['one'] : [])
    } else if (kind === 'frozen') {
      app.q.enqueueQueuedPrompt(key, {
        id: 'one',
        text: '@terminal:abc',
        attachments: [],
        frozenTransport: 'FROZEN_PAYLOAD',
      })
      app.q.parkQueuedPrompts(key)
      const raw = app.w.localStorage.getItem(storageKey)
      assert.equal(raw.includes('FROZEN_PAYLOAD'), false)
      assert.equal(app.q.getFrozenQueuedTransport('one'), 'FROZEN_PAYLOAD')
    } else if (kind === 'client-and-server') {
      const server = {
        id: 'server',
        text: 'already queued',
        serverStatus: 'queued',
        serverControls: ['steer'],
        queuedAt: 4,
        attachments: [],
      }
      app.q.writeSessionQueue(key, [server])
      enqueue(app.q, key)
      enqueue(app.q, 'neighbor', 'different')
      assert.equal(app.q.parkQueuedPrompts(key), true)
      const original = app.w.localStorage.getItem(storageKey)
      assert.equal(app.q.parkQueuedPrompts(key), true)
      assert.equal(original, app.w.localStorage.getItem(storageKey))
      const serialized = JSON.parse(original)
      assert.deepEqual(serialized[key][0], server)
      assert.equal(serialized.neighbor[0].parkedByUser, undefined)
      app = setup(await app.close())
      await app.render('r', key)
      assert.deepEqual(app.events, [])
      assert.equal(app.q.isQueueParked('neighbor'), false)
      await app.tick(() => app.controls().drainNextQueued())
      assert.deepEqual(stored(app.q, key), ['server'])
      assert.deepEqual(
        app.events.map((e) => e.id),
        ['one'],
      )
      assert.deepEqual(stored(app.q, 'neighbor'), ['different'])
    } else if (kind === 'user-release' || kind === 'new-intent') {
      enqueue(app.q, key)
      app.q.parkQueuedPrompts(key)
      if (kind === 'new-intent') enqueue(app.q, key, 'second')
      else app.q.unparkQueuedPrompts(key)
      app = setup(await app.close())
      assert.equal(app.q.isQueueParked(key), false)
      await app.render('runtime', key)
      assert.deepEqual(
        app.events.map((e) => e.id),
        ['one'],
      )
      if (kind === 'new-intent') {
        assert.deepEqual(stored(app.q, key), ['second'])
        await app.render('runtime', key, true)
        await app.render('runtime', key, false)
        assert.deepEqual(
          app.events.map((e) => e.id),
          ['one', 'second'],
        )
      }
    } else if (kind === 'drop-last') {
      enqueue(app.q, key)
      app.q.parkQueuedPrompts(key)
      app.q.removeQueuedPrompt(key, 'one')
      assert.equal(app.q.isQueueParked(key), false)
      assert.equal(app.w.localStorage.getItem(storageKey), null)
      enqueue(app.q, key, 'different')
      await app.render('r', key)
      assert.deepEqual(
        app.events.map((e) => e.id),
        ['different'],
      )
    } else if (kind === 'rekey-reload') {
      enqueue(app.q, key)
      app.q.parkQueuedPrompts(key)
      app.q.migrateQueuedPrompts(key, 'new')
      app = setup(await app.close())
      assert.equal(app.q.isQueueParked(key), false)
      await app.render('runtime', 'new')
      assert.equal(app.q.isQueueParked('new'), true)
      assert.deepEqual(app.events, [])
    } else if (kind === 'cross-window') {
      enqueue(app.q, key)
      app.q.parkQueuedPrompts(key)
      const raw = app.w.localStorage.getItem(storageKey)
      app = setup(await app.close())
      app.q.clearQueuedPrompts(key)
      app.w.localStorage.setItem(storageKey, raw)
      app.w.dispatchEvent(new app.w.StorageEvent('storage', { key: storageKey, newValue: raw }))
      await app.render('runtime', key)
      assert.equal(app.q.isQueueParked(key), true)
      assert.deepEqual(app.events, [])
    } else if (kind === 'edited-attachment') {
      app.q.enqueueQueuedPrompt(key, {
        id: 'one',
        text: 'wait',
        attachments: [{ id: 'one', kind: 'file', refText: '@file:one', label: 'one' }],
      })
      app.q.parkQueuedPrompts(key)
      app.q.updateQueuedPromptText(key, 'one', 'revised')
      app = setup(await app.close())
      await app.render('runtime', key)
      assert.equal(app.q.isQueueParked(key), true)
      assert.deepEqual(app.events, [])
      const e = app.q.getQueuedPrompts(key)[0]
      assert.equal(e.text, 'revised')
      assert.equal(e.attachments[0].refText, '@file:one')
    } else if (kind === 'no-stop-background') {
      enqueue(app.q, key)
      app = setup(await app.close())
      await app.render('runtime', key, false, true)
      assert.deepEqual(
        app.events.map((e) => e.id),
        ['one'],
      )
    } else throw Error(kind)
  } finally {
    await app.close()
  }
}
for (const kind of [
  'no-queue',
  'memory-only',
  'quota-with-old',
  'unreadable',
  'duplicate-migration',
  'stale-receipt',
  'after-release',
  'frozen',
  'client-and-server',
  'user-release',
  'new-intent',
  'drop-last',
  'rekey-reload',
  'cross-window',
  'edited-attachment',
  'no-stop-background',
]) {
  test('queue ' + kind, () => safety(kind))
}
