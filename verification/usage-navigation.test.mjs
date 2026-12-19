import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'

const { JSDOM } = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))('jsdom')
const tick = () => new Promise(resolve => setImmediate(resolve))
const html = '<div data-overlay-surface><nav data-tour="overlay-nav"><div><button data-tour="nav-sessions">Sessions</button></div></nav></div>'
const usage = '#/settings?tab=plugins&plugin=hermes-codex-visual%3Ausage'

test('Usage survives a replaced settings panel, rebinds on another mount and detaches on unload', async t => {
  const bundle = await build({
    entryPoints: ['source/usage-nav.js'], bundle: true, write: false, format: 'iife',
    globalName: 'nav', external: ['@hermes/plugin-sdk'],
  })
  const { window } = new JSDOM('<html lang="ru"><body><main>' + html + '</main></body></html>', {
    url: 'https://example.invalid/' + usage, runScripts: 'outside-only',
  })
  t.after(() => window.close())
  const { document } = window
  const clicks = []
  window.require = name => {
    assert.equal(name, '@hermes/plugin-sdk')
    return { host: { navigate: target => clicks.push(target) }, pluginSettingsHref: key => key }
  }
  window.eval(bundle.outputFiles[0].text)
  const cleanup = []
  window.nav.registerUsageNavigation({
    onDispose: fn => cleanup.push(fn),
    addEventListener(target, name, fn) {
      target.addEventListener(name, fn)
      cleanup.push(() => target.removeEventListener(name, fn))
    },
  }, ':root')
  const buttons = () => document.querySelectorAll('[data-hcv-usage-nav]')
  await tick()
  assert.equal(buttons().length, 1)
  document.querySelector('main').innerHTML = html
  await tick()
  assert.equal(buttons().length, 1)
  assert.equal(buttons()[0].textContent, 'Использование')
  assert.equal(buttons()[0].getAttribute('aria-current'), 'page')
  buttons()[0].click()
  assert.deepEqual(clicks, ['hermes-codex-visual:usage'])
  document.querySelector('main').remove()
  await tick()
  assert.equal(buttons().length, 0)
  document.body.innerHTML = '<section><main>' + html + '</main></section>'
  await tick()
  document.documentElement.lang = 'en'
  await tick()
  assert.equal(buttons().length, 1)
  assert.equal(buttons()[0].textContent, 'Usage')
  cleanup.reverse().forEach(fn => fn())
  assert.equal(buttons().length, 0)
  document.body.innerHTML = html
  await tick()
  assert.equal(buttons().length, 0)
  assert.ok(!document.documentElement.hasAttribute('data-hcv-usage-active'))
})
