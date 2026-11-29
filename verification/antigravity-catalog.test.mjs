import assert from 'node:assert/strict'
import test from 'node:test'
import { antigravityCatalog, antigravityChoice, antigravityGroup, projectAntigravityProvider } from '../source/antigravity-catalog.js'
import { catalog } from './antigravity-menu.spec-helper.mjs'

const groupCatalog = antigravityCatalog(catalog)
const provider = { slug: 'antigravity-oauth', models: ['gemini-4-neon', 'claude-sonnet-5-5-low'],
  capabilities: { 'gemini-4-neon': { reasoning: true, fast: false } } }

function projection(options = {}) {
  return projectAntigravityProvider(provider, groupCatalog, { favorites: [], visible: [], ...options })
}

test('the account catalog retains all 27 real choices in nine rows', () => {
  assert.equal(groupCatalog.groups.length, 9)
  assert.equal(groupCatalog.groups.flatMap(group => group.choices).length, 27)
  assert.deepEqual(groupCatalog.byModel.get('gemini-4-neon').choices.map(choice => choice.effort),
    ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(groupCatalog.byModel.get('gemini-pro-orchestrator').choices.map(choice => choice.planner),
    ['Neon', 'Carbon', 'Argon'])
  assert.equal(groupCatalog.byModel.get('gpt-oss-120b-medium').kind, 'model')
  assert.deepEqual(groupCatalog.byModel.get('claude-sonnet-5-5').choices.map(choice => choice.id),
    ['claude-sonnet-5-5-low', 'claude-sonnet-5-5-medium', 'claude-sonnet-5-5-high'])
})

test('the native current row, an exact search and older favorite keys get real representatives', () => {
  const result = projection({ current: 'gemini-4-neon-xhigh', favorites: ['claude-sonnet-5-5-low'] })
  assert.ok(result.models.includes('claude-sonnet-5-5-low'))
  assert.ok(result.models.includes('gemini-4-neon-xhigh'))
  assert.ok(!result.models.includes('gemini-4-neon'))
  assert.deepEqual(result.capabilities['gemini-4-neon-xhigh'], { reasoning: true, fast: false })
  assert.deepEqual(provider.models, ['gemini-4-neon', 'claude-sonnet-5-5-low'])
  assert.ok(projection({ search: 'claude-sonnet-5-5-h' }).models.includes('claude-sonnet-5-5-high'))
  const searchHigh = projection({ current: 'gemini-4-neon-xhigh', search: 'high' })
  assert.deepEqual(searchHigh.models.filter(id => id.startsWith('gemini-4-neon')), ['gemini-4-neon-xhigh'])
})

test('a default row selects an actual catalog variant even when old aliases are saved', () => {
  const result = projection({ favorites: ['gemini-4-neon'], visible: ['gemini-4-neon'] })
  assert.ok(result.models.includes('gemini-4-neon-medium'))
  assert.ok(!result.models.includes('gemini-4-neon'))
})

test('the refreshed catalog can remove choices without inventing levels', () => {
  const reduced = antigravityCatalog(catalog.filter(row => !row.id.endsWith('-xhigh') && !row.id.includes('argon')))
  assert.deepEqual(reduced.byModel.get('gemini-4-neon').choices.map(choice => choice.effort), ['low', 'medium', 'high'])
  assert.deepEqual(reduced.byModel.get('gemini-pro-orchestrator').choices.map(choice => choice.planner), ['Neon', 'Carbon'])
  assert.equal(reduced.byModel.get('gemini-4-argon'), undefined)
  assert.equal(antigravityGroup(reduced, 'gemini-pro-orchestrator-argon').key, 'gemini-pro-orchestrator')
})

test('Gemini 4 reports the model variant selected, and Flash follows the effective legacy effort', () => {
  const neon = groupCatalog.byModel.get('gemini-4-neon')
  const flash = groupCatalog.byModel.get('gemini-3.8-flash')
  assert.equal(antigravityChoice(neon, 'gemini-4-neon-xhigh', 'low').effort, 'xhigh')
  assert.equal(antigravityChoice(neon, 'gemini-4-neon', 'low'), undefined)
  assert.equal(antigravityChoice(flash, 'gemini-3.8-flash-high', 'medium').id, 'gemini-3.8-flash-medium')
})
