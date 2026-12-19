import test from 'node:test'
import assert from 'node:assert/strict'
import { codexModelName, compactEffort, effortMenuLabel, modelLabel, availableEffort, codexChoices, providerName } from '../source/model-speed-data.js'
import { isAntigravityProvider, kimiCodeEffort, kimiCodeEfforts, kimiCodeName, kimiCodeReasoning } from '../source/model-speed-data.js'

test('only the named Gemini bridge shares the agy effort picker', () => {
  for (const slug of ['agy-gemini', 'custom:agy-gemini']) {
    assert.ok(isAntigravityProvider(slug))
    assert.equal(providerName(slug), 'Gemini')
  }
  for (const slug of ['openai-codex', 'custom:gemini', 'custom:agy-gemini-test', 'google']) {
    assert.equal(isAntigravityProvider(slug), false)
  }
})

test('Codex formatting keeps provider abbreviations and model variants distinct', () => {
  assert.equal(codexModelName('gpt-6.2-sol'), 'GPT-6.2 Sol')
  assert.equal(codexModelName('gpt-6.1-sol-900k'), 'GPT-6.1 Sol 900k')
  assert.equal(codexModelName('Kimi K3'), 'Kimi K3')
  assert.equal(providerName('ChatGPT or Codex Subscription'), 'GPT')
  assert.equal(providerName('Kimi / Kimi Coding Plan'), 'Kimi')
  assert.equal(providerName('Google Antigravity (OAuth)'), 'Google Antigravity')
  assert.equal(providerName('antigravity-oauth'), 'Google Antigravity')
  assert.equal(providerName('Other provider'), 'Other provider')
  assert.deepEqual(modelLabel('GPT-6.2-sol · Ultrafast'), { name: 'GPT-6.2 Sol', speed: 'ultrafast' })
  assert.deepEqual(modelLabel('GPT-6.2-sol · Fast'), { name: 'GPT-6.2 Sol', speed: 'fast' })
  assert.deepEqual(modelLabel('GPT-6.2-sol'), { name: 'GPT-6.2 Sol', speed: '' })
})

test('model, level and speed grants belong to one current catalog and can be revoked', () => {
  const caps = { fast: true, ultrafast: false, can_disable_reasoning: false }
  const provider = { hcv_catalog: 'ready', capabilities: { sol: caps },
    hcv_efforts: { sol: { levels: ['low', 'medium', 'high'], default: 'medium' } } }
  const sol = codexChoices(provider, 'sol')
  assert.equal(sol.fast, true)
  assert.equal(sol.ultrafast, false)
  assert.equal(availableEffort(sol, 'ultra', 'high'), 'high')
  assert.equal(availableEffort(sol, 'ultra', 'max'), 'medium')
  assert.equal(availableEffort(sol, 'none'), 'medium')
  assert.equal(availableEffort(sol, 'low'), 'low')
  assert.equal(codexChoices(provider, 'sol-900k').fast, false)
  assert.equal(codexChoices(provider, 'unknown').levels.length, 0)
  caps.ultrafast = true
  assert.equal(codexChoices(provider, 'sol').ultrafast, true)
  assert.equal(codexChoices(provider, 'sol', true).ultrafast, false)
  provider.hcv_catalog = 'unavailable'
  assert.equal(codexChoices(provider, 'sol').ultrafast, false)
  assert.equal(availableEffort(codexChoices(provider, 'sol'), 'max'), undefined)
})

test('effort copy shows only the requested level in the menu and composer', () => {
  assert.equal(compactEffort('Max→XHigh'), 'Max')
  assert.equal(compactEffort('Min'), 'Minimal')
  assert.equal(effortMenuLabel('Усилия: Максимум (на этом маршруте отправляется Очень высокое)'), 'Усилия: Max')
  assert.equal(effortMenuLabel('Ultra (sends Max on this route)'), 'Ultra')
  assert.equal(effortMenuLabel('Минимально'), 'Minimal')
  assert.equal(effortMenuLabel('Low (custom)'), 'Low (custom)')
})


test('menu and composer use full original effort names, including in Russian', () => {
  for (const [input, expected] of [['Low', 'Low'], ['Med', 'Medium'], ['High', 'High'],
    ['XHigh', 'Extra High'], ['Max', 'Max'], ['Ultra', 'Ultra']]) {
    assert.equal(compactEffort(input + '→High', 'ru'), expected)
    assert.equal(compactEffort(input, 'en'), expected)
  }
  for (const [input, expected] of [['Низкое', 'Low'], ['Среднее', 'Medium'], ['Высокое', 'High'],
    ['Очень высокое', 'Extra High'], ['Максимум', 'Max'], ['Ультра', 'Ultra']]) {
    assert.equal(effortMenuLabel(input, 'ru'), expected)
  }
  assert.equal(effortMenuLabel('Усилия: Максимум (на этом маршруте отправляется Очень высокое)', 'ru'), 'Усилия: Max')
  assert.equal(effortMenuLabel('Ultra (sends Max on this route)', 'en'), 'Ultra')
})

test('Kimi Code names and effective levels are scoped to this route', () => {
  assert.deepEqual([...kimiCodeEfforts], ['low', 'high', 'max'])
  for (const [id, title] of [['k3', 'K3'], ['k3-256k', 'K3 256K'], ['k3.1-pro', 'K3.1 Pro'],
    ['k3.1-pro-highspeed', 'K3.1 Pro Highspeed'], ['kimi-for-coding', 'K2.8 Preview'],
    ['kimi-for-coding-highspeed', 'K2.7 Code Highspeed']]) {
    assert.equal(kimiCodeName('kimi-coding', id), title)
    assert.equal(kimiCodeReasoning('kimi-coding', id), id.startsWith('k3') ? 'required' :
      id.endsWith('highspeed') ? 'fixed' : 'toggle')
    assert.equal(kimiCodeReasoning('openrouter', id), '')
  }
  for (const id of ['kimi-k3', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed']) {
    assert.equal(kimiCodeReasoning('kimi-coding', id), 'required')
    assert.equal(kimiCodeReasoning('kimi-coding-cn', id), 'required')
    assert.equal(kimiCodeReasoning('openrouter', id), '')
  }
  assert.equal(kimiCodeName('kimi-coding', 'kimi-k3.1-pro'), 'Kimi K3.1 Pro')
  assert.equal(kimiCodeReasoning('kimi-coding', 'kimi-k2.5'), '')
  assert.deepEqual(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(kimiCodeEffort),
    ['low', 'low', 'high', 'high', 'max', 'max', 'max'])
})
