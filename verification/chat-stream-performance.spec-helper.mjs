import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const chatSurface = '[data-chat-surface][data-composer-target="main"]:not([hidden], [hidden] *, [data-pane-hidden], [data-pane-hidden] *)'
const slots = {
  editor: '[data-slot="composer-rich-input"]',
  user: '[data-slot="aui_user-message-root"]',
  assistant: '[data-slot="aui_assistant-message-content"]',
  viewport: '[data-slot="aui_thread-viewport"]',
}
const backendFiles = [
  'plugin.yaml', '__init__.py', 'assistant.py', 'activity.py', 'turn_changes.py',
  'timeline.py', 'agent_receipts.py', 'dashboard/manifest.json', 'dashboard/plugin_api.py',
]
const savedTurns = 4
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const round = ms => Math.round(ms * 10) / 10
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

// A page controlled by Playwright can report focus and visibility even
// while Windows has minimized it. Demand independent evidence, continuously.
export function streamWindowHistory(hwnd, pid) {
  let previous, streak = 0, failed
  const check = (now = Date.now()) => {
    if (failed) throw failed
    if (previous && now - previous.time > 850) throw (failed = Error('Missing Windows visibility samples'))
    return streak >= 3
  }
  return {
    check,
    read(row, now = Date.now()) {
      if (failed) throw failed
      const valid = row.hwnd === hwnd && row.pid === pid && row.foreground === hwnd && row.fgPid === pid &&
        row.shown === true && row.minimized === false && row.cloaked === 0 && row.visible === 25 &&
        row.bounds?.length === 4 && row.bounds.every(Number.isFinite) && row.bounds[2] > 0 && row.bounds[3] > 0
      if (!valid && !previous) return false
      if (!valid) throw (failed = Error('Windows lost foreground or visibility: ' + JSON.stringify(row)))
      if (!Number.isSafeInteger(row.time) || row.time - now > 100 || now - row.time > 850 ||
          previous && (row.time <= previous.time || row.time - previous.time > 850)) {
        throw (failed = Error('Gap in Windows visibility samples'))
      }
      if (previous && !previous.bounds.every((n, i) => row.bounds[i] === n)) {
        throw (failed = Error('The streaming test window moved'))
      }
      previous = row
      streak++
      return check(now)
    },
  }
}

