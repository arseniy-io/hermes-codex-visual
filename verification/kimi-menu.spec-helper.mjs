// The real Desktop writes each preset and the real Hermes transport sends
// each turn to a loopback receiver. No Kimi account or external calls.
export async function verifyKimiMenu({ page, expect, screenshot, kimiRequests, newChat }) {
  const composer = page.locator('[data-slot="composer-surface"]:visible')
  const modelPill = composer.locator('[data-tour="model-pill"]')
  const effortPill = composer.getByTestId('reasoning-pill')
  const sub = page.locator('[data-slot="dropdown-menu-sub-content"]:visible')
  const direct = page.locator('[data-slot="dropdown-menu-content"][data-hcv-model-options]:visible')
  const light = /^(Лёгкое|Низкое|Low)$/
  const high = /^(Высокое|High)$/
  const max = /^(Максимум|Max)$/

  async function modelRow(query, label) {
    await modelPill.click()
    const catalog = page.locator('[data-slot="dropdown-menu-content"]:has(> [data-slot="dropdown-menu-search"]):visible')
    await catalog.getByRole('textbox').fill(query)
    const title = page.locator('span.min-w-0.truncate').filter({ hasText: label })
    return catalog.locator('[data-slot="dropdown-menu-sub-trigger"]').filter({ has: title })
  }

  async function checkEfforts(menu) {
    await expect(menu.getByRole('menuitemradio')).toHaveCount(3)
    for (const label of [light, high, max]) await expect(menu.getByRole('menuitemradio', { name: label })).toBeVisible()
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

  const k3 = await modelRow('k3', /^K3$/i)
  await k3.hover()
  await checkEfforts(sub)
  await expect(sub.getByRole('switch')).toHaveCount(0)
  await sub.getByRole('menuitemradio', { name: high }).press('ArrowDown')
  await expect(sub.getByRole('menuitemradio', { name: max })).toBeFocused()
  await sub.getByRole('menuitemradio', { name: light }).click()
  await page.keyboard.press('Escape')
  // Radix may close both the parent and submenu after keyboard dismissal.
  const selected = await k3.isVisible() ? k3 : await modelRow('k3', /^K3$/i)
  await selected.click()
  await expect(modelPill).toContainText('K3')
  await send('K3_LOW', 'k3', 'low')

  const pro = await modelRow('k3.1-pro', /^(?:Kimi )?K3\.1 Pro$/i)
  await pro.locator('span.min-w-0.truncate').click()
  await expect(modelPill).toHaveAttribute('aria-label', /kimi-coding: k3\.1-pro(?:$|\s)/)
  await expect(page.getByText('Подтверждено HCV_KIMI_CHECK_K3_LOW', { exact: true })).toBeVisible()
  await effortPill.click()
  await checkEfforts(direct)
  await expect(direct.getByRole('switch')).toHaveCount(0)
  await direct.getByRole('menuitemradio', { name: max }).click()
  await expect(direct.getByRole('menuitemradio', { name: max })).toHaveAttribute('aria-checked', 'true')
  await screenshot('kimi-code-pro-effort.png')
  await page.keyboard.press('Escape')
  await send('PRO_MAX', 'k3.1-pro', 'max')
  await expect(modelPill).toHaveAttribute('aria-label', /kimi-coding: k3\.1-pro(?:$|\s)/)
  await expect(page.getByText('Подтверждено HCV_KIMI_CHECK_K3_LOW', { exact: true })).toBeVisible()

  await newChat.click()
  await expect(page.getByText('Подтверждено HCV_KIMI_CHECK_PRO_MAX', { exact: true })).toHaveCount(0)
  const preview = await modelRow('kimi-for-coding', /^(?:Kimi[- ]For[- ]Coding|(?:Kimi )?K2\.8 Preview)$/i)
  await preview.locator('span.min-w-0.truncate').click()
  await expect(modelPill).toHaveAttribute('aria-label', /kimi-coding: kimi-for-coding(?:$|\s)/)
  await effortPill.click()
  await checkEfforts(direct)
  const toggle = direct.getByRole('switch')
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await page.keyboard.press('Escape')
  await send('PREVIEW_OFF', 'kimi-for-coding', null, 'disabled')

  await effortPill.click()
  await direct.getByRole('switch').click()
  await expect(direct.getByRole('menuitemradio', { name: max })).toHaveAttribute('aria-checked', 'true')
  await direct.getByRole('menuitemradio', { name: high }).click()
  await expect(direct.getByRole('menuitemradio', { name: high })).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await send('PREVIEW_HIGH', 'kimi-for-coding', 'high')

  const fixed = await modelRow('kimi-for-coding-highspeed', /(?:Highspeed|High Speed)/i)
  await fixed.hover()
  await expect(sub.getByRole('menuitemradio')).toHaveCount(0)
  await expect(sub.getByText('Размышления всегда включены')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await newChat.click()
  console.log('Kimi Desktop moved between native model presets; loopback received low, max, disabled and high:', JSON.stringify(kimiRequests))
}
