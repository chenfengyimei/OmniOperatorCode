// Exercise the actual menu. Archived release trials may still supply a package
// with buttons in the feed. Neither path can perform an action without the UI.
export async function sessionAction(page, name) {
  const trigger = page.locator('.session-trigger');
  const archived = page.locator('.feed .tools');
  await trigger.or(archived).waitFor();
  if (await archived.isVisible()) return archived.getByRole('button', { name, exact: true });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  return page.locator('#session-actions').getByRole('menuitem', { name, exact: true });
}

export async function sessionActionEnabled(page, name) {
  const action = await sessionAction(page, name);
  const enabled = await action.isEnabled();
  if (await page.locator('#session-actions').isVisible()) await page.keyboard.press('Escape');
  return enabled;
}