export async function withStreamWindow({ app, page, pythonPath, evidence, evidenceVersion }, run) {
  const script = path.join(import.meta.dirname, 'stream-window.py')
  // Cover the native sampler under the existing fixture hash.
  assert.equal(sha256(fs.readFileSync(script)), '8f27cb55737825e1bedd10774e7cebabd096580eab93a84cdf51dbf6e7abf93d')
  const file = path.join(evidence, evidenceVersion + '-window.jsonl')
  const log = entry => fs.appendFileSync(file, JSON.stringify(entry) + '\n')
  const started = Date.now()
  // Do not repeatedly steal focus. Wait for idle before requesting activation once.
  while (await app.evaluate(({ powerMonitor }) => powerMonitor.getSystemIdleTime()) < 10) {
    if (Date.now() - started > 30000) throw Error('Desktop in use before streaming test')
    await wait(300)
  }
  const target = await app.evaluate(({ BrowserWindow }, url) => {
    const windows = BrowserWindow.getAllWindows().filter(win => win.webContents.getURL() === url)
    if (windows.length !== 1) throw Error('Ambiguous streaming window')
    const win = windows[0]
    const before = { shown: win.isVisible(), minimized: win.isMinimized(), focused: win.isFocused(),
      bg: win.webContents.getBackgroundThrottling() }
    // A restore or show lets Desktop reset its background policy. Set
    // the policy afterwards, and never reactivate during measurement.
    if (before.minimized) win.restore()
    else if (!before.shown) win.show()
    if (!win.isFocused()) win.focus()
    return { before, id: win.id, pid: process.pid, hwnd: win.getNativeWindowHandle().readUInt32LE(0) }
  }, page.url())
  log({ target })
  await page.bringToFront()
  await wait(700)
  const policy = await app.evaluate(({ BrowserWindow }, id) => {
    const win = BrowserWindow.fromId(id)
    win.webContents.setBackgroundThrottling(false)
    const rows = []
    const capture = (event = 'sample') => {
      if (win.isDestroyed()) return
      rows.push({ time: Date.now(), event, shown: win.isVisible(), minimized: win.isMinimized(),
        focused: win.isFocused(), active: win.webContents.isFocused(), bg: win.webContents.getBackgroundThrottling() })
    }
    const hooks = ['minimize', 'hide', 'blur', 'show', 'restore', 'focus'].map(name => {
      const listener = () => capture(name)
      win.on(name, listener)
      return [name, listener]
    })
    const timer = setInterval(capture, 200)
    globalThis.hcvStreamWindow = (phase, finish) => {
      capture(phase)
      if (finish) {
        clearInterval(timer)
        for (const [name, listener] of hooks) win.removeListener(name, listener)
        delete globalThis.hcvStreamWindow
      }
      return rows.splice(0)
    }
    capture('activated')
    return rows[0]
  }, target.id)
  log({ policy })
  const history = streamWindowHistory(target.hwnd, target.pid)
  const child = spawn(pythonPath, ['-I', '-B', script, String(target.hwnd), String(target.pid)],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let admittedAt, failure, tail = '', ended = false
  const fail = error => { failure ??= error }
  const closed = new Promise(resolve => {
    child.once('error', fail)
    child.once('close', () => {
      if (!ended) fail(Error('The Windows visibility probe exited early'))
      resolve()
    })
  })
  child.stderr.on('data', data => fail(Error('Windows sampler: ' + data)))
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    const lines = (tail + chunk).split('\n')
    tail = lines.pop()
    for (const line of lines) {
      try {
        const windows = JSON.parse(line)
        if (windows.admission) {
          log(windows)
          continue
        }
        log({ windows })
        history.read(windows)
        if (windows.foreground === target.hwnd && windows.visible === 25) admittedAt ??= windows.time
      } catch (error) { fail(error) }
    }
  })
  const checkpoint = async (phase, finish = false) => {
    const native = await app.evaluate(({}, [phase, finish]) => globalThis.hcvStreamWindow(phase, finish), [phase, finish])
    log({ phase, native })
    const bad = native.find(x => (x === native.at(-1) || x.time >= admittedAt) && (!x.focused || !x.active || x.minimized || !x.shown ||
      ['minimize', 'hide', 'blur'].includes(x.event)))
    if (bad) fail(Error('Electron window lost during ' + phase + ': ' + JSON.stringify(bad)))
    if (failure) throw failure
    assert(history.check(), 'Three consecutive samples of a visible foreground window required')
  }
  let complete = false
  try {
    assert(!policy.bg && policy.shown && !policy.minimized,
      'Streaming window failed to activate: ' + JSON.stringify(policy))
    const until = Date.now() + 5000
    while (!failure && !history.check() && Date.now() < until) await wait(50)
    if (failure) throw failure
    assert(history.check(), 'Windows did not admit the streaming window before the first click')
    // Include Electron events from the first valid Windows sample.
    await checkpoint('before first click')
    await run(checkpoint)
    complete = true
  } finally {
    try {
      await checkpoint('end', true)
    } catch (error) {
      log({ failure: error.message })
      if (complete) throw error
    } finally {
      ended = true
      child.kill()
      await closed
      if (complete && failure) throw failure
    }
  }
}


