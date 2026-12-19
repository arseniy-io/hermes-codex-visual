import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// This scenario uses the final ZIP's plugin.js and a disposable gateway. The
// fixture only supplies model capabilities; every click is processed by the
// actual session owner and read back through config.get.
export async function verifyModelSpeedWindow({ page, expect, projectChat, sandbox, screenshot, gatewayLog, fixtureMode }) {
  const chat = page.locator('[data-chat-surface][data-composer-target="main"]:visible')
  await projectChat('Ревью интерфейса').click()
  const pill = chat.locator('[data-slot="composer-surface"] [data-tour="model-pill"]')
  const effort = chat.getByTestId('reasoning-pill')
  await expect(pill).toBeVisible()
  await expect(effort).toBeVisible()
  await expect(pill).toHaveText('GPT-6.2 Sol')

  const geometry = () => pill.evaluate(node => {
    const effortButton = node.nextElementSibling
    const box = node.getBoundingClientRect()
    const labelBox = node.querySelector('span.truncate').getBoundingClientRect()
    const effortBox = effortButton.getBoundingClientRect()
    const effortLabelBox = effortButton.querySelector('span').getBoundingClientRect()
    return {
      modelHeight: box.height, effortHeight: effortBox.height, gap: effortBox.left - box.right,
      modelCenter: labelBox.y + labelBox.height / 2, effortCenter: effortLabelBox.y + effortLabelBox.height / 2,
      modelFont: ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing'].map(x => getComputedStyle(node.querySelector('span.truncate'))[x]),
      effortFont: ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing'].map(x => getComputedStyle(effortButton.querySelector('span'))[x]),
      effortBorder: getComputedStyle(effortButton.querySelector('span')).borderTopWidth,
      modelRadii: [getComputedStyle(node).borderTopLeftRadius, getComputedStyle(node).borderTopRightRadius,
        getComputedStyle(node).borderBottomRightRadius, getComputedStyle(node).borderBottomLeftRadius],
      effortRadii: [getComputedStyle(effortButton).borderTopLeftRadius, getComputedStyle(effortButton).borderTopRightRadius,
        getComputedStyle(effortButton).borderBottomRightRadius, getComputedStyle(effortButton).borderBottomLeftRadius],
      modelColor: getComputedStyle(node).backgroundColor, effortColor: getComputedStyle(effortButton).backgroundColor,
    }
  })
  const idle = await geometry()
  const sharedHover = async () => {
    const { modelColor, effortColor } = await geometry()
    return modelColor === effortColor && modelColor !== idle.modelColor
  }
  assert.equal(idle.modelHeight, idle.effortHeight)
  assert.deepEqual(idle.modelFont, idle.effortFont)
  assert.equal(idle.modelFont[1], '14px')
  assert.equal(idle.modelFont[2], '400')
  assert.equal(idle.modelFont[3], '18px')
  assert.equal(idle.effortBorder, '0px')
  assert.deepEqual(idle.modelRadii, ['14px', '0px', '0px', '14px'])
  assert.deepEqual(idle.effortRadii, ['0px', '14px', '14px', '0px'])
  assert(Math.abs(idle.modelCenter - idle.effortCenter) <= 1)
  assert(Math.abs(idle.gap) <= 1)
  await pill.hover()
  await expect.poll(sharedHover).toBe(true)
  await effort.hover()
  await expect.poll(sharedHover).toBe(true)
  const hovered = await geometry()
  assert.equal(hovered.modelCenter, idle.modelCenter)
  assert.equal(hovered.effortCenter, idle.effortCenter)
  if (fixtureMode === 'responses') {
    const surface = chat.locator('[data-slot="composer-surface"]')
    await screenshot('model-effort-hover.png', { locator: surface })
    // When the model and effort cannot share a fill, the highlighted effort
    // needs the same round corners as a standalone composer control.
    await effort.evaluate(button => {
      const boundary = document.createElement('span')
      boundary.hidden = true
      boundary.setAttribute('data-test-effort-boundary', '')
      button.before(boundary)
    })
    try {
      await effort.hover()
      for (const corner of ['top-left', 'bottom-left', 'top-right', 'bottom-right']) {
        await expect(effort).toHaveCSS(`border-${corner}-radius`, '14px')
      }
      await expect(effort).toHaveCSS('background-color', hovered.effortColor)
      await screenshot('model-effort-standalone-hover.png', { locator: surface })
    } finally {
      await surface.locator('[data-test-effort-boundary]').evaluate(node => node.remove())
    }
  }

  const catalogState = path.join(sandbox.root, 'model-speed-catalog-state')
  const effortMenu = page.locator('[data-slot="dropdown-menu-content"][data-hcv-model-options]:visible')
  const first = effortMenu.locator('[data-hcv-speed-option="fast"]')
  const ultra = effortMenu.locator('[data-hcv-speed-option="ultrafast"]')
  const standard = effortMenu.locator('[data-hcv-standard-speed]')
  const levels = effortMenu.locator('[data-slot="dropdown-menu-radio-item"]:visible')
  const solLevels = ['Low', 'Medium', 'High', 'Extra High']
  const high = effortMenu.getByRole('menuitemradio', { name: 'High', exact: true })
  const extraHigh = effortMenu.getByRole('menuitemradio', { name: 'Extra High', exact: true })
  async function openEfforts() {
    await effort.click()
    await expect(effortMenu).toBeVisible()
  }
  async function closeEfforts() {
    if (await effortMenu.isVisible()) await page.keyboard.press('Escape')
    await expect(effortMenu).not.toBeVisible()
  }

  async function checkOptions(expectedLevels, hasUltrafast) {
    await expect(first).toBeVisible({ timeout: 15000 })
    await expect(effortMenu.locator('[data-hcv-speed-heading]')).toHaveText('Скорость')
    await expect(effortMenu.getByText('Опции', { exact: true })).not.toBeVisible()
    await expect(standard).toBeVisible()
    await expect(standard).toHaveText('Стандартный')
    await expect(first).toHaveText('Быстрый')
    if (hasUltrafast) {
      await expect(ultra).toBeVisible()
      await expect(ultra).toHaveText('Ультрабыстрый')
    } else {
      await expect(ultra).toHaveCount(0)
      await expect(effortMenu.getByRole('switch', { name: /^(?:ультрабыстр(?:ая|ый)|ultrafast)$/iu })).toHaveCount(0)
    }
    await expect(effortMenu.locator('[data-hcv-speed-description]')).toHaveCount(0)
    await expect(effortMenu).not.toContainText(/\d\s*×|на этом маршруте/iu)
    await expect(levels).toHaveText(expectedLevels)
    await expect.poll(() => effortMenu.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1)
    await expect(levels.last()).toBeInViewport({ ratio: 0.99 })
  }

  const catalog = page.locator('[data-slot="dropdown-menu-content"]:has(> [data-slot="dropdown-menu-search"]):visible')
  async function selectModel(name, label) {
    await pill.click()
    await expect(catalog).toHaveAttribute('data-hcv-model-list', '')
    const search = catalog.getByRole('textbox', { name: 'Поиск моделей' })
    if (name === 'gpt-6.1-sol') await screenshot('model-speed-models.png', { locator: catalog })
    await search.fill(name)
    const title = new RegExp('^' + name.replaceAll('.', '\\.').replaceAll('-', '[ -]') + '$', 'i')
    const row = catalog.locator('[data-slot="dropdown-menu-sub-trigger"]').filter({
      has: page.locator('span.min-w-0.truncate:visible').filter({ hasText: title }),
    })
    await expect(row).toBeVisible({ timeout: 30000 })
    await expect(row).not.toHaveAttribute('aria-haspopup', 'menu')
    await row.hover()
    await search.press('ArrowRight')
    await expect(search).toBeFocused()
    await expect(page.locator('[data-slot="dropdown-menu-sub-content"]:visible')).toHaveCount(0)
    await row.click()
    await expect(catalog).not.toBeVisible()
    await expect(pill).toHaveText(label)
  }

  await openEfforts()
  await expect.poll(sharedHover).toBe(true)
  await checkOptions(solLevels, false)
  await screenshot('model-speed-current.png', { locator: effortMenu })

  const ownerDetails = await pill.evaluate(pill => {
    const fiberOf = element => {
      const keys = Object.keys(element)
      let fiber = element[keys.find(key => key.startsWith('__reactFiber$'))]
      const props = element[keys.find(key => key.startsWith('__reactProps$'))]
      if (fiber?.memoizedProps !== props) fiber = fiber?.alternate
      return fiber?.memoizedProps === props ? fiber : null
    }
    const option = document.querySelector('[data-slot="dropdown-menu-content"][data-hcv-model-options] [data-hcv-speed-option="fast"] [role="switch"]')
    let request, profile, ownerConnectionId
    let rowDetails
    for (let fiber = fiberOf(option); fiber; fiber = fiber.return) {
      const props = fiber.memoizedProps
      if (!rowDetails && typeof props?.model === 'string' && typeof props?.provider === 'string' && typeof props?.onSetOptions === 'function') {
        rowDetails = { model: props.model, provider: props.provider, isActive: props.isActive }
      }
      if (typeof props?.profile === 'string' && (typeof props.requestGateway === 'function' || typeof props.request === 'function')) {
        request = props.requestGateway || props.request
        profile = props.profile
        ownerConnectionId = props.ownerConnectionId?.trim()
        break
      }
    }
    let sessionId, current
    for (let fiber = fiberOf(pill); fiber; fiber = fiber.return) {
      for (let dep = fiber.dependencies?.firstContext; dep; dep = dep.next) {
        const view = dep.memoizedValue
        if (typeof view?.$runtimeId?.get === 'function') {
          sessionId = view.$runtimeId.get()
          current = { model: view.$model?.get(), provider: view.$provider?.get(), tier: view.$serviceTier?.get() }
        }
      }
    }
    if (!request || !sessionId) throw new Error('Could not identify this menu owner and its real session')
    window.__hcvTestReadTier = () => request('config.get', { session_id: sessionId, profile, key: 'service_tier' })
    const queryKey = ['model-options', profile.trim() || 'default', sessionId]
    if (ownerConnectionId) queryKey.push('owner', ownerConnectionId)
    return { rowDetails, current, sessionId, profile, queryKey }
  })
  console.log('HCV_MODEL_SPEED_OWNER', JSON.stringify(ownerDetails))
  assert.deepEqual(ownerDetails.rowDetails, { model: 'gpt-6.2-sol', provider: 'openai-codex', isActive: true })
  assert.equal(ownerDetails.current.provider, 'openai-codex')
  assert.equal(ownerDetails.current.model, 'gpt-6.2-sol')
  const readTier = async () => (await page.evaluate(() => window.__hcvTestReadTier())).value
  const gatewayEvents = () => {
    const body = fs.readFileSync(gatewayLog, 'utf8')
    const lines = body.split('\n')
    if (!body.endsWith('\n')) lines.pop()
    return lines.filter(Boolean).map(line => JSON.parse(line))
  }
  const successfulWrites = () => gatewayEvents().filter(entry => entry.method === 'config.set' &&
      entry.params.session_id === ownerDetails.sessionId && entry.params.key === 'fast' && entry.result?.result)
    .map(entry => entry.result.result.value)
  await expect.poll(readTier).toBe('normal')

  // Change the entitlement while the same menu is open. Keep the fixture in
  // sync so subsequent refetches and actual config.set calls see the new tier.
  fs.writeFileSync(catalogState, 'upgraded')
  await expect.poll(() => page.evaluate(queryKey => {
    const client = globalThis.__HERMES_PLUGIN_SDK__.queryClient
    const query = client.getQueryCache().find({ queryKey, type: 'active', exact: true })
    if (!query || query.state.fetchStatus !== 'idle') return false
    const provider = query.state.data?.providers?.find(row => row.slug === 'openai-codex')
    if (provider?.hcv_catalog !== 'ready' || !provider.capabilities?.['gpt-6.2-sol'] ||
        !provider.capabilities['gpt-6.1-sol']) return false
    client.setQueryData(queryKey, data => ({
      ...data,
      providers: data.providers.map(row => row !== provider ? row : ({
        ...row,
        capabilities: {
          ...row.capabilities,
          'gpt-6.2-sol': { ...row.capabilities['gpt-6.2-sol'], ultrafast: true },
          'gpt-6.1-sol': { ...row.capabilities['gpt-6.1-sol'], fast: true, ultrafast: false },
        },
      })),
    }))
    return true
  }, ownerDetails.queryKey)).toBe(true)
  await checkOptions(solLevels, true)
  await high.click()
  await expect(effort).toHaveText('High')
  await closeEfforts()
  await openEfforts()
  await expect(high).toHaveAttribute('aria-checked', 'true')
  if (fixtureMode === 'responses') await screenshot('model-effort-and-speed.png', { locator: effortMenu })
  await extraHigh.click()
  await expect(effort).toHaveText('Extra High')
  await expect(extraHigh).toHaveAttribute('aria-checked', 'true')
  await closeEfforts()
  console.log('HCV_MODEL_SPEED_LAYOUT', JSON.stringify({ idle, hovered }))

  // Clicking the current model closes the catalog without resetting effort.
  await selectModel('gpt-6.2-sol', 'GPT-6.2 Sol')
  await expect(effort).toHaveText('Extra High')
  await openEfforts()
  await checkOptions(solLevels, true)
  await expect.poll(readTier).toBe('normal')
  await expect(extraHigh).toHaveAttribute('aria-checked', 'true')

  const previous = standard.locator('xpath=preceding-sibling::*[starts-with(@role,"menuitem")][1]')
  if (await previous.isVisible()) {
    await previous.focus()
    await page.keyboard.press('ArrowDown')
  } else await standard.focus()
  await expect(standard).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(first).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(standard).toBeFocused()
  await first.click()
  console.log('HCV_MODEL_SPEED_AFTER_FAST_CLICK', JSON.stringify({
    menuVisible: await effortMenu.isVisible(), switchChecked: await first.locator('[role="switch"]').getAttribute('aria-checked').catch(() => null),
    tier: await readTier(),
  }))
  await expect.poll(readTier).toBe('fast')
  await expect(pill).toHaveAttribute('data-hcv-model-speed', 'fast')
  const fastMask = await pill.evaluate(node => getComputedStyle(node, '::before').maskImage)
  assert.notEqual(fastMask, 'none')
  console.log('HCV_MODEL_SPEED_SELECTED fast')
  await ultra.click()
  await expect.poll(readTier).toBe('ultrafast')
  await expect(pill).toHaveAttribute('data-hcv-model-speed', 'ultrafast')
  const ultraMask = await pill.evaluate(node => getComputedStyle(node, '::before').maskImage)
  assert.notEqual(ultraMask, 'none')
  assert.notEqual(ultraMask, fastMask)
  console.log('HCV_MODEL_SPEED_SELECTED ultrafast')
  if (fixtureMode === 'responses') {
    await closeEfforts()
    const composer = chat.locator('[data-slot="composer-surface"]')
    await screenshot('model-speed-ultrafast.png', { locator: composer })
    await openEfforts()
  }
  await standard.press('Enter')
  await expect.poll(readTier).toBe('normal')
  await expect(pill).not.toHaveAttribute('data-hcv-model-speed', /.+/)
  await expect.poll(() => successfulWrites().slice(0, 3)).toEqual(['fast', 'ultrafast', 'normal'])
  console.log('HCV_MODEL_SPEED_SELECTED normal')
  await ultra.click()
  await expect.poll(readTier).toBe('ultrafast')
  console.log('HCV_MODEL_SPEED_SELECTED ultrafast-before-model-change')

  await closeEfforts()
  await selectModel('gpt-6.1-sol', 'GPT-6.1 Sol')
  console.log('HCV_MODEL_SPEED_MODEL gpt-6.1-sol')
  await expect.poll(readTier).toBe('normal')
  await expect(pill).not.toHaveAttribute('data-hcv-model-speed', /.+/)
  await openEfforts()
  await checkOptions([...solLevels, 'Max'], false)
  const maxEffort = effortMenu.getByRole('menuitemradio', { name: 'Max', exact: true })
  await maxEffort.click()
  await expect(maxEffort).toHaveAttribute('aria-checked', 'true')
  await expect(effort).toHaveText('Max')
  await closeEfforts()
  await selectModel('gpt-6.2-sol', 'GPT-6.2 Sol')
  console.log('HCV_MODEL_SPEED_MODEL gpt-6.2-sol')
  // Hermes restores this model's own preset when the catalog supports it.
  await expect.poll(readTier).toBe('ultrafast')
  await expect(pill).toHaveAttribute('data-hcv-model-speed', 'ultrafast')
  await expect(effort).toHaveText('Extra High')
  await openEfforts()
  await checkOptions(solLevels, true)
  await expect(pill).toHaveAttribute('data-hcv-model-speed', 'ultrafast')
  await expect(extraHigh).toHaveAttribute('aria-checked', 'true')
  await expect(ultra.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'true')
  await standard.click()
  await expect.poll(readTier).toBe('normal')
  await expect(ultra.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'false')
  await ultra.click()
  await expect.poll(readTier).toBe('ultrafast')

  async function refreshCatalog(available) {
    const before = gatewayEvents().length
    await pill.click()
    await catalog.getByRole('menuitem', { name: /^(Обновить модели|Refresh models)$/i }).click()
    await expect.poll(() => gatewayEvents().slice(before).some(entry => entry.method === 'model.options' &&
      entry.params.refresh === true && entry.capabilities?.['gpt-6.2-sol']?.fast === available &&
      entry.capabilities?.['gpt-6.2-sol']?.ultrafast === available)).toBe(true)
    if (await catalog.isVisible()) await page.keyboard.press('Escape')
    await expect(catalog).not.toBeVisible()
  }

  // An outage must hide unconfirmed options but still let the user reset a
  // previously active speed. A manual refresh must recover the same session.
  await closeEfforts()
  fs.writeFileSync(catalogState, 'offline')
  try {
    await refreshCatalog(false)
    await expect.poll(async () => {
      const state = await page.evaluate(() => window.__hcvTestReadTier())
      return state.options?.includes('ultrafast') ?? false
    }).toBe(false)
    await openEfforts()
    await expect(effortMenu.locator('[data-hcv-speed-option]:visible')).toHaveCount(0)
    await expect(levels).toHaveCount(0)
    const fallback = effortMenu.getByRole('menuitem', { name: /^(Использовать стандартную скорость|Use standard speed)$/i })
      .or(effortMenu.locator('[data-hcv-standard-speed][aria-checked="false"]:not([aria-disabled="true"])')).first()
    await expect(fallback).toBeVisible()
    await fallback.click()
    await expect.poll(readTier).toBe('normal')
    await expect(pill).not.toHaveAttribute('data-hcv-model-speed', /.+/)
    await expect.poll(() => successfulWrites().at(-1)).toBe('normal')
    console.log('HCV_MODEL_SPEED_SELECTED normal-after-outage')
    await closeEfforts()
  } finally {
    fs.writeFileSync(catalogState, 'upgraded')
  }
  await refreshCatalog(true)
  await openEfforts()
  await checkOptions(solLevels, true)
  await expect(ultra.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'false')
  await expect.poll(readTier).toBe('normal')
  await closeEfforts()
  const events = gatewayEvents()
  const actualOwner = events.find(event => event.method === 'config.set' &&
    event.params.session_id === ownerDetails.sessionId && event.params.key === 'fast' && event.result?.result)
  assert(actualOwner?.pid, 'Expected the real session owner to record its PID')
  assert(events.some(event => event.pid === actualOwner.pid && event.event === 'fixture-installed' &&
    event.isolated && event.mode === fixtureMode),
    'Expected the bounded fixture in the same process that accepted the selection')
  const manifest = new URL('../source/hermes-model-speed/manifest.json', import.meta.url)
  const expectedHelper = JSON.parse(fs.readFileSync(manifest, 'utf8')).helper.candidate
  assert.match(expectedHelper, /^[a-f0-9]{64}$/)
  assert(events.some(event => event.pid === actualOwner.pid && event.event === 'packaged-speed-helper-loaded' &&
    event.sha256 === expectedHelper),
    'The session owner must load the speed helper from the verified ZIP')
  if (fixtureMode === 'responses') {
    assert(events.some(event => event.pid === actualOwner.pid && event.event === 'responses-catalog' && event.account === 'fixture-A'),
      'Expected the owner to warm its synthetic Responses account catalog')
  } else {
    assert(events.some(event => event.pid === actualOwner.pid && event.event === 'fake-app-server-model-list'),
      'Expected the owner to query the synthetic app-server model/list')
  }
  console.log('HCV_MODEL_SPEED_EVIDENCE', JSON.stringify({ mode: fixtureMode,
    syntheticCatalogConfirmed: true, savedSelections: successfulWrites(), finalTier: await readTier() }))
  console.log('HCV_MODEL_SPEED_WINDOW: verified live tier availability, session writes, outage reset and refreshed catalog')
  // model-menu owns the separate Antigravity catalog and its sandbox.
}
