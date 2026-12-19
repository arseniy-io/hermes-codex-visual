import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

const strip = '[data-zone-tabstrip="grp-main"]'
const tabs = '[role="tab"]:is([data-tree-tab="workspace"],[data-tree-tab^="session-tile:"])'
const surface = '[data-tree-group="grp-main"] [data-chat-surface]'
const visible = surface + ':not([data-pane-hidden] *, [hidden] *)'
const close = ':scope > span > button'
const folderIcon = '.pane-tab-content .codicon-folder'

const sessions = [
  ['Длинное название чата для проверки плавного затухания в проекте и верхней вкладке', 'Ответ 60. Контрольный текст'],
  ['Фокус', 'Вкладка 1, ответ 24.'],
  ['Заметки о проекте', 'Вкладка 2, ответ 24.'],
  ['Вкладка с длинным названием для проверки постоянной ширины и обрезки текста', 'Вкладка 3, ответ 24.'],
  ['Ревью интерфейса', 'Тестовый чат готов к проверке.'],
]

export async function verifySessionTabStack({ app, page, expect, projectChat, before, tabsOnly }) {
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.setBackgroundThrottling(false)
  })
  const tabList = page.locator(strip).locator(tabs)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(item => [item.name, item.value]))
  const delta = (a, b) => Object.fromEntries(['TaskDuration', 'ScriptDuration', 'RecalcStyleDuration', 'LayoutDuration']
    .map(name => [name, Math.round((b[name] - a[name]) * 1000)]))
  const history = text => page.locator(visible).getByText(text, { exact: false }).last()
  async function settle() {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }

  async function resident() {
    await cdp.send('HeapProfiler.collectGarbage')
    const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters')
    const { JSHeapUsedSize } = await metrics()
    const panes = await page.locator(surface).evaluateAll(nodes => nodes.map(node => {
      const viewport = node.querySelector('[data-slot="aui_thread-viewport"]')
      const content = viewport?.querySelector('[data-slot="aui_thread-content"]')
      return {
        id: node.dataset.sessionAnchor, hidden: Boolean(node.closest('[data-pane-hidden], [hidden]')),
        following: viewport?.dataset.following ?? null,
        contentVisibility: content ? getComputedStyle(content).contentVisibility : null,
      }
    }))
    const mounted = panes.length
    const current = await page.locator(visible).count()
    const start = await metrics()
    await page.waitForTimeout(1200)
    const end = await metrics()
    return { mounted, current, panes, nodes, jsEventListeners, JSHeapUsedSize, idle: delta(start, end) }
  }

  async function open([title, reply], modifiers) {
    await projectChat(title).first().click({ modifiers, timeout: 30000 })
    await expect(history(reply)).toBeVisible({ timeout: 30000 })
    await settle()
    console.log('Ready chat tab', title)
  }

  const folder = page.locator('[data-hcv-project-name]').filter({ hasText: /^Тестовый проект$/ })
  if (!await projectChat(sessions[0][0]).first().isVisible()) await folder.click()
  if (tabsOnly) {
    try {
      return await verifyTabStrip({ page, expect, open, projectChat })
    } finally {
      await cdp.detach()
    }
  }
  await cdp.send('Performance.enable')
  const reading = before ? null : await verifyReadingOffset({ page, expect, open, settle })
  await open(sessions[0])
  const one = await resident()
  for (const entry of sessions.slice(1)) await open(entry, ['Control'])
  await expect(tabList).toHaveCount(sessions.length)
  const five = await resident()
  console.log('Five chat tabs loaded', JSON.stringify(five))
  const stripToggle = before ? null : await verifyTabStrip({ page, expect })

  const switches = []
  const repeat = [3, 4, 3, 4]
  for (const index of before ? repeat : [...repeat, 0, 4]) {
    const [title, reply] = sessions[index]
    const target = tabList.filter({ hasText: title })
    const pane = await target.getAttribute('data-tree-tab')
    const mounted = await page.locator(surface).evaluateAll((nodes, pane) =>
      nodes.some(node => node.dataset.sessionAnchor === pane), pane)
    await target.scrollIntoViewIfNeeded()
    await page.evaluate(({ reply, pane, visible }) => {
      const state = { duration: null, waitingFrames: 0 }
      state.done = new Promise(resolve => {
        const timer = setTimeout(resolve, 12000)
        document.addEventListener('pointerdown', () => {
          const start = performance.now()
          function check() {
            const now = performance.now()
            const shown = document.querySelector(visible)
            if (shown?.dataset.sessionAnchor === pane &&
                shown.querySelector('[data-slot="aui_thread-content"]')?.textContent.includes(reply)) {
              state.duration = now - start
              clearTimeout(timer)
              resolve()
            } else if (now - start < 12000) {
              state.waitingFrames++
              requestAnimationFrame(check)
            }
          }
          requestAnimationFrame(check)
        }, { capture: true, once: true })
      })
      window.hcvStackSwitch = state
    }, { reply, pane, visible })
    const start = await metrics()
    await target.click({ position: { x: 10, y: 12 }, timeout: 20000, noWaitAfter: true })
    const timing = await page.evaluate(async () => {
      const state = window.hcvStackSwitch
      await state.done
      delete window.hcvStackSwitch
      return { duration: state.duration, waitingFrames: state.waitingFrames }
    })
    assert.notEqual(timing.duration, null, JSON.stringify({ pane, title, timing }))
    if (!before) await expect(history(reply)).toBeInViewport({ timeout: 15000 })
    await settle()
    switches.push({ pane, mounted, ...timing, ...delta(start, await metrics()) })
    console.log('Chat tab switch', JSON.stringify(switches.at(-1)))
  }
  const afterSwitches = await resident()

  const geometry = () => tabList.evaluateAll((nodes, { close, folderIcon }) => nodes.map(node => {
    const button = node.querySelector(close)
    const folder = node.querySelector(folderIcon)
    return {
      title: node.getAttribute('aria-label'), width: node.getBoundingClientRect().width,
      close: button?.getBoundingClientRect().width ?? null,
      folder: folder ? getComputedStyle(folder).display : null,
      leadingContent: getComputedStyle(node, '::before').content,
    }
  }), { close, folderIcon })
  const normal = await geometry()
  await page.setViewportSize({ width: 1040, height: 790 })
  const narrow = await geometry()
  await page.setViewportSize({ width: 1440, height: 920 })

  let restored = null
  if (!before) {
    const focusTab = tabList.filter({ hasText: sessions[1][0] })
    const otherTab = tabList.filter({ hasText: sessions[4][0] })
    const select = async tab => {
      await tab.click({ position: { x: 10, y: 12 }, timeout: 30000, noWaitAfter: true })
      await expect(tab).toHaveAttribute('aria-selected', 'true')
      await settle()
    }
    await select(focusTab)
    const composer = page.locator(visible).locator('[data-slot="composer-rich-input"]')
    const draft = 'Черновик при переключении вкладок'
    await composer.fill(draft, { timeout: 30000 })
    const viewport = page.locator(visible).locator('[data-slot="aui_thread-viewport"]')
    const bounds = await viewport.boundingBox()
    assert(bounds, 'The selected chat needs a scrollable transcript')
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    await page.mouse.wheel(0, -900)
    await expect.poll(() => viewport.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop))
      .toBeGreaterThan(320)
    await expect(viewport).toHaveAttribute('data-following', 'false')
    const position = anchor => viewport.evaluate((node, anchor) => {
      const frame = node.getBoundingClientRect()
      const marker = '[data-slot="aui_user-message-root"][data-message-id]'
      const prompts = [...node.querySelectorAll(marker)]
      const prompt = anchor
        ? prompts.find(item => item.dataset.messageId === anchor)
        : prompts.find(item => item.getBoundingClientRect().top >= frame.top + frame.height / 3)
      if (!prompt) return null
      const offset = prompt.getBoundingClientRect().top - frame.top
      return { anchor: prompt.dataset.messageId, offset, viewportHeight: frame.height, scrollTop: node.scrollTop }
    }, anchor)
    let from
    await expect.poll(async () => {
      const first = await position(null)
      if (!first || first.scrollTop <= 0) return false
      await settle()
      const settled = await position(first.anchor)
      if (!settled || Math.abs(settled.offset - first.offset) > 1) return false
      from = settled
      return true
    }, { timeout: 15000 }).toBe(true)
    await select(otherTab)
    const focusId = await focusTab.getAttribute('data-tree-tab')
    const hiddenHistory = page.locator(surface + '[data-session-anchor="' + focusId + '"]').locator('[data-slot="aui_thread-content"]')
    const thirdTab = tabList.filter({ hasText: sessions[3][0] })
    await select(thirdTab)
    await expect(hiddenHistory).toHaveCSS('content-visibility', 'visible')
    await select(focusTab)
    await expect(composer).toHaveText(draft)
    const to = await position(from.anchor)
    assert(to && to.offset >= 0 && to.offset < to.viewportHeight, JSON.stringify({ from, to }))
    restored = { draft: true, from, to }
    await composer.fill('', { timeout: 30000 })
  }

  await tabList.first().scrollIntoViewIfNeeded()
  const closePoint = await tabList.first().locator(close).boundingBox()
  assert(closePoint, 'The first chat tab has no close button')
  const x = closePoint.x + closePoint.width / 2
  const y = closePoint.y + closePoint.height / 2
  await page.mouse.move(x, y)
  const closed = []
  for (let remaining = sessions.length; remaining > 0; remaining--) {
    const button = tabList.first().locator(close)
    const bounds = await button.boundingBox()
    if (!bounds || x < bounds.x || x >= bounds.x + bounds.width || y < bounds.y || y >= bounds.y + bounds.height) break
    const pane = await tabList.first().getAttribute('data-tree-tab')
    const title = await tabList.first().getAttribute('aria-label')
    await page.mouse.down()
    await page.mouse.up()
    if (remaining > 1) await expect(tabList).toHaveCount(remaining - 1)
    else if (pane === 'workspace') await expect(tabList.first()).not.toHaveAttribute('aria-label', title)
    else await expect(tabList).not.toHaveCount(remaining)
    closed.push(title)
  }

  if (!before) {
    for (const widths of [normal, narrow]) {
      assert.equal(widths.length, sessions.length)
      assert(widths.every(tab => Math.abs(tab.width - widths[0].width) < 0.5), JSON.stringify(widths))
      assert.equal(widths[0].leadingContent, 'none', JSON.stringify(widths[0]))
      assert(widths.every(tab => tab.folder == null || tab.folder === 'none'), JSON.stringify(widths))
    }
    assert.equal(closed.length, sessions.length, 'Five clicks at one position must close five chats')
    assert.equal(five.current, 1)
    assert(five.mounted <= 3 && afterSwitches.mounted <= 3, 'Hermes retained more than two background chat surfaces')
    assert.equal(five.panes.filter(pane => pane.hidden).length, five.mounted - 1)
    const following = five.panes.filter(pane => pane.hidden && pane.following === 'true')
    assert.equal(following.filter(pane => pane.contentVisibility === 'hidden').length, 1)
    assert(following.some(pane => pane.contentVisibility === 'visible'), 'The immediately preceding tab must stay ready')
  }
  const afterClose = await resident()
  console.log('Tab stack layout and close', JSON.stringify({ normal, narrow, closed, restored, afterClose }))
  await cdp.detach()
  return { reading, one, five, stripToggle, afterSwitches, afterClose, switches, normal, narrow, closePoint: { x, y }, closed, restored }
}

