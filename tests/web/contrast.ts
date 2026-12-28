/// <reference lib="dom" />
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { Locator, Page } from 'playwright-core';

export const filename = '功能验证workbench-'.repeat(9) + 'sample.ts';
export const contents = Array.from({ length: 210 }, (_, i) => 'export const x' + i + ' = 1;').join('\n');

// Computed sRGB only. Refuse unsupported backgrounds instead of assuming white.
function rgb(value: string) {
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(value);
  assert(match, `Unsupported color ${value}`);
  const channels = match.slice(1, 4).map(Number);
  const alpha = Number(match[4] ?? 1);
  assert(channels.every((x) => x >= 0 && x <= 255) && alpha >= 0 && alpha <= 1);
  return { channels, alpha };
}

function luminance(channels: number[]) {
  const linear = channels.map((code) => {
    const c = code / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return linear.reduce((sum, c, i) => sum + c * ([0.2126, 0.7152, 0.0722][i] ?? 0), 0);
}

export function ratio(ink: string, surface: string, opacity = 1) {
  const { channels, alpha } = rgb(ink);
  const background = rgb(surface);
  assert(background.alpha === 1 && opacity >= 0 && opacity <= 1);
  const a = alpha * opacity;
  const top = luminance(channels.map((x, i) => x * a + (background.channels[i] ?? 0) * (1 - a)));
  const bottom = luminance(background.channels);
  return (Math.max(top, bottom) + 0.05) / (Math.min(top, bottom) + 0.05);
}

async function sample(element: Locator, part: 'text' | 'placeholder' | 'border' | 'outline') {
  await element.waitFor({ state: 'visible' });
  const color = await element.evaluate((el, kind) => {
    const style = getComputedStyle(el);
    const hint = kind === 'placeholder' ? getComputedStyle(el, '::placeholder') : null;
    if (hint && !el.matches(':placeholder-shown')) throw Error('Expected visible placeholder');
    const ink =
      hint?.color ??
      (kind === 'outline' ? style.outlineColor : kind === 'border' ? style.borderTopColor : style.color);
    const edge = kind === 'border' ? style.borderTopStyle : kind === 'outline' ? style.outlineStyle : null;
    if (kind === 'outline' && el !== document.activeElement) throw Error('Expected keyboard focus');
    const width =
      kind === 'border'
        ? parseFloat(style.borderTopWidth)
        : kind === 'outline'
          ? parseFloat(style.outlineWidth)
          : null;
    const missing = edge !== null && (edge === 'none' || edge === 'hidden' || !width);
    // A border separates two surfaces. Use the weaker of the two contrasts.
    let inside = '',
      outside = '';
    for (let parent: Element | null = el; parent; parent = parent.parentElement) {
      const css = getComputedStyle(parent);
      if (css.opacity !== '1') throw Error('Translucent ancestor');
      if (outside || (inside && !edge)) continue;
      if (css.backgroundImage !== 'none') throw Error('Non-solid background');
      if (css.backgroundColor === 'rgba(0, 0, 0, 0)' || css.backgroundColor === 'transparent') continue;
      inside ||= css.backgroundColor;
      if (parent !== el) outside = css.backgroundColor;
    }
    const surfaces =
      kind === 'border'
        ? [inside, outside]
        : kind === 'outline' && parseFloat(style.outlineOffset) >= 0
          ? [outside]
          : [inside];
    return { ink, surfaces, opacity: Number(hint?.opacity ?? 1), missing };
  }, part);
  if (color.missing) return 0;
  return Math.min(...color.surfaces.map((s) => ratio(color.ink, s, color.opacity)));
}

async function shortest(buttons: Locator, expected: number) {
  const sizes = await buttons.evaluateAll((elements) =>
    elements.map((e) => {
      const rect = e.getBoundingClientRect();
      return Math.min(rect.width, rect.height);
    }),
  );
  assert.equal(sizes.length, expected);
  return Math.min(...sizes);
}

async function focusedAtCenter(control: Locator) {
  return control.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    // Firefox can omit :focus-visible after a pointer-to-keyboard transition.
    // Check the actual focused node, hit target and rendered outline instead.
    return (
      el === document.activeElement && el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    );
  });
}

async function indicator(button: Locator) {
  return (await focusedAtCenter(button)) ? sample(button, 'outline') : 0;
}

