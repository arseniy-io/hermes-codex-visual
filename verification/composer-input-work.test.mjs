import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { movedElementMatches } from '../source/dom-changes.js'
import { composerRoot as composer, composerRichInput as editor, composerCompletionDrawer as drawer,
  composerQueuedEdit as queuedEdit, composerAwaitingInput,
  composerVoiceStartIcon as voiceStartIcon, composerVoiceStartGroup as voiceStartGroup } from '../source/composer-native.js'

const require = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))
const { JSDOM } = require('jsdom')
const source = fs.readFileSync(new URL('../source/composer.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*? from '[^'\n]+'\r?\n/gm, '').replace('export function registerComposer', 'function registerComposer')

function fixture() {
  const dom = new JSDOM('<html data-hermes-theme="codex"><body><div data-composer-target="main">' +
    '<form data-slot="composer-root" data-tour="composer"><div data-slot="composer-surface">' +
    '<div data-slot="composer-rich-input" contenteditable="true" tabindex="0"></div>' +
    '<button type="submit">Send</button></div></form></div></body></html>', { runScripts: 'outside-only' })
  const w = dom.window, doc = w.document, disposers = []
  const form = doc.querySelector(composer), input = form.querySelector(editor)
  let busy = false, preference = true, locale = 'ru', strings, localeChanged, renderedText
  const work = { preferenceReads: 0, layoutReads: 0, menuScans: 0, queueButtonLookups: 0, nativeQueues: 0 }
  const ctx = {
    i18n: { register: copy => { strings = copy }, t: key => strings[locale].slashGroups[key.slice('slashGroups.'.length)],
      onLocaleChange: fn => { localeChanged = fn } },
    onDispose: fn => disposers.push(fn),
    addEventListener(target, type, fn, options) {
      target.addEventListener(type, fn, options)
      disposers.push(() => target.removeEventListener(type, fn, options))
    },
  }
  const atom = get => ({ get })
  Object.assign(w, { ctx, composer, editor, drawer, queuedEdit, composerAwaitingInput, voiceStartIcon, voiceStartGroup,
    movedElementMatches, committedFiber: () => null, mountStyle() {}, registerComposerLayout() {}, registerQueueAppearance() {},
    queueingPreference() { work.preferenceReads++; return preference },
    host: { state: { busy: atom(() => busy), focusedSessionId: atom(() => 'one'), activeSessionId: atom(() => 'one') } },
  })
  Object.defineProperty(input, 'innerText', { get() { work.layoutReads++; return renderedText ?? input.textContent } })
  w.eval(source + '\nregisterComposer(ctx, "[data-hermes-theme=codex]")')
  input.focus()
  const findAll = form.querySelectorAll.bind(form), find = form.querySelector.bind(form)
  form.querySelectorAll = selector => {
    if (selector.includes('composer-completion-drawer')) work.menuScans++
    return findAll(selector)
  }
  form.querySelector = selector => {
    if (selector.includes('tabler-icon-layers-intersect-2')) work.queueButtonLookups++
    return find(selector)
  }
  input.addEventListener('keydown', event => { if (event.ctrlKey && event.key === 'Enter') work.nativeQueues++ })
  return { doc, form, input, work, setBusy(value) { busy = value }, setPreference(value) { preference = value },
    setRenderedText(value) { renderedText = value },
    setLocale(value) { locale = value; localeChanged() },
    enter: options => input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options })),
    submit: () => form.dispatchEvent(new w.SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: form.querySelector('button[type="submit"]') })),
    close() { for (const fn of disposers.reverse()) fn(); w.close() },
  }
}

test('ordinary Enter skips queue work; busy text, slash commands and rich drafts keep native delivery', () => {
  const f = fixture()
  try {
    f.input.textContent = 'plain message'
    assert(f.enter())
    assert(f.submit())
    assert.equal(f.work.preferenceReads, 0)
    assert.equal(f.work.queueButtonLookups, 0)
    assert.equal(f.work.nativeQueues, 0)
    f.setBusy(true)
    assert.equal(f.enter(), false)
    assert.equal(f.work.nativeQueues, 1)
    f.input.textContent = '  /help'
    assert(f.enter())
    f.setPreference(false)
    f.input.textContent = 'keep this draft'
    assert(f.enter())
    assert.equal(f.work.nativeQueues, 1)
    assert.equal(f.work.layoutReads, 0)
    f.setPreference(true)
    f.input.innerHTML = '<span data-slash-kind="command" data-ref-text="/help">Help</span>'
    assert(f.enter(), 'A command chip at the start stays with Hermes')
    f.input.prepend('See ')
    assert.equal(f.enter(), false, 'A chip after ordinary text is part of the queued message')
    assert.equal(f.work.nativeQueues, 2)
    assert(f.work.layoutReads > 0)
  } finally { f.close() }
})