// The full stack already has five chats open. The short check exercises the
// two-to-one transition separately so it never closes a tab in that stack.
async function verifyTabStrip({ page, expect, open, projectChat }) {
  const bar = page.locator(strip)
  const add = bar.locator('button:has(> .codicon-add)')
  const chat = page.locator(visible)
  const input = chat.locator('[data-slot="composer-rich-input"]')
  const newChat = page.locator('[data-hcv-sidebar-shell] button:has([data-tour="sidebar-nav-new-session"]):visible').first()
  const draft = 'Черновик без панели вкладок'
  const preference = () => page.evaluate(() => localStorage.getItem('hermes.desktop.tabStripDefault'))
  const initial = await preference()
  const chord = async (keys = 'Control+Alt+t') => {
    await chat.locator('[data-slot="aui_thread-viewport"]').hover()
    await page.keyboard.press(keys)
  }
  const hide = async () => {
    await chord()
    await expect(bar).toHaveCount(0)
    await expect(page.locator('[data-zone-tabstrip="grp-sessions"] [data-tree-tab="sessions"]')).toBeVisible()
    await expect(newChat).toBeVisible()
    assert.equal(await preference(), initial)
  }
  if (open) {
    await open(sessions[4])
    await input.fill(draft)
    await open(sessions[2], ['Control'])
  }
  const tabIds = () => bar.locator(tabs).evaluateAll(nodes => nodes.map(node => node.dataset.treeTab))
  await expect(bar.locator(tabs)).toHaveCount(open ? 2 : sessions.length)
  const original = await tabIds()
  await expect(add).toBeVisible()
  await hide()
  if (open) {
    await open(sessions[4])
    await expect(input).toHaveText(draft)
    await open(sessions[2])
    await expect(bar).toHaveCount(0)
  }
  await chord()
  await expect(add).toBeVisible()
  assert.deepEqual(await tabIds(), original)
  await expect(bar.locator(tabs).first().locator('.pane-tab-content .truncate')).toHaveCSS('text-overflow', 'clip')
  if (!open) return { restored: original }

  await hide()
  await expect(input).toHaveText('')
  await chord('Control+w')
  await expect(chat).toHaveAttribute('data-session-anchor', 'workspace')
  await expect(input).toHaveText(draft)
  await expect(bar).toHaveAttribute('data-hcv-hidden-chat-strip', '')
  await expect(bar).toBeHidden()
  const view = async name => {
    await page.locator('[data-hcv-window-menu]').getByRole('button', { name: 'Вид', exact: true }).click()
    await page.locator('[data-hcv-window-menu-content="view"]').getByRole('menuitem', { name, exact: true }).click()
  }
  await view('Показать одну вкладку')
  await expect(add).toBeVisible()
  await expect(bar.locator(tabs)).toHaveCount(1)
  await view('Скрыть одну вкладку')
  await expect(bar).toBeHidden()
  await expect(input).toHaveText(draft)
  await newChat.click()
  await expect(input).toHaveText('')
  await expect(chat.locator('[data-slot="aui_intro"]')).toBeVisible()
  await expect(bar).toBeHidden()
  await open(sessions[4])
  await expect(input).toHaveText(draft)
  await projectChat(sessions[4][0]).first().dblclick()
  const rename = page.getByRole('dialog', { name: 'Переименовать чат', exact: true })
  await expect(rename.getByRole('textbox')).toHaveValue(sessions[4][0])
  await page.keyboard.press('Escape')
  await expect(rename).toHaveCount(0)
  await expect(bar).toBeHidden()
  assert.equal(await preference(), initial)
  return { restored: original, sidebar: true, draft: true, single: true, newChat: true, renameDialog: true, globalDefaultUnchanged: true }
}