export async function messageFocusContrast(field: Locator) {
  if (!(await focusedAtCenter(field))) return 0;
  const singleBorder = await field.evaluate((el) => {
    const css = getComputedStyle(el);
    return el.matches('.composer > textarea') && css.outlineStyle === 'none' && css.borderWidth === '0px';
  });
  assert(singleBorder, 'The message field must not draw a second frame inside the composer');
  return sample(field.locator('..'), 'border');
}

export async function checkBoardOverview(page: Page) {
  const tabs = page.locator('.wb-tabs button');
  const metrics = page.locator('.wb-metrics > button');
  const primary = page.locator('.wb-cta .primary');
  const status = page.locator('.wb-kicker .wb-state');
  await status.waitFor();
  const size = Math.min(await shortest(tabs, 6), await shortest(metrics, 3), await shortest(primary, 1));
  assert(size >= 24, 'Overview action targets');
  // Check actual solid control surfaces. Do not substitute a flat color for the hero gradient.
  const text = Math.min(
    await sample(tabs.first(), 'text'),
    await sample(tabs.nth(1), 'text'),
    await sample(metrics.first().locator('small'), 'text'),
    await sample(primary, 'text'),
    await sample(status, 'text'),
  );
  assert(text >= 4.5, 'Overview control text');
  await tabs.first().focus();
  await page.keyboard.press('Tab');
  const focus = await indicator(tabs.nth(1));
  assert(focus >= 3, 'Keyboard focus must reach Activity and remain visible');
  await page.keyboard.press('Shift+Tab');
  assert(await tabs.first().evaluate((el) => document.activeElement === el));
  return { size, text, focus };
}

async function navigate(page: Page, line: Locator) {
  const buttons = page.locator('.code button');
  assert.equal(await buttons.count(), 200);
  const stops = () =>
    buttons.evaluateAll((rows) => rows.filter((row) => (row as HTMLElement).tabIndex === 0).length);
  await line.focus();
  const codeFocus = await indicator(line);
  const tabStops = await stops();
  const moves: [string, number][] = [
    ['ArrowUp', 1],
    ['ArrowDown', 2],
    ['End', 200],
    ['ArrowDown', 200],
    ['ArrowUp', 199],
    ['Home', 1],
  ];
  let correct = true;
  for (const [key, expected] of moves) {
    await page.keyboard.press(key);
    const current = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    if (current !== 'L' + expected) correct = false;
  }
  await page.keyboard.press('Tab');
  const exited = await page.evaluate(() => !document.activeElement?.closest('.code'));
  const lineNavigation = Number(correct && tabStops === 1 && (await stops()) === 1 && exited);
  await page.locator('.files article footer button').last().press('Enter');
  const next = page.locator('#line-201.highlight button');
  await next.waitFor();
  assert.equal(await buttons.count(), 10);
  const pageFocus = await indicator(next);
  await next.press('End');
  const endFocus = await indicator(page.locator('#line-210 button'));
  const start = page.locator('.quote-range input').first();
  await start.fill('205');
  // Older builds briefly re-used the previous page of rows for a new highlight.
  // Compare the actual response and its rendered selection on both versions.
  const [reply] = await Promise.all([
    page.waitForResponse(async (r) => {
      const req = r.request();
      if (req.method() !== 'POST' || r.url() !== new URL('/workbench/v1', page.url()).href) return false;
      // Playwright's Firefox BiDi transport omits POST bodies. Identify this
      // response by its exact fixture and page instead of matching any POST.
      if (req.postData() !== null) return req.postDataJSON()?.body?.action === 'source';
      const data = (await r.json()).result;
      return (
        data?.digest === createHash('sha256').update(contents).digest('hex') &&
        data.items?.length === 10 &&
        data.items[0] === 'export const x200 = 1;'
      );
    }),
    start.press('Enter'),
  ]);
  assert(reply.ok());
  assert.equal((await reply.json()).result.items[4], 'export const x204 = 1;');
  const selected = page.locator('#line-205.highlight button');
  await selected.waitFor();
  const jumpFocus = await indicator(selected);
  const jumpText = await sample(selected, 'text');
  return { codeFocus, tabStops, lineNavigation, pageFocus, endFocus, jumpFocus, jumpText };
}

