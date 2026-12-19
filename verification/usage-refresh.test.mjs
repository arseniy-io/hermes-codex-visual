import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const appRequire = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))
const { JSDOM } = appRequire('jsdom')
const React = appRequire('react')
const { createRoot } = appRequire('react-dom/client')
const bundled = await build({
  entryPoints: [fileURLToPath(new URL('../source/usage-page.js', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['react', '@hermes/plugin-sdk'],
})

async function setup(t) {
  const { window } = new JSDOM('<main></main>', { pretendToBeVisual: true })
  const { document } = window
  const globals = { window, document, MutationObserver: window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true }
  const old = Object.getOwnPropertyDescriptors(globalThis)
  Object.assign(globalThis, globals)
  const root = createRoot(document.querySelector('main'))
  t.after(async () => {
    await React.act(async () => root.unmount())
    window.close()
    for (const key of Object.keys(globals)) {
      if (old[key]) Object.defineProperty(globalThis, key, old[key])
      else delete globalThis[key]
    }
  })
  let profile = 'first', page, tick
  const state = { connectionId: { get: () => 'local' }, profile: { get: () => profile } }
  const sdk = { host: { state }, useValue: atom => atom.get(), DropdownMenu: ({ children }) => children,
    DropdownMenuTrigger: ({ children }) => children, DropdownMenuContent: () => null, DropdownMenuItem: () => null }
  const compiled = { exports: {} }
  new Function('module', 'exports', 'require', 'setInterval', 'clearInterval', bundled.outputFiles[0].text)(
    compiled, compiled.exports, name => name === '@hermes/plugin-sdk' ? sdk : appRequire(name),
    (fn, delay) => { assert.equal(delay, 30000); tick = fn; return 1 }, () => { tick = null })
  const calls = []
  compiled.exports.registerUsagePage({
    registerSettingsPage: spec => { page = spec },
    rest: (url, options) => new Promise((resolve, reject) => calls.push({ url, options, resolve, reject })),
  })
  await React.act(async () => root.render(page.render()))
  return { document, calls, tick: () => tick(), changeProfile: async next => {
    profile = next
    await React.act(async () => root.render(page.render()))
  } }
}

test('the 30s refresh gives slow requests their full timeout, but a profile change wins immediately', async t => {
  const { document, calls, tick, changeProfile } = await setup(t)
  assert.equal(calls[0].url, '/overview')
  await React.act(async () => tick())
  assert.equal(calls.length, 1)
  await React.act(async () => calls[0].resolve({ scope: 'a', resets: [{ id: '1', title: 'First reset' }] }))
  assert.match(document.body.textContent, /First reset/)
  await React.act(async () => tick())
  await React.act(async () => tick())
  assert.equal(calls.length, 2)
  await changeProfile('second')
  assert.equal(calls.length, 3)
  assert.doesNotMatch(document.body.textContent, /First reset/)
  await React.act(async () => calls[2].resolve({ scope: 'b', resets: [{ id: '2', title: 'Second reset' }] }))
  await React.act(async () => calls[1].resolve({ scope: 'a', resets: [{ id: '1', title: 'First reset' }] }))
  assert.match(document.body.textContent, /Second reset/)
  assert.doesNotMatch(document.body.textContent, /First reset/)
})

for (const late of [false, true]) test('an uncertain reset stays blocked across tabs only for the matching profile, account and credit' +
  (late ? ' after a late response' : ''), async t => {
  const { document, calls, tick, changeProfile } = await setup(t)
  const credits = [{ id: 'one', title: 'First reset' }, { id: 'two', title: 'Second reset' }]
  const overview = async scope => {
    const request = calls.at(-1)
    assert.equal(request.url, '/overview')
    await React.act(async () => request.resolve({ scope, resets: credits, assistant_available: true,
      assistant_enabled: true, assistant_pending: { id: 'proposal', credit_id: 'one' } }))
  }
  const click = selector => React.act(async () => document.querySelector(selector).click())
  const check = blocked => {
    const buttons = document.querySelectorAll('[data-u-kind="resets"] button')
    assert.equal(buttons.length, 2)
    assert.equal(buttons[0].disabled, blocked)
    assert.equal(buttons[1].disabled, false)
    assert.equal(document.querySelector('[data-u-kind="pending"] button').disabled, blocked)
    assert.equal(document.body.textContent.includes('The result is unknown'), blocked)
  }
  await overview('a')
  check(false)
  await click('[data-u-kind="resets"] button')
  assert.equal(calls.at(-1).url, '/reset/prepare')
  assert.equal(calls.at(-1).options.body.credit_id, 'one')
  await React.act(async () => calls.at(-1).resolve({ scope: 'a', credit: credits[0], nonce: 'fixture' }))
  await click('dialog [data-u-button="primary"]')
  const confirmation = calls.at(-1)
  assert.equal(confirmation.url, '/reset/confirm')
  if (late) {
    await changeProfile('second')
    await overview('a')
  }
  await React.act(async () => confirmation.reject(new Error('timeout')))
  if (late) {
    check(false)
    await changeProfile('first')
    await overview('a')
  }
  check(true)
  const overviewCalls = () => calls.filter(call => call.url === '/overview').length
  const before = overviewCalls()
  await click('[data-u-tab]:last-child')
  assert.equal(document.querySelector('[data-u-overview]'), null)
  await click('[data-u-tab]:first-child')
  assert.equal(overviewCalls(), before)
  check(true)
  await changeProfile('second')
  assert.doesNotMatch(document.body.textContent, /First reset|The result is unknown/)
  await overview('a')
  check(false)
  await changeProfile('first')
  await overview('a')
  check(true)
  await React.act(async () => tick())
  await overview('b')
  check(false)
  await React.act(async () => tick())
  await overview('a')
  check(true)
  assert.equal(calls.filter(call => call.url === '/reset/confirm').length, 1)
})