// Reproduce the measured Git row appearing while a different chat is open.
// Use the existing ten-message transcript, without sending anything to it.
async function verifyReadingOffset({ page, expect, open, settle }) {
  const selector = visible + '[data-composer-target="main"]'
  const main = page.locator(selector)
  const viewport = main.locator('[data-slot="aui_thread-viewport"]')
  const composer = main.locator('[data-slot="composer-surface"]')
  const anchor = main.locator('[data-slot="aui_assistant-message-content"]')
    .filter({ hasText: 'Вкладка 1, ответ 22.' }).locator('p').filter({ hasText: /^Абзац 7\./ })
  await open(sessions[1])
  await expect(main).not.toHaveAttribute('data-session-switching')
  await expect(main.getByText('Вкладка 1, ответ 20.', { exact: true })).toBeVisible()
  const initial = await composer.evaluate(node => ({
    height: node.getBoundingClientRect().height / (node.currentCSSZoom || 1),
    padding: parseFloat(getComputedStyle(node).paddingTop),
  }))
  const heightRule = extra => {
    const height = initial.height + extra
    return '[data-chat-surface][data-composer-target="main"] [data-slot="composer-dock"] [data-slot="composer-surface"]' +
      '{box-sizing:border-box!important;block-size:' + height + 'px!important;min-block-size:' + height +
      'px!important;max-block-size:' + height + 'px!important;padding-block-start:' + (initial.padding + extra) + 'px!important}'
  }
  const rule = await page.addStyleTag({ content: heightRule(0) })
  const label = process.env.HERMES_VISUAL_EVIDENCE_VERSION || 'v07'
  assert.match(label, /^[a-zA-Z0-9-]+$/)
  const evidence = new URL('../evidence/' + label + '-reading-offset.json', import.meta.url)
  const cases = []
  async function check(extra) {
    const sample = { extra, from: null, away: null, frames: [], to: null, errors: [] }
    cases.push(sample)
    let watch
    try {
      await settle()
      await anchor.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await expect(viewport).toHaveAttribute('data-following', 'false')
      await settle()
      watch = await anchor.evaluateHandle(watchReading, selector)
      sample.from = await watch.evaluate(state => state.read())
      await open(sessions[4])
      await expect(main).not.toHaveAttribute('data-session-switching')
      await rule.evaluate((node, css) => { node.textContent = css }, heightRule(extra))
      await settle()
      sample.away = await watch.evaluate(state => state.start())
      await open(sessions[1])
      await expect(main).not.toHaveAttribute('data-session-switching')
      await expect(main.getByText('Вкладка 1, ответ 20.', { exact: true })).toBeVisible()
      await expect.poll(() => watch.evaluate(state => {
        const current = state.read()
        return current.count === 5 && current.anchorVisible && !current.held
      })).toBe(true)
      await settle()
      await settle()
    } catch (error) {
      sample.errors.push(String(error))
    } finally {
      if (watch) {
        try {
          Object.assign(sample, await watch.evaluate(state => state.finish()))
        } catch (error) {
          sample.errors.push(String(error))
        } finally {
          await watch.dispose()
        }
      }
      checkReadingSample(sample)
      writeFileSync(evidence, JSON.stringify(cases, null, 2))
    }
    return sample
  }
  try {
    const stable = await check(0)
    const growth = await check(30.140625)
    const failures = cases.flatMap(item => item.errors.map(reason => ({ extra: item.extra, reason })))
    assert.equal(failures.length, 0, 'Reading validation failed: ' + JSON.stringify(failures))
    return { stable, ...growth }
  } finally {
    await rule.evaluate(node => node.remove())
    await rule.dispose()
    await viewport.evaluate(node => { node.scrollTop = node.scrollHeight })
    await settle()
  }
}

