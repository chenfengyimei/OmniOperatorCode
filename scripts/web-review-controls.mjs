// Source clients group verification and delivery behind one control. Older
// packaged fixtures expose the same actions directly under the patch.
export async function reviewControls(page, show = true, activate = (button) => button.click()) {
  const controls = page.locator('.review-files:visible .delivery-toggle');
  await page
    .locator('.inspector .review-files:visible,.inspector .patch:visible,.inspector .contents:visible')
    .first()
    .waitFor();
  if ((await controls.count()) && (await controls.first().getAttribute('aria-expanded')) !== String(show))
    await activate(controls.first());
}
