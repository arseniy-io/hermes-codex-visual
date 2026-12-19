// The real Desktop writes each preset and the real Hermes transport sends
// each turn to a loopback receiver. No Kimi account or external calls.
export async function verifyKimiMenu({ page, expect, screenshot, kimiRequests, newChat }) {
  const composer = page.locator('[data-slot="composer-surface"]:visible')
  const modelPill = composer.locator('[data-tour="model-pill"]')
  const effortPill = composer.getByTestId('reasoning-pill')
  const catalog = page.locator('[data-slot="dropdown-menu-content"]:has(> [data-slot="dropdown-menu-search"]):visible')
  const direct = page.locator('[data-slot="dropdown-menu-content"][data-hcv-model-options]:visible')
  const light = /^Low$/
  const high = /^High$/
  const max = /^Max$/

  // The pill can use a short accessible name. Read the actual route from
  // this composer's SessionView, independently of the visible label.
  const selection = () => modelPill.evaluate(node => {
    const key = Object.keys(node).find(key => key.startsWith('__reactFiber$'))
    for (let fiber = node[key]; fiber; fiber = fiber.return) {
      for (let dep = fiber.dependencies?.firstContext; dep; dep = dep.next) {
        const view = dep.memoizedValue
        if (view?.$model?.get && view.$provider?.get) return [view.$provider.get(), view.$model.get()]
      }
    }
    return null
  })

  async function selectModel(id, label) {
    await modelPill.click()
    await expect(catalog).toHaveAttribute('data-hcv-model-list', '')
    await catalog.getByRole('textbox').fill(id)
    const title = page.locator('span.min-w-0.truncate:visible').filter({ hasText: label })
    const row = catalog.locator('[data-slot="dropdown-menu-sub-trigger"]').filter({ has: title })
    await expect(row).toBeVisible()
    await expect(row).not.toHaveAttribute('aria-haspopup', 'menu')
    await row.hover()
    await expect(page.locator('[data-slot="dropdown-menu-sub-content"]:visible')).toHaveCount(0)
    await row.click()
    await expect(catalog).not.toBeVisible()
    await expect.poll(selection).toEqual(['kimi-coding', id])
    await expect(modelPill).toHaveText(label)
  }

  async function openEfforts(withToggle = false) {
    await effortPill.click()
    await expect(direct).toBeVisible()
    await expect(direct.getByRole('menuitemradio')).toHaveCount(3)
    await expect(direct.getByRole('menuitemradio')).toHaveText(['Low', 'High', 'Max'])
    for (const label of [light, high, max]) await expect(direct.getByRole('menuitemradio', { name: label })).toBeVisible()
    await expect(direct.getByRole('switch')).toHaveCount(withToggle ? 1 : 0)
  }

  async function closeEfforts() {
    await page.keyboard.press('Escape')
    await expect(direct).not.toBeVisible()
  }

  async function send(id, model, effort, thinking = null) {
    const prompt = 'HCV_KIMI_CHECK_' + id
    const input = composer.locator('[data-slot="composer-rich-input"]')
    await input.fill(prompt)
    await input.press('Enter')
    await expect.poll(() => kimiRequests.find(row => row.prompt === prompt), { timeout: 15000 })
      .toEqual({ prompt, model, effort, thinking })
    await expect(page.getByText('Подтверждено ' + prompt, { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(composer.getByRole('button', { name: /^(?:Stop|Остановить)$/i })).toHaveCount(0)
  }

  for (const [id, label] of [['k3-256k', /^K3 256K$/], ['k3.1-pro-highspeed', /^K3\.1 Pro Highspeed$/]]) {
    await selectModel(id, label)
    await openEfforts()
    await closeEfforts()
  }
  await selectModel('k3', /^K3$/i)
  await openEfforts()
  await direct.getByRole('menuitemradio', { name: high }).press('ArrowDown')
  await expect(direct.getByRole('menuitemradio', { name: max })).toBeFocused()
  await direct.getByRole('menuitemradio', { name: light }).click()
  await expect(effortPill).toHaveText('Low')
  await closeEfforts()
  await send('K3_LOW', 'k3', 'low')

  await selectModel('k3.1-pro', /^(?:Kimi )?K3\.1 Pro$/i)
  await expect(page.getByText('Подтверждено HCV_KIMI_CHECK_K3_LOW', { exact: true })).toBeVisible()
  await openEfforts()
  await direct.getByRole('menuitemradio', { name: max }).click()
  await expect(effortPill).toHaveText('Max')
  await expect(direct.getByRole('menuitemradio', { name: max })).toHaveAttribute('aria-checked', 'true')
  await screenshot('kimi-code-pro-effort.png', { clip: await direct.boundingBox(), animations: 'allow' })
  await closeEfforts()
  await send('PRO_MAX', 'k3.1-pro', 'max')
  await expect.poll(selection).toEqual(['kimi-coding', 'k3.1-pro'])
  await expect(page.getByText('Подтверждено HCV_KIMI_CHECK_K3_LOW', { exact: true })).toBeVisible()

  await newChat.click()
  await expect(page.getByText('Подтверждено HCV_KIMI_CHECK_PRO_MAX', { exact: true })).toHaveCount(0)
  await selectModel('kimi-for-coding', /^K2\.8 Preview$/)
  await openEfforts(true)
  const toggle = direct.getByRole('switch')
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await closeEfforts()
  await send('PREVIEW_OFF', 'kimi-for-coding', null, 'disabled')

  await openEfforts(true)
  await direct.getByRole('switch').click()
  await expect(direct.getByRole('menuitemradio', { name: max })).toHaveAttribute('aria-checked', 'true')
  await direct.getByRole('menuitemradio', { name: high }).click()
  await expect(direct.getByRole('menuitemradio', { name: high })).toHaveAttribute('aria-checked', 'true')
  await closeEfforts()
  await send('PREVIEW_HIGH', 'kimi-for-coding', 'high')

  // Fixed thinking has no level picker. Switching back must restore the
  // separate button, the K3 levels and the previously selected Low preset.
  await selectModel('kimi-for-coding-highspeed', /^K2\.7 Code Highspeed$/)
  await expect(effortPill).not.toBeVisible()
  await expect(direct).not.toBeVisible()
  await selectModel('k3', /^K3$/i)
  await expect(effortPill).toHaveText('Low')
  await openEfforts()
  await expect(direct.getByRole('menuitemradio', { name: light })).toHaveAttribute('aria-checked', 'true')
  await closeEfforts()
  await send('RETURN', 'k3', 'low')
  await newChat.click()
  console.log('Kimi Desktop moved between native model presets; loopback received low, max, disabled, high and restored low:', JSON.stringify(kimiRequests))
}