function checkReadingSample(sample) {
  const { from, away, frames, to, extra, errors } = sample
  if (!from || !away || !to) { errors.push('Incomplete reading check'); return }
  if (!from.anchorVisible || from.count !== 5 || from.top <= 1 || from.gap < from.height || from.held)
    errors.push('Initial reading anchor unavailable')
  if (away.route === from.route || !(Math.abs(away.field - from.field - extra) <= 0.5))
    errors.push('Incorrect controlled height or route while away')
  const first = frames.findIndex(frame => frame.shown)
  sample.firstVisible = first
  if (first < 0 || frames.length - first < 2) { errors.push('Missing visible reading frames'); return }
  const shown = [...frames.slice(first), to]
  const lost = shown.findIndex(frame => !frame.shown || !frame.anchorVisible || frame.switching)
  if (lost >= 0) errors.push('Reading anchor missing or prematurely shown at frame ' + (first + lost))
  sample.maxShift = Math.max(...shown.map(frame => Math.abs(from.offset - frame.offset)))
  sample.shift = Math.abs(from.offset - to.offset)
  if (!(sample.maxShift <= 1)) errors.push('Reading position shifted by ' + sample.maxShift + 'px')
  if (!(to.count === 5 && to.height === from.height && !to.held &&
      Math.abs(to.field - from.field - extra) <= 0.5 && Math.abs(to.spacer - from.spacer - extra) <= 1 &&
      Math.abs(to.total - from.total - extra) <= 1)) errors.push('Final transcript or clearance changed')
}

