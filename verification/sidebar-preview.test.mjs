import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { sessionRowOwner } from '../source/session-rename.js'

const require = createRequire(join(process.env.LOCALAPPDATA, 'hermes/hermes-agent/apps/desktop/package.json'))
const { JSDOM } = require('jsdom')
const source = name => readFileSync(new URL('../source/' + name + '.js', import.meta.url), 'utf8')
  .replace(/^import \{[^}]+\} from [^\n]+\n/gm, '').replace(/^export /gm, '')
const fixture = html => new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/' }).window

test('sidebar search and notifications follow locale changes on the mounted header', () => {
  const window = fixture('<main><div data-panel-header></div></main>')
  try {
    Object.assign(window, { codexIconStyle: () => ({}), sidebarHeaderEvent: 'sidebar-mounted' })
    window.eval(source('chrome') + '\nwindow.setup = attachSidebarHeader; window.copy = sidebarCopy')
    const group = window.document.querySelector('main')
    let lang = 'en'
    const header = window.setup(group, key => window.copy[lang][key])
    header.sync(group)
    const search = group.querySelector('[data-hcv-search-toggle]')
    const bell = group.querySelector('[data-hcv-notifications]')
    for (lang of ['en', 'ru', 'en']) {
      header.localize()
      const expected = lang === 'ru' ? ['Поиск чатов', 'Уведомления'] : ['Search chats', 'Notifications']
      assert.deepEqual([search.title, bell.title], expected)
      assert.deepEqual([search.getAttribute('aria-label'), bell.getAttribute('aria-label')], expected)
    }
    header.remove()
  } finally { window.close() }
})

function preview(session) {
  const window = fixture('<main><div class="row-hover">' +
    '<button data-slot="row-button"><span class="hover-marquee-inner">Chat</span></button>' +
    '<span data-hcv-preview-session="lineage"></span></div></main>')
  const content = window.document.querySelector('main')
  const row = content.firstElementChild
  row.getBoundingClientRect = () => ({ top: 10, bottom: 30, width: 100 })
  const requests = []
  const atom = value => ({ get: () => value, listen: () => () => {} })
  Object.assign(window, {
    committedFiber: button => button === row.firstElementChild && { memoizedProps: { session, onResume() {} } },
    sessionRowOwner, matchMedia: () => ({ matches: true }), positionSidebarPreview() {},
    host: { state: { connectionId: atom('local'), profile: atom('default') } },
    hermesDesktop: { api: async request => { requests.push(request); return { last_active: 100 } } },
    setTimeout: fn => fn(),
  })
  window.eval(source('sidebar-session-state') + '\n' + source('sidebar-chat-preview') +
    '\nwindow.attachPreview = attachChatPreview')
  const watcher = window.attachPreview(content)
  row.dispatchEvent(Object.assign(new window.Event('pointerover', { bubbles: true }), { pointerType: 'mouse' }))
  return { requests, card: window.document.querySelector('[data-hcv-chat-preview]'),
    close() { watcher.dispose(); window.close() } }
}

test('preview of a remote project chat uses the current row time and device even after compression', () => {
  const f = preview({ id: 'tip', _lineage_root_id: 'lineage', connection_id: 'remote', profile: 'research', last_active: 500 })
  try {
    assert.equal(f.card.hidden, false)
    assert.equal(f.card.querySelector('[data-hcv-chat-preview-computer]').hidden, true)
    assert.equal(f.card.querySelector('time').dateTime, new Date(500000).toISOString())
    assert.equal(f.requests.length, 0)
  } finally { f.close() }
})

test('missing preview time is requested for the row owner and current id', async () => {
  const f = preview({ id: 'tip', _lineage_root_id: 'lineage', connection_id: 'remote', profile: 'research' })
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.requests.length, 1)
    assert.equal(f.requests[0].connectionId, 'remote')
    assert.equal(f.requests[0].profile, 'research')
    assert.equal(f.requests[0].path, '/api/sessions/tip?profile=research')
    assert.equal(f.card.querySelector('time').dateTime, new Date(100000).toISOString())
  } finally { f.close() }
})

test('a late response does not update a row reused for a different chat', async () => {
  const session = { id: 'tip', connection_id: 'remote', profile: 'research' }
  const f = preview(session)
  try {
    assert.equal(f.requests.length, 1)
    session.id = 'other'
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.card.querySelector('time').hidden, true)
  } finally { f.close() }
})

test('a native row without an identifiable owner only shows the title', () => {
  const f = preview(null)
  try {
    assert.equal(f.card.hidden, false)
    assert.equal(f.requests.length, 0)
    assert.equal(f.card.querySelector('[data-hcv-chat-preview-computer]').hidden, true)
  } finally { f.close() }
})