export function makeChatStreamPerformance() {
  const count = Number(process.env.HCV_CHAT_STREAM_SAMPLES || 11)
  assert(Number.isInteger(count) && count >= 2 && count <= 11, 'Expected 2–11 stream samples per profile')
  const requests = new Map()
  const readingTag = 'PerfBench-stream-' + String(count + 1).padStart(2, '0')
  const reading = Promise.withResolvers()
  const seed = `
if sys.argv[3] == 'chat-stream-performance':
    for sample in range(1, ${count} + 2):
        sid = f'20261127_163905_perf{sample:02d}'
        db.create_session(sid, 'desktop', model='mock-model', cwd=sys.argv[2], profile_name='default', git_repo_root=sys.argv[2])
        db.set_session_title(sid, f'Длинный тестовый чат {sample:02d}')
        for turn in range(1, ${savedTurns} + 1):
            reply = [f'Контрольная лента, ответ {turn}. Чат {sample:02d}.']
            reply += [f'Абзац {n}. Проверяем отображение текста и прокрутку в длинной переписке.' for n in range(1, 25)]
            reply += ['| Строка | Значение |' + chr(10) + '| --- | --- |' + chr(10) + f'| {turn} | {turn * 2} |']
            db.append_message(sid, 'user', f'Контрольная лента, запрос {turn}.')
            db.append_message(sid, 'assistant', (chr(10) * 2).join(reply))
`
  async function reply(res, request) {
    const message = request.messages?.findLast(item => item.role === 'user')?.content
    const text = Array.isArray(message)
      ? message.filter(part => part.type === 'text').map(part => part.text).join(' ')
      : typeof message === 'string' ? message : ''
    const tag = text.match(/\bPerfBench-stream-\d{2}\b/)?.[0]
    if (!tag) return false
    assert(request.stream, 'The fixture must stream its response')
    const attempts = (requests.get(tag) || 0) + 1
    requests.set(tag, attempts)
    assert.equal(attempts, 1, 'Duplicate request for ' + tag)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const chunk = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({
      id: 'chatcmpl-chat-stream-performance', object: 'chat.completion.chunk', created: 1780000000,
      model: request.model, choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
    chunk({ role: 'assistant', content: 'PerfStreamBegin ' + tag })
    for (let index = 1; index <= 18; index++) {
      if (tag === readingTag && index === 4) await reading.promise
      await wait(75)
      const table = index % 6 === 0 ? '\n\n| Проверка | Значение |\n| --- | --- |\n| Строка | 1 |' : ''
      chunk({ content: '\n\nАбзац ' + index + '. Текст локального ответа для проверки плавности.' + table })
    }
    chunk({ content: '\n\nPerfStreamEnd ' + tag })
    chunk({}, 'stop')
    res.end('data: [DONE]\n\n')
    return true
  }
  return { count, seed, reply, requests, readingTag, resume: reading.resolve }
}

function armFrameProbe({ chatSurface, slots, tag }) {
  const begin = 'PerfStreamBegin ' + tag
  const end = 'PerfStreamEnd ' + tag
  const frames = { start: Date.now(), preEnter: [], during: [] }
  const state = window.hcvStreamProbe = { result: null, error: null, cleanup, frames }
  const before = () => {
    frames.preEnter.push(performance.now())
    frameId = requestAnimationFrame(before)
  }
  let frameId = requestAnimationFrame(before)
  addEventListener('keydown', onEnter, { capture: true, passive: true })

  function cleanup() {
    cancelAnimationFrame(frameId)
    removeEventListener('keydown', onEnter, true)
  }

  function onEnter(event) {
    if (event.key !== 'Enter') return
    const chat = event.target.closest?.(slots.editor)?.closest(chatSurface)
    if (!chat) return
    removeEventListener('keydown', onEnter, true)
    cancelAnimationFrame(frameId)
    const enterAt = event.timeStamp
    frames.enterAt = enterAt
    const handlerAt = performance.now()
    const observed = new Set()
    const presented = {}
    const pending = new Set()
    let previousFrame
    let longestGap = 0
    let gapsOver50 = 0
    let streamIntervals = 0
    frameId = requestAnimationFrame(frame)

    function observe(name, target, text) {
      if (observed.has(name) || !target?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return
      let bounds
      let clip
      if (text) {
        const nodes = document.createTreeWalker(target, NodeFilter.SHOW_TEXT)
        while (nodes.nextNode()) {
          const start = nodes.currentNode.data.indexOf(text)
          if (start < 0) continue
          const range = document.createRange()
          range.setStart(nodes.currentNode, start)
          range.setEnd(nodes.currentNode, start + text.length)
          bounds = range.getBoundingClientRect()
          break
        }
        // Measuring the whole message would also count text clipped by the viewport.
        if (!bounds) return
        clip = target.closest(slots.viewport)?.getBoundingClientRect()
      } else {
        bounds = target.getBoundingClientRect()
      }
      const width = Math.min(innerWidth, bounds.right, clip?.right ?? innerWidth) -
        Math.max(0, bounds.left, clip?.left ?? 0)
      const height = Math.min(innerHeight, bounds.bottom, clip?.bottom ?? innerHeight) -
        Math.max(0, bounds.top, clip?.top ?? 0)
      if (width <= 0 || height <= 0 || (text && (width < bounds.width - 1 || height < bounds.height - 1))) return
      mark(name)
    }

    function mark(name) {
      observed.add(name)
      pending.add(name)
    }

    function last(scope, selector) {
      const nodes = scope.querySelectorAll(selector)
      return nodes.item(nodes.length - 1)
    }

    function frame() {
      const now = performance.now()
      frames.during.push(now)
      try {
        if (!document.hasFocus() || document.visibilityState !== 'visible') throw Error('Window lost focus during the stream')
        if (now - handlerAt > 18000) throw Error('Missing stream milestones: ' +
          ['composer', 'user', 'firstText', 'end'].filter(name => !observed.has(name)).join(', '))

        if (presented.firstText !== undefined && presented.end === undefined) {
          const gap = now - previousFrame
          longestGap = Math.max(longestGap, gap)
          if (gap > 50) gapsOver50++
          streamIntervals++
        }
        // The RAF after the visible DOM change approximates its first painted frame.
        for (const name of pending) presented[name] = now
        pending.clear()
        state.firstShown = presented.firstText !== undefined

        if (!chat.isConnected || !chat.matches(chatSurface)) throw Error('Active chat changed during the stream')
        if (!observed.has('composer')) {
          const input = chat.querySelector(slots.editor)
          if (input && !input.textContent.trim()) observe('composer', input)
        }
        if (!observed.has('user')) {
          const user = last(chat, slots.user)
          if (user?.textContent.includes(tag)) observe('user', user, tag)
        }
        const assistant = last(chat, slots.assistant)
        if (!observed.has('firstText') && assistant?.textContent.includes(begin)) observe('firstText', assistant, begin)
        if (!observed.has('end') && assistant?.textContent.includes(end)) mark('end')

        if (['composer', 'user', 'firstText', 'end'].every(name => presented[name] !== undefined)) {
          if (streamIntervals === 0) throw Error('The reply appeared without any measured streaming frames')
          state.result = { enterAt, presented, gapsOver50, longestGap, streamIntervals }
          return
        }
        previousFrame = now
        frameId = requestAnimationFrame(frame)
      } catch (error) {
        state.error = error.message
      }
    }
  }
}

function currentAnchor(viewport, previous) {
  const view = viewport.getBoundingClientRect()
  const rows = [...viewport.querySelectorAll('[data-slot="aui_thread-content"] > [data-slot="aui_message-group"]')]
  const visible = node => {
    if (!node?.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) return null
    const box = node.getBoundingClientRect()
    if (box.height <= 0 || box.top < view.top - 1 || box.bottom > view.bottom - 24) return null
    return box.top - view.top
  }
  if (previous) {
    const row = rows[previous.row]
    const paragraph = row?.querySelectorAll('[data-slot="aui_assistant-message-content"] p')[previous.paragraph]
    if (paragraph?.textContent !== previous.text) return null
    const top = visible(paragraph)
    return top === null ? null : { ...previous, top }
  }
  // Browse existing history. The fifth row is the new streaming exchange.
  for (let row = 0; row < Math.min(rows.length, 4); row++) {
    const paragraphs = [...rows[row].querySelectorAll('[data-slot="aui_assistant-message-content"] p')]
    for (let paragraph = 0; paragraph < paragraphs.length; paragraph++) {
      const node = paragraphs[paragraph]
      const top = visible(node)
      if (top !== null) return { row, paragraph, text: node.textContent, top }
    }
  }
  return null
}

async function readAbove(page, chat, scroller, tag, expect) {
  const begin = chat.getByText('PerfStreamBegin ' + tag, { exact: false }).last()
  await expect(begin).toBeVisible({ timeout: 12000 })
  await page.waitForFunction(() => window.hcvStreamProbe?.firstShown === true, null, { timeout: 12000 })
  const box = await scroller.boundingBox()
  if (!box || box.height <= 100) throw Error('The active chat viewport is unavailable')
  const before = await scroller.evaluate(node => node.scrollTop)
  await page.mouse.move(box.x + Math.min(box.width * 0.6, 480), box.y + 110)
  await page.mouse.wheel(0, -900)
  await expect.poll(() => scroller.evaluate((node, initial) => ({
    moved: initial - node.scrollTop > 400,
    following: node.dataset.following,
  }), before), { timeout: 5000 }).toEqual({ moved: true, following: 'false' })
  await expect.poll(() => scroller.evaluate(currentAnchor, null), { timeout: 5000 }).not.toBeNull()
  const anchor = await scroller.evaluate(currentAnchor, null)
  if (!anchor) throw Error('The visible historical paragraph disappeared before measuring')
  return anchor
}

export async function verifyChatStreamPerformance({ app, page, expect, projectChat, sandbox, identity, runtime,
  desktop, mode, evidence, evidenceVersion, fixture, checkpoint }) {
  const stock = mode === 'baseline'
  const output = path.join(evidence, evidenceVersion + '-chat-stream-performance.json')
  const theme = stock ? 'nous' : 'codex-workspace'
  await expect(page.locator('html')).toHaveAttribute('data-hermes-theme', theme, { timeout: 20000 })
  await expect(page.locator('html[data-hermes-codex-visual]')).toHaveCount(stock ? 0 : 1)
  await page.emulateMedia({ colorScheme: 'dark', forcedColors: 'none', reducedMotion: 'no-preference' })
  const viewport = await page.evaluate(() => ({
    width: innerWidth, height: innerHeight, scale: devicePixelRatio, focused: document.hasFocus(),
  }))
  const gpu = await app.evaluate(({ app }) => app.getGPUFeatureStatus().gpu_compositing)
  assert(viewport.focused && gpu === 'enabled', 'The test needs a focused window and hardware compositing')

  const module = path.join(sandbox.hermesHome, 'desktop-plugins', 'hermes-codex-visual', 'plugin.js')
  const backend = path.join(sandbox.hermesHome, 'plugins', 'hermes-codex-visual')
  const archiveSha256 = stock ? null : process.env.HCV_CHAT_STREAM_ARCHIVE_SHA
  let pluginHash = null
  let backendSha256 = null
  if (stock) {
    assert(!fs.existsSync(module) && !fs.existsSync(backend), 'The stock profile must be free of the plugin')
  } else {
    assert.match(archiveSha256 || '', /^[a-f0-9]{64}$/, 'Select the exact plugin ZIP via the benchmark runner')
    pluginHash = sha256(fs.readFileSync(module))
    assert.equal(pluginHash, sha256(fs.readFileSync(process.env.HERMES_VISUAL_FIXTURE_PLUGIN)))
    const files = backendFiles.map(name => {
      const installed = fs.readFileSync(path.join(backend, name))
      assert(installed.equals(fs.readFileSync(path.join(process.env.HERMES_VISUAL_TIMELINE_PACKAGE, name))),
        'The test profile has a different backend file: ' + name)
      return [name, sha256(installed)]
    })
    backendSha256 = sha256(JSON.stringify(files))
  }

  const chat = page.locator(chatSurface + ':visible').first()
  const input = chat.locator(slots.editor + ':visible').first()
  const history = chat.locator(slots.assistant + ':visible')
  const scroller = chat.locator(slots.viewport + ':visible').first()
  const position = () => scroller.evaluate(viewport => {
    const distance = Math.abs(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop)
    return { following: viewport.dataset.following, atEnd: distance <= 3, distance }
  })
  const bottom = { following: 'true', atEnd: true }
  const dist = path.join(desktop, 'dist')
  const assets = fs.readdirSync(path.join(dist, 'assets'), { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:m?js|css)$/.test(entry.name))
    .map(entry => 'assets/' + entry.name)
    .sort()
  assert(assets.length, 'The built renderer assets are missing')
  const rendererFiles = ['index.html', 'electron-preload.js', ...assets]
  const desktopRendererSha256 = sha256(JSON.stringify(rendererFiles
    .map(name => [name, sha256(fs.readFileSync(path.join(dist, name)))])))
  const samples = []
  let reading
  const timeout = 12000
  const project = page.locator('[data-sessions-project]').filter({ hasText: 'Тестовый проект' }).first()
  const heading = project.locator('button[data-hcv-project-name]').first()
  const nativeHeading = page.getByRole('button', { name: /^(Открыть|Open) Тестовый проект/ }).first()
  const more = project.locator(
    ':is([data-hcv-project-more] > button:not([aria-busy="true"]), button[class~="group/more"]:enabled):visible',
  ).first()
  for (let index = 1; index <= fixture.count + 1; index++) {
    const ordinal = String(index).padStart(2, '0')
    const tag = 'PerfBench-stream-' + ordinal
    const target = projectChat('Длинный тестовый чат ' + ordinal).and(page.locator('button:visible')).first()
    if (!await target.isVisible()) {
      await expect.poll(async () => await target.isVisible() || await more.isVisible()
        || await heading.isVisible() || await nativeHeading.isVisible(),
      { timeout, message: 'Find the test project in the sessions sidebar' }).toBe(true)
      if (!await target.isVisible() && !await more.isVisible()) {
        // The plugin hides the native project action and provides its own disclosure.
        if (await heading.isVisible()) {
          if (await heading.getAttribute('aria-expanded') === 'false') await heading.click({ timeout })
        } else if (await nativeHeading.isVisible()) {
          await nativeHeading.click({ timeout })
        }
      }
      for (let attempt = 0; attempt < 5 && !await target.isVisible(); attempt++) {
        await expect.poll(async () => await target.isVisible() || await more.isVisible(),
          { timeout, message: 'Reveal saved test chat ' + ordinal }).toBe(true)
        if (await target.isVisible()) break
        await more.click({ timeout })
        await wait(400)
      }
    }
    await checkpoint('select ' + tag)
    await target.click({ timeout })
    for (let turn = 1; turn <= savedTurns; turn++) {
      const saved = 'Контрольная лента, ответ ' + turn + '. Чат ' + ordinal + '.'
      await expect(chat.getByText(saved, { exact: true })).toBeVisible({ timeout })
    }
    await expect(history).toHaveCount(savedTurns, { timeout })
    const initialPosition = await position()
    if (!initialPosition.atEnd || initialPosition.following !== 'true') {
      const jump = chat.getByRole('button', { name: /^(Прокрутить вниз|Scroll to bottom)/ })
      if (await jump.isVisible()) await jump.click({ timeout })
      else {
        await scroller.hover({ position: { x: 90, y: 170 } })
        await page.mouse.wheel(0, 10000)
      }
    }
    await expect.poll(position, { timeout, message: 'Start ' + tag + ' at the end of the saved chat' })
      .toMatchObject(bottom)
    await input.fill(tag)
    await expect(input).toBeFocused()
    await page.evaluate(armFrameProbe, { chatSurface, slots, tag })
    try {
      // Observe the existing settling period, without retrying a slow frame.
      await wait(220)
      const mountedPriorTurns = await history.count()
      assert.equal(mountedPriorTurns, savedTurns)
      await checkpoint('Enter ' + tag)
      assert(await page.evaluate(() => window.hcvStreamProbe.frames.preEnter.length >= 2),
        'No complete frame interval before Enter: ' + tag)
      await input.press('Enter', { timeout })
      let anchor
      if (tag === fixture.readingTag) {
        try {
          anchor = await readAbove(page, chat, scroller, tag, expect)
        } finally {
          fixture.resume()
        }
      }
      const state = await page.waitForFunction(() => {
        const sample = window.hcvStreamProbe
        return sample?.error ? { error: sample.error } : sample?.result
      }, null, { timeout: 21000, polling: 75 })
      const measurement = await state.jsonValue()
      await state.dispose()
      assert(!measurement.error, measurement.error)
      const { enterAt, presented, longestGap, gapsOver50, streamIntervals } = measurement
      const ms = {
        enterToComposer: round(presented.composer - enterAt),
        enterToUser: round(presented.user - enterAt),
        enterToFirstText: round(presented.firstText - enterAt),
        longestGap: round(longestGap),
      }
      assert(Object.values(ms).every(value => Number.isFinite(value) && value >= 0), 'Incomplete timing for ' + tag)

      const newReply = chat.locator(slots.assistant).last()
      await expect(newReply).toContainText('Абзац 18.')
      await expect(newReply).toContainText('PerfStreamEnd ' + tag)
      await expect(newReply.locator('table')).toHaveCount(3)
      await expect(chat.locator('[data-message-streaming="true"]')).toHaveCount(0, { timeout })
      await expect(chat.locator(slots.user).last()).toContainText(tag)
      await expect(input).toBeEditable()
      await expect(input).toHaveText('')
      await expect(input).toBeFocused()
      assert.equal(fixture.requests.get(tag), 1, 'Expected one request to the synthetic model: ' + tag)

      const behavior = await scroller.evaluate(async (viewport, { slots, chatSurface, tag }) => {
        const surface = viewport.closest(chatSurface)
        const markerText = 'PerfStreamEnd ' + tag
        const deadline = performance.now() + 1500
        let stableSince = null
        let result

        // Reacquire the marker on every observation. The final history render
        // can replace the whole response after the first visible frame.
        for (;;) {
          if (!document.hasFocus() || document.visibilityState !== 'visible') {
            throw Error('Window lost focus while the final reply settled')
          }
          if (!viewport.isConnected) throw Error('The active chat viewport was replaced')
          const now = performance.now()
          const composer = surface?.querySelector('[data-slot="composer-dock"]')
          const replies = viewport.querySelectorAll(slots.assistant)
          const reply = replies[replies.length - 1]
          const marker = Array.from(reply?.querySelectorAll('p') || [])
            .find(paragraph => paragraph.textContent.trim() === markerText)
          const distancePx = Math.abs(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop)
          const following = viewport.dataset.following === 'true'
          const atEnd = distancePx <= 3
          const text = marker?.getBoundingClientRect()
          const view = viewport.getBoundingClientRect()
          const visibleBottom = Math.min(innerHeight, view.bottom, composer?.getBoundingClientRect().top ?? innerHeight)
          const endMarkerVisible = Boolean(marker?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
            text.height > 0 && text.top >= Math.max(0, view.top) - 1 && text.bottom <= visibleBottom + 1)
          if (endMarkerVisible && atEnd && following) stableSince ??= now
          else stableSince = null
          const settledAtEnd = stableSince !== null && now - stableSince >= 225
          result = { endMarkerVisible, atEnd, following, distancePx, settledAtEnd }
          if (now >= deadline) break
          await new Promise(resolve => setTimeout(resolve, 75))
        }
        return result
      }, { slots, chatSurface, tag })
      if (anchor) {
        const after = await scroller.evaluate(currentAnchor, anchor)
        assert(after, 'The same historical paragraph must remain visible after the response')
        const shiftPx = round(after.top - anchor.top)
        assert(Math.abs(shiftPx) <= 2 && !behavior.atEnd && !behavior.endMarkerVisible,
          'The response moved the historical reading position: ' + JSON.stringify({ anchor, after, shiftPx, behavior }))
        const jump = chat.getByRole('button', { name: /^(Прокрутить вниз|Scroll to bottom)/ })
        await jump.click({ timeout })
        await expect.poll(position, { timeout, message: 'Return to the bottom using the native jump button' }).toMatchObject(bottom)
        reading = { anchor, after, shiftPx, jumpedToEnd: true }
        console.log('HCV_CHAT_STREAM_READING', evidenceVersion, JSON.stringify(reading))
        continue
      }
      const sample = { ordinal, mountedPriorTurns, gapsOver50, streamIntervals, ms, behavior }
      samples.push(sample)
      console.log('HCV_CHAT_STREAM_SAMPLE', evidenceVersion, JSON.stringify(sample))
    } finally {
      const frames = await page.evaluate(() => {
        const sample = window.hcvStreamProbe
        sample?.cleanup()
        delete window.hcvStreamProbe
        return sample?.frames
      })
      fs.appendFileSync(path.join(evidence, evidenceVersion + '-window.jsonl'),
        JSON.stringify({ tag, frames }) + '\n')
      await checkpoint('after ' + tag)
    }
    await wait(350)
  }
  assert(reading, 'The historical reading scenario did not run')
  assert.equal(fixture.requests.size, fixture.count + 1, 'Unexpected test chats reached the model')
  assert([...fixture.requests.values()].every(count => count === 1), 'A test chat made a duplicate request')
  const fixtureSha256 = sha256(JSON.stringify(['sandbox.spec.mjs', 'playwright.config.mjs', path.basename(import.meta.filename)]
    .map(name => [name, sha256(fs.readFileSync(path.join(import.meta.dirname, name)))])))
  const result = {
    schema: 1, focus: 'chat-stream-performance', mode, theme, desktop: identity.appVersion, electron: runtime.electron,
    desktopHostSha256: sha256(fs.readFileSync(path.join(dist, 'electron-main.mjs'))), desktopRendererSha256,
    fixtureSha256, archiveSha256, pluginHash, backendSha256, viewport, gpu, samples, reading,
  }
  fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
}