// Re-query the active surface every frame. Hermes can replace the viewport
// during navigation, and a hidden or empty incoming chat is not yet a reveal.
function watchReading(paragraph, selector) {
  const target = location.hash
  const message = paragraph.closest('[data-message-id]').dataset.messageId
  const text = paragraph.textContent
  const flags = { opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }
  const frames = []
  let id = 0
  function read() {
    const root = document.querySelector(selector)
    const view = root?.querySelector('[data-slot="aui_thread-viewport"]')
    const box = view?.getBoundingClientRect()
    const field = root?.querySelector('[data-slot="composer-surface"]')
    const dock = root?.querySelector('[data-slot="composer-dock"]')
    const spacer = view?.querySelector('[data-slot="aui_composer-clearance"]')
    const replies = [...view?.querySelectorAll('[data-slot="aui_assistant-message-content"]') || []]
    const reply = replies.find(node => node.closest('[data-message-id]')?.dataset.messageId === message)
    const anchor = [...reply?.querySelectorAll('p') || []].find(node => node.textContent === text)
    const rect = anchor?.getBoundingClientRect()
    const display = document.querySelector('style[data-hcv-chat-display]')
    const css = view && getComputedStyle(view)
    const opacity = css?.opacity
    const visibility = css?.visibility
    const checkVisible = !!view?.checkVisibility(flags) && replies.some(node => node.checkVisibility(flags))
    // The marker is not a visibility test. A nonzero opacity during a
    // switch is subject to the same position check as every other frame.
    const shown = location.hash === target && Number(opacity) > 0 && visibility === 'visible' && checkVisible
    const anchorVisible = shown && !!anchor?.checkVisibility(flags) && rect.width > 0 && rect.height > 0 &&
      rect.top >= Math.max(0, box.top) - 1 && rect.bottom <= Math.min(innerHeight, box.bottom, dock?.getBoundingClientRect().top ?? innerHeight) + 1
    return {
      route: location.hash, shown, opacity, visibility, checkVisible,
      transition: css?.transition, theme: document.documentElement.dataset.hermesTheme,
      forcedColors: matchMedia('(forced-colors: active)').matches,
      plugin: document.documentElement.hasAttribute('data-hermes-codex-visual'),
      displayPresent: !!display, displayEnabled: display?.sheet?.disabled === false,
      switching: !!root?.hasAttribute('data-session-switching'), anchorVisible,
      message: anchor ? message : null, offset: rect ? rect.top - box.top : null, count: replies.length,
      top: view?.scrollTop, height: view?.clientHeight, total: view?.scrollHeight,
      gap: view ? view.scrollHeight - view.clientHeight - view.scrollTop : null,
      field: field ? field.getBoundingClientRect().height / (field.currentCSSZoom || 1) : null,
      spacer: spacer?.clientHeight, held: spacer?.style.getPropertyValue('--thread-last-message-clearance'),
    }
  }
  function frame() {
    frames.push(read())
    id = requestAnimationFrame(frame)
  }
  function stop() { cancelAnimationFrame(id) }
  return {
    read,
    start() { id = requestAnimationFrame(frame); return read() },
    finish() { stop(); return { frames, to: read() } },
  }
}
