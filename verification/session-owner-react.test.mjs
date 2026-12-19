import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const require = createRequire(join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))
const { JSDOM } = require('jsdom')
const { createElement: h, version } = require('react')
const { createRoot } = require('react-dom/client')
const { flushSync } = require('react-dom')
const atom = value => ({ get: () => value, listen: () => () => {} })
const source = name => readFileSync(new URL('../source/' + name + '.js', import.meta.url), 'utf8')
  .replace(/^import[^\n]*\n/gm, '').replace(/export function /g, 'function ')
const recents = source('sidebar-recents')
const committed = new Function('version', recents.slice(recents.indexOf('function committedFiber'),
  recents.indexOf('function nativeDraftWorkspaceAction')) + ';return committedFiber')(version)
const { readFocusedSession, sessionAncestors } = new Function('committedFiber', source('sidebar-session-state') +
  ';return { readFocusedSession, sessionAncestors }')(committed)
const turn = source('turn-control')
const queueKeys = new Function('formFor', 'committedFiber', 'sessionAncestors',
  turn.slice(turn.indexOf('function queueKeys('), turn.indexOf('async function pause(')) +
  ';return queueKeys')(surface => surface.querySelector('form'), committed, sessionAncestors)

test('a stable host node resolves its latest committed parent, session, tab and folder', async () => {
  const dom = new JSDOM('<main></main>')
  globalThis.window = dom.window
  const root = dom.window.document
  const tree = createRoot(root.querySelector('main'))
  try {
    for (const kind of ['primary', 'tile']) {
      const anchor = kind === 'tile' ? 'session-tile:saved' : 'workspace'
      const surface = h('div', { 'data-chat-surface': '', 'data-session-anchor': anchor },
        h('form', { 'data-slot': 'composer-root' }))
      const dot = h('span', { className: 'rounded-full' })
      const Parent = props => h('section', { 'data-version': props.number }, surface)
      const Tab = () => h('div', { className: 'pane-tab-content' }, dot)
      let same
      for (let number = 0; number < 6; number++) {
        const profile = 'p' + number, cwd = '/dir' + number, runtimeId = 'r' + number
        const value = { kind, $runtimeId: atom(runtimeId), $storedId: atom('saved'),
          $cwd: atom(cwd), $messagesEmpty: atom(false) }
        flushSync(() => tree.render(h('article', { 'data-tree-group': 'group' },
          h(Parent, { number, value, sessionId: runtimeId, queueSessionKey: 'root' + number, modelOptionsOwnerConnectionId: 'local', modelOptionsProfile: profile }),
          h('div', { role: 'tab', 'data-tree-tab': anchor },
            h(Tab, { storedSessionId: 'saved', session: { id: 'saved', profile } })))))
        const state = { focusedStoredSessionId: atom('saved'), focusedSessionId: atom(runtimeId),
          focusedSessionOwner: atom({ connectionId: 'local', profile }) }
        const result = readFocusedSession({ state, root })
        same ??= result.surface
        assert.equal(result.surface, same)
        assert.deepEqual([...queueKeys({ surface: same, storedId: 'saved', runtimeId })],
          ['saved', runtimeId, 'root' + number])
        assert.deepEqual([result.runtimeId, result.owner.profile, result.session.profile, result.cwd],
          [runtimeId, profile, profile, cwd])
        state.focusedSessionId = atom('other')
        assert.equal(readFocusedSession({ state, root }), null)
      }
    }
  } finally {
    tree.unmount()
    await new Promise(resolve => setImmediate(resolve))
    dom.window.close()
    delete globalThis.window
  }
})