async function checkPath(page: Page) {
  const header = page.locator('.files article header');
  const summary = header.locator('summary');
  const pathDisclosure = await summary.count();
  if (pathDisclosure) {
    await summary.press('Enter');
    await header.locator('details[open] p').waitFor();
    assert.equal(await header.locator('p').textContent(), 'src/' + filename);
    const digest = createHash('sha256').update(contents).digest('hex');
    if (await page.locator('.conversation-view, .wb-sub').count()) {
      assert.equal(await summary.locator('b').textContent(), 'src/' + filename);
      assert(!(await header.textContent())?.includes(digest.slice(0, 10)));
    } else {
      assert.equal(await header.locator('code').textContent(), digest);
      assert.equal(await header.locator('small').textContent(), digest.slice(0, 10));
    }
    assert(await header.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await summary.press('Enter');
    await header.locator('details[open]').waitFor({ state: 'detached' });
  } else {
    assert.equal(await header.locator('b').textContent(), 'src/' + filename);
  }
  const codeHeight = await page.locator('.code').evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
  });
  return { codeHeight, pathDisclosure };
}

export async function contrast(page: Page, en: boolean) {
  const dark = await page.evaluate(() => matchMedia('(prefers-color-scheme:dark)').matches);
  assert.equal(await page.evaluate(() => matchMedia('(forced-colors:active)').matches), false);
  const initial = dark ? 'dark' : 'light';
  const alternate = dark ? 'light' : 'dark';
  const first = await measure(page, en, initial);
  await page.getByRole('button', { name: 'Theme', exact: true }).press('Enter');
  return [first, await measure(page, en, alternate)];
}

export async function themeFrames(page: Page, en: boolean) {
  const selected = page.locator('.composer .seg button[aria-pressed=true]');
  await selected.waitFor();
  const button = page.getByRole('button', { name: 'Theme', exact: true });
  const results = [];
  for (let direction = 0; direction < 2; direction++) {
    const { theme, initial, rows } = await button.evaluate(async (toggle) => {
      if (matchMedia('(prefers-reduced-motion:reduce)').matches) throw Error('Expected normal motion');
      const initial = document.documentElement.dataset['theme'];
      const next = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
      const active = document.querySelector('.composer .seg button[aria-pressed=true]');
      const other = document.querySelector('.composer .seg button[aria-pressed=false]');
      if (!active || !other || !active.parentElement) throw Error('Missing mode controls');
      const segment = getComputedStyle(active.parentElement);
      const on = getComputedStyle(active);
      const off = getComputedStyle(other);
      await next();
      if (!(toggle instanceof HTMLButtonElement)) throw Error('Missing theme button');
      toggle.click();
      const start = performance.now();
      const rows = [];
      let first: number | undefined;
      for (;;) {
        const t = await next();
        if (t - start > 3000) throw Error('Theme change timeout');
        if (document.documentElement.dataset['theme'] === initial) continue;
        first ??= t;
        rows.push({
          active: on.color,
          bg: on.backgroundColor,
          border: on.borderTopColor,
          mode: off.color,
          bar: segment.backgroundColor,
        });
        if (t - first >= 220) break;
      }
      return { theme: document.documentElement.dataset['theme'], initial, rows };
    });
    assert.equal(theme, initial === 'light' ? 'dark' : 'light');
    const samples = rows.map((s) => ({
      selected: ratio(s.active, s.bg),
      mode: ratio(s.mode, s.bar),
      edge: Math.min(ratio(s.border, s.bg), ratio(s.border, s.bar)),
    }));
    assert(samples.length >= 3);
    const failed = samples.filter(
      (s) => s.selected < limits.selected || s.mode < limits.mode || s.edge < limits.selectedEdge,
    ).length;
    results.push({
      width: page.viewportSize()?.width,
      language: en ? 'en' : 'zh',
      theme,
      frames: samples.length,
      failed,
      selected: Math.min(...samples.map((s) => s.selected)),
      mode: Math.min(...samples.map((s) => s.mode)),
      edge: Math.min(...samples.map((s) => s.edge)),
    });
  }
  return results;
}

