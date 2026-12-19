import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import * as proposalData from '../source/review-proposal-data.js'

const require = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))
const { JSDOM } = require('jsdom')
const source = fs.readFileSync(new URL('../source/review-proposals.js', import.meta.url), 'utf8')
  .replace(/^import[^\n]*\n/gm, '').replace('export function registerReviewProposals', 'function registerReviewProposals')
const skills = "Pending skills writes (1):\n  a1b2c3d4  patch 'hello'\n\nApply: /skills approve <id>   Reject: /skills reject <id>\nReview full diff: /skills diff <id>"

function fixture() {
  const dom = new JSDOM(`<html lang="en" data-test="yes"><body><div id="pane">
    <article data-chat-surface data-composer-target="main">
      <div data-slot="aui_system-message-root" data-role="system">
        <b class="font-mono">/skills</b><div class="whitespace-pre-wrap"></div>
      </div><p>Streaming</p>
    </article></div></body></html>`, { runScripts: 'outside-only' })
  const w = dom.window, d = w.document
  const pane = d.getElementById('pane'), row = d.querySelector('[data-role="system"]')
  const output = row.querySelector('.whitespace-pre-wrap')
  output.textContent = skills
  const atom = value => ({ get: () => value, listen: () => () => {} })
  const calls = [], stops = [], frames = new Map()
  let id = 0
  const socket = { request: async (...args) => { calls.push(args); return {} } }
  Object.assign(w, proposalData, { host: { state: { profile: atom('default'), connectionId: atom('local'),
    activeSessionId: atom('chat'), focusedSessionId: atom('chat') }, getGateway: () => socket },
    mountCSS() {}, codexReference: {}, codexMask: () => '',
    requestAnimationFrame: callback => { frames.set(++id, callback); return id },
    cancelAnimationFrame: frame => frames.delete(frame) })
  w.eval(source + '\nwindow.register = registerReviewProposals')
  w.register({ onDispose: stop => stops.push(stop) }, '[data-test="yes"]')
  const flush = async () => {
    for (let pass = 0; pass < 6; pass++) {
      await new Promise(resolve => setImmediate(resolve))
      if (!frames.size) return pass
      const callbacks = [...frames.values()]
      frames.clear()
      callbacks.forEach(callback => callback())
    }
    assert.fail('Proposal rendering did not settle')
  }
  return { pane, row, output, d, flush, calls, part: name => row.querySelector('[data-hcv-proposal-part="' + name + '"]'),
    close() { stops.forEach(stop => stop()); w.close() } }
}

for (const attribute of ['hidden', 'data-pane-hidden']) {
  test(`a proposal follows ${attribute} without a focus event or a full chat scan`, async () => {
    const f = fixture()
    try {
      f.pane.setAttribute(attribute, '')
      await f.flush()
      assert.equal(f.part('inspect').disabled, true)
      assert.equal(f.part('reject').hidden, true)
      let searches = 0
      for (const root of [f.d.body, f.pane, f.row.parentElement]) {
        const query = root.querySelectorAll
        root.querySelectorAll = function (...args) { searches++; return query.apply(this, args) }
      }
      f.pane.removeAttribute(attribute)
      await f.flush()
      assert.equal(f.part('inspect').disabled, false)
      assert.equal(f.part('reject').hidden, false)
      assert.equal(f.part('accept').hidden, true)
      f.pane.setAttribute(attribute, '')
      await f.flush()
      assert.equal(f.part('inspect').disabled, true)
      assert.equal(searches, 0)
      assert.deepEqual(f.calls, [])
    } finally { f.close() }
  })
}

test('removing the native output retires the proposal and restoring it creates one fresh card', async () => {
  const f = fixture()
  try {
    await f.flush()
    const old = f.part('card')
    assert(old)
    f.output.replaceChildren()
    await f.flush()
    assert.equal(old.isConnected, false)
    assert.equal(f.row.hasAttribute('data-hcv-review-notice'), false)
    f.output.textContent = skills
    await f.flush()
    assert.equal(f.row.querySelectorAll('[data-hcv-proposals]').length, 1)
    f.output.remove()
    await f.flush()
    assert.equal(f.part('card'), null)
    assert.deepEqual(f.calls, [])
  } finally { f.close() }
})

test('unrelated streaming and card details do not schedule another pass', async () => {
  const f = fixture()
  try {
    await f.flush()
    const original = f.part('card')
    f.d.querySelector('p').firstChild.data += ' more'
    f.part('status').textContent = 'Opening'
    f.part('inspect').hidden = true
    assert.equal(await f.flush(), 0)
    assert.equal(f.part('card'), original)
    f.pane.remove()
    await f.flush()
    assert.equal(f.part('card'), null)
  } finally { f.close() }
})
