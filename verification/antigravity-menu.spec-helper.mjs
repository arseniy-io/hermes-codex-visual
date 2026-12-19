import fs from 'node:fs'
import path from 'node:path'

const modelSets = [
  ['gemini-4-neon', 'Gemini 4 Neon', ['high', 'xhigh', 'medium', 'low']],
  ['gemini-4-carbon', 'Gemini 4 Carbon', ['medium', 'high', 'low']],
  ['gemini-4-argon', 'Gemini 4 Argon', ['medium', 'high', 'low']],
  ['gemini-4-hydrogen', 'Gemini 4 Hydrogen', ['high', 'xhigh', 'medium', 'low']],
]
const efforts = (family, label, levels) => levels.map(effort => ({
  id: family + '-' + effort, label: label + ' (' + effort[0].toUpperCase() + effort.slice(1) + ')',
}))
export const catalog = [
  ...modelSets.flatMap(([id, label, levels]) => efforts(id, label, levels)),
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
  { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)' },
  ...efforts('gemini-3.8-flash', 'Gemini 3.8 Flash', ['high', 'medium', 'low']),
  ...efforts('claude-opus-5-5', 'Claude Opus 5.5', ['low', 'medium', 'high']),
  ...efforts('claude-sonnet-5-5', 'Claude Sonnet 5.5', ['low', 'medium', 'high']),
  { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' },
]

const legacyModels = [...new Set(catalog.map(({ id }) => id.startsWith('gemini-') ? id.replace(/-(low|medium|high)$/, '') : id))]

export function seedAntigravity(sandbox) {
  const folder = path.join(sandbox.hermesHome, 'plugins', 'antigravity-oauth')
  fs.mkdirSync(folder, { recursive: true })
  const listing = path.join(folder, 'models.tsv')
  fs.writeFileSync(listing, catalog.map(({ id, label }) => id + '\t' + label).join('\n') + '\n')
  const command = path.join(folder, 'fixture-agy.cmd')
  fs.writeFileSync(command, '@echo off\r\nif not "%~1"=="models" exit /b 2\r\ntype "' + listing + '"\r\n')
  fs.writeFileSync(path.join(folder, 'plugin.yaml'), 'name: antigravity-oauth\nversion: 1.0.0\nkind: model-provider\n')
  fs.writeFileSync(path.join(folder, '__init__.py'), [
    'from providers import register_provider',
    'from providers.base import ProviderProfile',
    'class FixtureAntigravity(ProviderProfile):',
    '    def fetch_models(self, **kwargs): return ' + JSON.stringify(legacyModels),
    '    def setup_status(self, **kwargs): return {"available": True, "logged_in": True}',
    'register_provider(FixtureAntigravity(name="antigravity-oauth", display_name="Google Antigravity (OAuth)",',
    '    auth_type="external_process", api_mode="chat_completions", base_url="agy://local",',
    '    process_command=' + JSON.stringify(command) + '))',
    '',
  ].join('\n'))
}

export async function verifyAntigravityModels({ page, expect, screenshot, sandbox }) {
  const composer = page.locator('[data-slot="composer-surface"]:visible')
  const pill = composer.locator('[data-tour="model-pill"]')
  const list = page.locator('[data-slot="dropdown-menu-content"]:has(> [data-slot="dropdown-menu-search"]):visible')
  const model = key => list.locator('[data-hcv-antigravity-model="' + key + '"]')
  const submenu = page.locator('[data-slot="dropdown-menu-sub-content"]:visible')
  const search = list.getByRole('textbox', { name: 'Поиск моделей' })
  const effort = composer.getByTestId('reasoning-pill')
  const options = page.locator('[data-slot="dropdown-menu-content"][data-hcv-model-options]:visible')
  const levels = options.getByRole('menuitemradio')
  const close = async () => {
    await page.keyboard.press('Escape')
    await expect(options).toHaveCount(0)
    await expect(list).toHaveCount(0)
  }
  const selected = row => row.locator(':scope > .codicon-check')
  const readModel = () => pill.evaluate(node => {
    const key = Object.keys(node).find(key => key.startsWith('__reactFiber$'))
    for (let fiber = node[key]; fiber; fiber = fiber.return) {
      for (let dep = fiber.dependencies?.firstContext; dep; dep = dep.next) {
        const view = dep.memoizedValue
        if (typeof view?.$model?.get === 'function') return [view.$model.get(), view.$provider.get()]
      }
    }
    return null
  })
  const open = async () => {
    if (!(await list.isVisible())) await pill.click()
    await expect(list).toBeVisible()
  }

  await open()
  await expect(list.locator('[data-hcv-antigravity-model]')).toHaveCount(9)
  await expect(model('claude-sonnet-5-5').getByText('Claude Sonnet 5.5', { exact: true })).toBeVisible()
  await expect(model('gemini-4-neon').getByText('Gemini 4 Neon', { exact: true })).toBeVisible()
  await expect(list.getByText('Mock Variant', { exact: true })).toBeVisible()
  await screenshot('antigravity-groups.png', { clip: await list.boundingBox(), animations: 'allow' })

  const refreshSamples = await list.evaluate(async (menu, rawModels) => {
    const client = globalThis.__HERMES_PLUGIN_SDK__.queryClient
    const provider = data => data?.providers?.find(row => row.slug === 'antigravity-oauth')
    const query = client.getQueryCache().findAll({ queryKey: ['model-options'] })
      .find(entry => provider(entry.state.data)?.models.length === 9)
    if (!query) throw new Error('The open catalog did not have its grouped provider')
    const familyRows = () => ['gemini-pro-orchestrator', 'claude-opus-5-5', 'gemini-3.8-flash']
      .map(key => menu.querySelector('[data-hcv-antigravity-model="' + key + '"]'))
    const originalRows = familyRows()
    if (originalRows.some(row => !row)) throw new Error('The refresh sample was missing a family')
    const titleOf = row => row?.querySelector(':scope > span > span.min-w-0.truncate:not([data-hcv-antigravity-hide])')
    const originalTitles = originalRows.map(titleOf)
    const visibleLabels = originalTitles.map(node => node?.textContent)
    const initialTop = originalRows.map(row => row.getBoundingClientRect().top)
    let removedTitles = 0
    let removedRows = 0
    const removals = new MutationObserver(records => {
      for (const record of records) {
        for (const removed of record.removedNodes) {
          removedRows += originalRows.filter(row => removed === row || removed.contains(row)).length
          removedTitles += originalTitles.filter(node => node && (removed === node || removed.contains(node))).length
        }
      }
    })
    removals.observe(menu, { childList: true, subtree: true })
    const modelCounts = []
    let sameRows = true
    let sameTitles = true
    let maxShift = 0
    try {
      for (let update = 0; update < 3; update++) {
        // Simulate the native refresh path publishing the legacy provider
        // again while the user is resting over the already grouped menu.
        client.setQueryData(query.queryKey, data => ({
          ...data, providers: data.providers.map(row =>
            row.slug === 'antigravity-oauth' ? { ...row, models: [...rawModels] } : row),
        }))
        modelCounts.push(provider(query.state.data).models.length)
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        sameRows &&= familyRows().every((row, index) => row === originalRows[index])
        sameTitles &&= originalRows.every((row, index) => titleOf(row) === originalTitles[index])
        maxShift = Math.max(maxShift, ...originalRows.map((row, index) =>
          Math.abs(row.getBoundingClientRect().top - initialTop[index])))
      }
    } finally {
      removals.disconnect()
    }
    return { modelCounts, sameRows, maxShift, removedRows, sameTitles, removedTitles, visibleLabels }
  }, legacyModels)
  expect(refreshSamples).toEqual({
    modelCounts: [9, 9, 9], sameRows: true, maxShift: 0, removedRows: 0,
    sameTitles: true, removedTitles: 0, visibleLabels: ['Orchestrator', 'Claude Opus 5.5', 'Gemini 3.8 Flash'],
  })
  console.log('HCV_ANTIGRAVITY_REFRESH_STABILITY', JSON.stringify(refreshSamples))

  // A legacy exact ID resolves to its family. Native stars stay hidden during search.
  await search.fill('claude-sonnet-5-5-low')
  await expect(model('claude-sonnet-5-5')).toHaveCount(1)
  const star = model('claude-sonnet-5-5').locator('button[aria-pressed]')
  await expect(star).toHaveCSS('display', 'none')
  await search.fill('')
  await expect(star).toHaveCSS('display', 'none')
  await expect(list.locator('[data-hcv-antigravity-model]')).toHaveCount(9)

  const neon = model('gemini-4-neon')
  const pick = async (row, family) => {
    await row.click()
    await expect(list).toHaveCount(0)
    await expect.poll(readModel).toEqual([expect.stringMatching('^' + family + '(?:-|$)'), 'antigravity-oauth'])
    await effort.click()
    await expect(options).toBeVisible()
    await expect(options.getByRole('switch')).toHaveCount(0)
    await expect(options.locator('[data-hcv-speed-option]:visible')).toHaveCount(0)
  }
  const shortLevels = ['Low', 'Medium', 'High']
  const allLevels = [...shortLevels, 'Extra High']
  for (const [family, expected] of [['gemini-4-carbon', shortLevels], ['gemini-4-hydrogen', allLevels]]) {
    await pick(model(family), family)
    await expect(levels).toHaveText(expected)
    await close()
    await open()
  }
  await pick(neon, 'gemini-4-neon')
  await expect.poll(readModel).toEqual(['gemini-4-neon-medium', 'antigravity-oauth'])
  await expect(levels).toHaveText(allLevels)
  const extra = options.getByRole('menuitemradio', { name: 'Extra High', exact: true })
  await extra.click()
  await expect.poll(readModel).toEqual(['gemini-4-neon-xhigh', 'antigravity-oauth'])
  await expect(extra).toHaveAttribute('aria-checked', 'true')
  await expect(effort).toHaveText('Extra High')
  await expect(pill).not.toContainText(/(?:Medium|High|Xhigh)/i)
  await screenshot('gemini-neon-efforts.png', { clip: await options.boundingBox(), animations: 'allow' })
  await close()
  await open()
  await expect(selected(neon)).toBeVisible()
  await search.fill('high')
  await expect(neon).toHaveCount(1)
  await close()
  await effort.click()
  const high = options.getByRole('menuitemradio', { name: 'High', exact: true })
  await high.press('Enter')
  await expect.poll(readModel).toEqual(['gemini-4-neon-high', 'antigravity-oauth'])
  await expect(high).toHaveAttribute('aria-checked', 'true')
  await close()

  await open()
  await search.fill('Orchestrator')
  const orchestrator = model('gemini-pro-orchestrator')
  await expect(orchestrator).toHaveCount(1)
  await pick(orchestrator, 'gemini-pro-orchestrator')
  await expect(levels).toHaveCount(3)
  await expect(options.getByRole('menuitemradio', { name: 'Neon', exact: true })).toBeVisible()
  await screenshot('antigravity-orchestrator.png', { clip: await options.boundingBox(), animations: 'allow' })
  await options.getByRole('menuitemradio', { name: 'Argon', exact: true }).click()
  await expect.poll(readModel).toEqual(['gemini-pro-orchestrator-argon', 'antigravity-oauth'])
  await expect(pill).toHaveText('Orchestrator')
  await expect(effort).toHaveText('Argon')
  await close()
  await open()
  await expect(selected(orchestrator)).toBeVisible()
  await close()
  // Earlier chats can each keep their own copy of the restored native catalog.
  await expect.poll(() => page.evaluate(() => {
    const sizes = globalThis.__HERMES_PLUGIN_SDK__.queryClient.getQueryCache()
      .findAll({ queryKey: ['model-options'] })
      .map(query => query.state.data?.providers?.find(provider => provider.slug === 'antigravity-oauth')?.models?.length)
      .filter(Boolean)
    return [...new Set(sizes)]
  })).toEqual([17])

  // The fixture connector still reports its old shortlist. Only the new CLI
  // catalog decides which planners and levels still exist.
  const filename = path.join(sandbox.hermesHome, 'plugins', 'antigravity-oauth', 'models.tsv')
  const refresh = async () => {
    const button = list.getByRole('menuitem', { name: 'Обновить модели' })
    await button.click()
    // CLI and native model.options refresh independently. Wait for the
    // latter to publish its provider rows before adding fixture data.
    await expect(button).toBeEnabled({ timeout: 30000 })
  }
  fs.writeFileSync(filename, catalog.filter(({ id }) => !id.includes('argon') && !id.endsWith('-xhigh'))
    .map(({ id, label }) => id + '\t' + label).join('\n') + '\n')
  await open()
  await refresh()
  await expect(model('gemini-4-argon')).toHaveCount(0)
  await expect(orchestrator).toHaveCount(1)
  await pick(orchestrator, 'gemini-pro-orchestrator')
  await expect(levels).toHaveCount(2)
  await expect(options.getByRole('menuitemradio', { name: 'Argon', exact: true })).toHaveCount(0)
  await close()
  await open()
  await pick(neon, 'gemini-4-neon')
  await expect(levels).toHaveText(shortLevels)
  await close()
  await open()
  fs.writeFileSync(filename, '')
  await refresh()
  await expect(list.locator('[data-hcv-antigravity-model]')).toHaveCount(0)
  await close()
  await effort.click()
  await expect(options.getByText('Каталог Antigravity недоступен')).toBeVisible()
  await expect(levels).toHaveCount(0)
  await close()

  // The actual status chip is wrapped in Tip asChild. Let the host mount
  // it from quota data, in the same list as both agy routes and GPT speed.
  const live = [
    ...catalog.filter(({ id }) => !id.includes('argon') && !id.includes('flash')),
    ...efforts('gemini-helium', 'Gemini Helium', ['high', 'xhigh', 'medium', 'low']),
  ]
  fs.writeFileSync(filename, live.map(({ id, label }) => id + '\t' + label).join('\n') + '\n')
  await open()
  await refresh()
  await expect(model('gemini-helium')).toHaveCount(1)
  await list.evaluate(() => {
    const client = globalThis.__HERMES_PLUGIN_SDK__.queryClient
    const query = client.getQueryCache().findAll({ queryKey: ['model-options'] }).find(entry =>
      entry.state.data?.providers?.some(row => row.slug === 'antigravity-oauth' && row.models.includes('gemini-helium-medium')))
    const sol = 'gpt-6.1-sol-900k'
    client.setQueryData(query.queryKey, data => ({
      ...data,
      providers: [
        { name: 'agy-gemini', slug: 'custom:agy-gemini', models: ['gemini-4-neon-medium', 'gemini-4-neon-high'] },
        { name: 'ChatGPT or Codex Subscription', slug: 'openai-codex', models: [sol],
          capabilities: { [sol]: { reasoning: true, fast: true, ultrafast: false } },
          usage: { windows: [{ label: 'Weekly', used_percent: 100, resets_at: new Date(Date.now() + 86400000).toISOString() }] } },
        ...data.providers.filter(row => row.slug !== 'openai-codex'),
      ],
    }))
  })
  const bridge = list.locator('[data-slot="dropdown-menu-group"]').filter({
    has: page.locator('[data-hcv-provider-label="Gemini"]'),
  })
  await expect(bridge.locator('[data-hcv-antigravity-model]')).toHaveCount(5)
  const chip = list.locator('[class~="group/label"] > [data-slot="tooltip-trigger"].tabular-nums').filter({ hasText: '0%' })
  await expect(chip).toHaveCount(1)
  await expect(chip).toHaveCSS('display', 'none')
  const localNeon = bridge.locator('[data-hcv-antigravity-model="gemini-4-neon"]')
  const sol = list.locator('[data-slot="dropdown-menu-sub-trigger"]').filter({ hasText: /GPT[- ]6\.1[- ]sol[- ]900k/i })
  await search.click()
  await bridge.evaluate(group => { group.parentElement.scrollTop = 0 })
  const headers = list.locator('[class~="group/label"] > span.truncate')
  await expect.poll(() => headers.evaluateAll(nodes => nodes.slice(0, 2).map(node => node.dataset.hcvProviderLabel))).toEqual(['GPT', 'Gemini'])
  await expect(localNeon).toBeInViewport({ ratio: 0.99 })
  await expect(sol).toBeInViewport({ ratio: 0.99 })
  for (const row of [sol, ...['gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-4-neon']
    .map(key => bridge.locator('[data-hcv-antigravity-model="' + key + '"]'))]) {
    await row.hover({ position: { x: 48, y: 14 } })
    await expect(row).toHaveAttribute('data-state', 'closed')
    await expect(search).toBeFocused()
    await expect(row.locator(':scope > .codicon-chevron-right')).toBeHidden()
  }
  await page.waitForTimeout(220)
  await expect(submenu).toHaveCount(0)
  await screenshot('agy-gemini-list.png', { clip: await list.boundingBox(), animations: 'allow' })
  await localNeon.click()
  await expect(list).toHaveCount(0)
  await expect.poll(readModel).toEqual([expect.stringMatching(/^gemini-4-neon-/), expect.stringMatching(/^(custom:)?agy-gemini$/)])
  await effort.click()
  await expect(levels).toHaveText(allLevels)
  await expect(options.getByRole('switch')).toHaveCount(0)
  await expect(options.locator('[data-hcv-speed-option]:visible')).toHaveCount(0)
  await screenshot('agy-gemini-neon.png', { animations: 'allow' })
  await extra.click()
  await expect.poll(readModel).toEqual(['gemini-4-neon-xhigh', expect.stringMatching(/^(custom:)?agy-gemini$/)])
  await expect(effort).toHaveText('Extra High')
  await expect(extra).toHaveAttribute('aria-checked', 'true')
  await close()
  console.log('HCV_AGY_GEMINI: GPT then Gemini, four Gemini families and planner, quota hidden, no side menu, separate Neon efforts')
  console.log('HCV_ANTIGRAVITY_MODEL_CATALOG: 27 variants in 9 native rows, exact Gemini 4 and Orchestrator IDs, catalog refresh and fallback')
}
