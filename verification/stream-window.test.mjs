import test from 'node:test'
import assert from 'node:assert/strict'
import { streamWindowHistory, withStreamWindow } from './chat-stream-performance.spec-helper.mjs'

const sample = time => ({ time, hwnd: 91, pid: 72, foreground: 91, fgPid: 72, shown: true,
  minimized: false, cloaked: 0, visible: 25, bounds: [0, 0, 1200, 840] })

test('admission needs three consecutive foreground samples', () => {
  const history = streamWindowHistory(91, 72)
  assert.equal(history.read({ ...sample(1), foreground: 33 }, 1), false)
  assert.equal(history.read(sample(101), 101), false)
  assert.equal(history.read(sample(301), 301), false)
  assert.equal(history.read(sample(501), 501), true)
  assert.equal(history.check(550), true)
  assert.throws(() => history.check(1400))
})

for (const [field, value] of Object.entries({ minimized: true, foreground: 3, hwnd: 8, pid: 2, fgPid: 8,
  visible: 24, shown: false, cloaked: 1, bounds: [1, 0, 1200, 840], time: 100 })) {
  test('a transient invalid ' + field + ' cannot disappear between actions', () => {
    const history = streamWindowHistory(91, 72)
    for (const t of [100, 300, 500]) history.read(sample(t), t)
    assert.throws(() => history.read({ ...sample(700), [field]: value }, 700))
    assert.throws(() => history.read(sample(900), 900))
  })
}
test('gaps, stale records and future data are rejected', () => {
  for (const [ts, now] of [[1200, 1200], [300, 1600], [400, 200]]) {
    const history = streamWindowHistory(91, 72)
    history.read(sample(100), 100)
    assert.throws(() => history.read(sample(ts), now))
  }
})

test('the first click is guarded even if the renderer thinks it has focus', async () => {
  const app = { evaluate: async (_fn, arg) => {
    if (arg === undefined) return 20
    throw Error('missing target')
  } }
  await assert.rejects(() => withStreamWindow({ app, page: { url: () => 'file:///local' },
    evidence: import.meta.dirname, evidenceVersion: 'never-created' }, () => assert.fail()), /missing target/)
})