async function measure(page: Page, en: boolean, theme: 'light' | 'dark') {
  await page.locator(`html[lang="${en ? 'en' : 'zh-CN'}"][data-theme="${theme}"]`).waitFor();
  const field = page.getByRole('textbox', { name: en ? 'Message' : '消息', exact: true });
  const mode = page.locator('.composer .seg button[aria-pressed=true]');
  const search = page.locator('input[data-search]');
  const editor = page.locator('.composer');
  const width = page.viewportSize()?.width;
  await field.waitFor();
  assert(
    await editor.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1,
    ),
  );
  const context = page.locator('.composer .context-trigger');
  const hasMenu = await context.isVisible();
  await page.getByRole('button', { name: 'Theme', exact: true }).focus();
  const border = () => editor.evaluate((el) => getComputedStyle(el).borderTopColor);
  const idleBorder = await border();
  const result = {
    theme,
    language: en ? 'en' : 'zh',
    width,
    messageHint: await sample(field, 'placeholder'),
    messageEdge: await sample(editor, 'border'),
    selected: await sample(mode, 'text'),
    selectedEdge: await sample(mode, 'border'),
    mode: await sample(page.locator('.composer .seg button[aria-pressed=false]').first(), 'text'),
    modeSize: await shortest(page.locator('.composer .seg button'), 3),
    toolSize: await shortest(page.locator('.top button:visible'), width === 320 ? 4 : 3),
    actionSize: await shortest(page.locator('.composer .bar > button'), hasMenu ? 3 : 2),
  };
  await field.focus();
  const messageFocus = await messageFocusContrast(field);
  assert.notEqual(await border(), idleBorder, 'The outer border must show message focus');
  await page.keyboard.press('Control+k');
  await search.waitFor();
  const quickHint = await sample(search, 'placeholder');
  const quickEdge = await sample(search, 'border');
  const quickFocus = await sample(search, 'outline');
  const quickSize = await shortest(page.locator('dialog .seg button'), 2);
  await page.keyboard.press('Escape');
  if (hasMenu) {
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog')
      .getByRole('button', { name: en ? 'Source' : '项目源码', exact: true })
      .press('Enter');
  } else
    await page
      .getByRole('button', { name: en ? 'Reference source' : '引用源码', exact: true })
      .press('Enter');
  const file = page.locator('.files .search input');
  const fileHint = await sample(file, 'placeholder');
  const fileEdge = await sample(page.locator('.files .search'), 'border');
  const searchSize = await shortest(page.locator('.files .search button'), 1);
  await file.focus();
  const fileFocus = await sample(file, 'outline');
  const folder = page.locator('.files summary[title="src/"]');
  await folder.press('Enter');
  const entry = page.getByTitle('src/' + filename, { exact: true });
  const back = page.getByRole('button', { name: en ? 'Back to files' : '返回文件列表', exact: true });
  const line = page.getByRole('button', { name: 'L1', exact: true });
  await entry.press('Enter');
  await line.waitFor();
  const entryFocus = await indicator(back);
  const path = await checkPath(page);
  const codeSize = await shortest(line, 1);
  const rangeSize = await shortest(page.locator('.quote-range button'), 2);
  const pageSize = await shortest(
    page.locator('.files article header button,.files article footer button'),
    3,
  );
  const lineText = await sample(line, 'text');
  await back.press('Enter');
  await back.waitFor({ state: 'detached' });
  const returnFocus = await indicator(entry);
  if (!(await entry.isVisible())) await folder.press('Enter');
  await entry.press('Enter');
  await line.waitFor();
  const navigation = await navigate(page, line);
  await page.locator('#line-205.highlight button').press('Enter');
  const chip = page.locator('.composer .chip').filter({ hasText: 'src/' + filename + ' · L205' });
  await chip.waitFor();
  const quoteFocus = await indicator(chip);
  await chip.press('Enter');
  await chip.waitFor({ state: 'detached' });
  const removeFocus = await messageFocusContrast(field);
  return {
    ...result,
    messageFocus,
    quickHint,
    quickEdge,
    quickFocus,
    quickSize,
    fileHint,
    fileEdge,
    searchSize,
    fileFocus,
    entryFocus,
    codeSize,
    rangeSize,
    pageSize,
    lineText,
    returnFocus,
    ...path,
    ...navigation,
    quoteFocus,
    removeFocus,
  };
}

export const limits = {
  messageHint: 4.5,
  quickHint: 4.5,
  fileHint: 4.5,
  selected: 4.5,
  mode: 4.5,
  lineText: 4.5,
  jumpText: 4.5,
  messageEdge: 3,
  quickEdge: 3,
  fileEdge: 3,
  selectedEdge: 3,
  messageFocus: 3,
  quickFocus: 3,
  fileFocus: 3,
  entryFocus: 3,
  returnFocus: 3,
  codeFocus: 3,
  pageFocus: 3,
  endFocus: 3,
  jumpFocus: 3,
  codeHeight: 96,
  pathDisclosure: 1,
  lineNavigation: 1,
  quoteFocus: 3,
  removeFocus: 3,
  modeSize: 32,
  toolSize: 32,
  actionSize: 32,
  quickSize: 32,
  searchSize: 32,
  codeSize: 32,
  rangeSize: 32,
  pageSize: 32,
};
