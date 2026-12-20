export async function openViewMenu(page) {
  const popup = page.locator('[data-hcv-window-menu-content="view"][data-state="open"]')
  if (!await popup.isVisible()) await page.locator('[data-hcv-menu-button="view"]').click()
  await popup.waitFor({ state: 'visible' })
  return popup
}

export async function toggleSummary(page, key) {
  const trigger = page.locator('[data-hcv-context-toggle]')
  const item = await trigger.isVisible() ? trigger :
    (await openViewMenu(page)).getByRole('menuitemcheckbox', { name: /^(Сводка|Summary)$/ })
  if (key) await item.press(key)
  else await item.click()
}