test('typing and clearing do not search for command headings; the open drawer follows rows and locale', async () => {
  const f = fixture()
  const settle = async () => { await Promise.resolve(); await Promise.resolve() }
  try {
    f.input.textContent = 'draft'
    await settle()
    f.input.firstChild.data = 'draft 2'
    await settle()
    f.input.replaceChildren()
    await settle()
    assert.equal(f.work.menuScans, 0)
    const menu = f.doc.createElement('div')
    menu.dataset.slot = 'composer-completion-drawer'
    menu.setAttribute('role', 'listbox')
    menu.innerHTML = '<div>Session</div><button><i data-ref="command"></i></button>'
    f.form.append(menu)
    await settle()
    const heading = menu.firstElementChild
    assert.equal(heading.textContent, 'Сеанс')
    heading.firstChild.data = 'Options'
    await settle()
    assert.equal(heading.textContent, 'Варианты')
    f.setLocale('en')
    assert.equal(heading.textContent, 'Options')
    menu.remove()
    await settle()
    const closedScans = f.work.menuScans
    f.input.textContent = 'typing again'
    await settle()
    assert.equal(f.work.menuScans, closedScans)
  } finally { f.close() }
})

test('multiline input, pasted rich content, IME and image-only messages keep the native draft', () => {
  const f = fixture()
  try {
    f.setBusy(true)
    const draft = 'first line\nвторая строка'
    f.input.textContent = draft
    assert.equal(f.enter(), false)
    assert.equal(f.input.textContent, draft)
    assert.equal(f.work.layoutReads, 0)
    assert.equal(f.work.nativeQueues, 1)

    f.input.innerHTML = '<span>/command</span><br><span>/file</span>'
    f.setRenderedText('/command\n/file')
    assert(f.enter(), 'The rendered line break ends the command name')
    assert.equal(f.work.nativeQueues, 1)
    f.input.innerHTML = '<b>pasted</b><div>second line</div>'
    f.setRenderedText('pasted\nsecond line')
    const pasted = f.input.innerHTML
    assert.equal(f.enter(), false)
    assert.equal(f.input.innerHTML, pasted)
    assert.equal(f.work.nativeQueues, 2)

    const controls = f.form.querySelector('[data-slot="composer-surface"]')
    const queue = f.doc.createElement('button')
    queue.type = 'button'
    queue.innerHTML = '<svg class="tabler-icon-layers-intersect-2"></svg>'
    controls.append(queue)
    const composition = name => f.input.dispatchEvent(new f.doc.defaultView.CompositionEvent(name, { bubbles: true }))
    composition('compositionstart')
    assert(f.enter({ isComposing: true }))
    assert(f.enter({ keyCode: 229 }))
    assert(f.submit(), 'Clicking submit during composition stays with the editor')
    assert.equal(f.work.nativeQueues, 2)
    composition('compositionend')
    assert.equal(f.submit(), false)
    assert.equal(f.work.nativeQueues, 3)

    f.input.replaceChildren()
    const attachments = f.doc.createElement('div')
    attachments.dataset.slot = 'composer-attachments'
    const image = f.doc.createElement('img')
    attachments.append(image)
    controls.append(attachments)
    const layoutReads = f.work.layoutReads
    f.setPreference(false)
    assert(f.enter())
    f.setPreference(true)
    assert.equal(f.enter(), false)
    assert.equal(f.work.nativeQueues, 4)
    assert.equal(f.work.layoutReads, layoutReads)
    assert.equal(attachments.firstChild, image)
    assert.equal(f.input.textContent, '')
    f.setBusy(false)
    assert(f.enter())
    assert.equal(f.work.nativeQueues, 4)
  } finally { f.close() }
})
