import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { codexReference as codex } from '../source/codex-reference.js'
import { fileActivityStyles, fileDiffDisclosure, fileDiffOpen } from '../source/chat-file-activity.js'

const require = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))
const { JSDOM } = require('jsdom')
const source = name => fs.readFileSync(new URL('../source/' + name, import.meta.url), 'utf8')
  .replace(/^import[^\n]*\n/gm, '').replace(/^export /gm, '')

async function withActivity(run) {
  const dom = new JSDOM(`<html lang="ru" data-hermes-theme="Codex"><head></head><body>
    <div data-chat-surface></div>
  </body></html>`, { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true })
  try {
    const w = dom.window
    w.movedElementMatches = (record, selector) => [...record.addedNodes, ...record.removedNodes].some(node =>
      node instanceof w.Element && (node.matches(selector) || node.querySelector(selector)))
    w.eval(source('style-scope.js') + '\nwindow.initScope = registerStyleScope; window.mountStyle = mountStyle')
    w.eval([source('window-visibility.js'), source('chat-text-observation.js'), source('chat-command-motion.js'),
      'Object.assign(window, { observeChatText, commandHandoff, commandMotionStyles, createCommandMotion })'].join('\n'))
    Object.assign(w, {
      codex, fileActivityStyles, fileDiffDisclosure, fileDiffOpen, committedFiber: () => null,
      codexIconRules: () => '', codexMask: () => '',
      activityGroup: 'data-hcv-activity-group', activityMember: 'data-hcv-activity-member',
      activityRepeatGroup: 'data-hcv-activity-repeat-group', activityRepeatMember: 'data-hcv-activity-repeat-member',
      emptyActivityOwner: 'data-hcv-activity-empty-owner', disclosureMotion: 'data-hcv-activity-motion',
      activityGroups: () => ({ has: () => false, sync: () => {}, prune: () => {}, clear: () => {}, panels: () => [] }),
      IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      registerDisclosureMotion: () => {}, registerChatImages: () => {}, registerActivityDetails: () => {},
      registerChatReasoning: () => {}, registerChatSkills: () => {}, clearActivityDetails: () => {},
    })
    w.eval(source('chat-activity.js') + '\nwindow.initActivity = registerChatActivity')
    const dispose = []
    const ctx = { onDispose: callback => dispose.push(callback), addEventListener: () => {} }
    w.initScope(ctx, 'Codex')
    w.initActivity(ctx, '[data-hermes-theme="Codex"]')
    await run(w)
    for (const callback of dispose.reverse()) callback()
  } finally {
    dom.window.close()
  }
}

test('the timeline style loads for an agent event with no native tool card', async () => {
  await withActivity(async w => {
    await new Promise(resolve => w.setTimeout(resolve, 0))
    assert.equal(w.document.querySelector('[data-hcv-chat-activity-style]'), null)
    const event = w.document.createElement('div')
    event.setAttribute('data-hcv-agent-rows', '')
    w.document.querySelector('[data-chat-surface]').append(event)
    await new Promise(resolve => w.setTimeout(resolve, 0))
    assert(w.document.querySelector('[data-hcv-chat-activity-style]'), 'an agent-only timeline needs its style')
    event.remove()
    await new Promise(resolve => w.setTimeout(resolve, 0))
    assert.equal(w.document.querySelector('[data-hcv-chat-activity-style]'), null)
  })
})

test('ordinary thinking caption follows ru/en changes and preserves the native text', async () => {
  await withActivity(async w => {
    const doc = w.document
    const row = doc.createElement('div')
    row.dataset.slot = 'aui_thinking-disclosure'
    row.innerHTML = '<div><button><span><span><span id="native">Thinking</span></span></span></button></div>'
    doc.querySelector('[data-chat-surface]').append(row)
    const native = row.querySelector('#native')
    const flush = () => new Promise(resolve => w.requestAnimationFrame(() => w.requestAnimationFrame(resolve)))
    for (const lang of ['ru', 'en', 'ru-RU']) {
      doc.documentElement.lang = lang
      await flush()
      const translated = lang.startsWith('ru')
      assert.equal(native.textContent, 'Thinking')
      assert.equal(native.hasAttribute('data-hcv-activity-native-label'), translated)
      const labels = row.querySelectorAll('[data-hcv-activity-label]')
      assert.equal(labels.length, Number(translated))
      if (translated) assert.equal(labels[0].textContent, 'Думаю')
    }
    native.textContent = 'Думает'
    await flush()
    assert.equal(row.querySelector('[data-hcv-activity-label]').textContent, 'Думаю')
    native.textContent = 'Кратко подумал'
    await flush()
    assert.equal(row.querySelector('[data-hcv-activity-label]').textContent, 'Думал')
  })
})
