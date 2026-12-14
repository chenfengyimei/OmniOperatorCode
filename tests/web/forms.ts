/// <reference lib="dom" />
// Playwright's locator types use DOM declarations. Only tests compile this driver.
import { resolve } from 'node:path';
import type { Collaboration } from '@omnioperator/product-sdk/collaboration-v1';
import { descriptions, reply } from '@omnioperator/wb-contracts';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium, firefox, webkit } from 'playwright-core';
import { expect } from 'vitest';

const groups = {
  Network: 'list graph subject propose relationship activate suspend resume close history templates',
  Contracts: 'changes contract validate impact change vote approve publish',
  Dependencies: 'dependencies dependency sync ack obligation',
  Groups: 'membership group members integrate',
  Intervention: 'pending intervene',
};
// This explicit browser run never seeds the project registry or sends an API call
// on the browser's behalf. Read the response to the submit performed by the UI.
export async function browserEditor(root: string, path: string) {
  const engine = process.env['OMNI_WEB_BROWSER'] ?? 'chromium';
  const executablePath = process.env['OMNI_WEB_EXECUTABLE'];
  const runtime =
    engine === 'webkit'
      ? webkit
      : engine === 'firefox'
        ? firefox
        : engine === 'chromium'
          ? chromium
          : undefined;
  if (!runtime) throw Error('Invalid browser');
  const browser = await runtime.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  let code = '';
  const host = await startWeb({
    root,
    assets: resolve('interfaces/cli/dist/web'),
    notice: (value) => {
      code = value;
    },
  }).catch(async (e) => {
    await browser.close();
    throw e;
  });
  const close = async () => {
    try {
      await browser.close();
    } finally {
      await host.close();
    }
  };
  try {
    const scope = await host.register(path);
    const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, serviceWorkers: 'block' });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.name));
    await page.route('**/*', (r) =>
      new URL(r.request().url()).origin === host.origin ? r.continue() : r.abort(),
    );
    page.setDefaultTimeout(4500);
    await page.goto(host.origin);
    const pairing = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pairing.waitFor();
    expect(await pairing.textContent()).toBe(code);
    await page.getByRole('button', { name: 'EN', exact: true }).click();
    host.allow(code, 'collab', [scope.id]);
    await page.getByRole('button', { name: 'Collaboration', exact: true }).first().click();
    const ui = page.locator('section.arcs');
    const form = ui.locator('form.fields');
    async function fill(data: Record<string, unknown>, prefix = '') {
      for (const [k, v] of Object.entries(data)) {
        const name = prefix + k;
        const node = form.locator('[name="' + name + '"]');
        if (Array.isArray(v)) {
          if ((await node.first().getAttribute('type')) === 'checkbox') {
            expect(new Set(v).size).toBe(v.length);
            for (const value of v) await form.locator('[name="' + name + '"][value="' + value + '"]').check();
          } else await node.fill(v.join('\n'));
        } else if (v && typeof v === 'object') await fill(v as Record<string, unknown>, name + '.');
        else if (typeof v === 'boolean') await node.setChecked(v);
        else if (k === 'until' || k === 'deadline') await node.fill('2096-01-01T12:00');
        else if (await form.locator('select[name="' + name + '"]').count())
          await node.selectOption(String(v));
        else await node.fill(String(v));
      }
    }
    async function submit(cmd: Collaboration) {
      const active = cmd.action;
      const tab = Object.entries(groups).find(([, actions]) => actions.split(' ').includes(active))?.[0];
      if (!tab) throw Error('Unknown operation');
      const write = descriptions().find((c) => c.action === 'ar.' + active)?.write;
      // Reset fields when repeating the same action with a different entity.
      await ui
        .locator('.tabs')
        .getByRole('button', { name: tab === 'Network' ? 'Groups' : 'Network', exact: true })
        .click();
      await ui.locator('.tabs').getByRole('button', { name: tab, exact: true }).click();
      await ui
        .locator('button')
        .filter({ hasText: new RegExp('^' + active + '$') })
        .first()
        .click();
      await fill(cmd.data);
      if (write) {
        await form.locator('button[type=submit]').click();
        await ui.getByRole('button', { name: 'Confirm change', exact: true }).first().click();
      }
      const target = write
        ? page.getByRole('dialog').getByRole('button', { name: 'Confirm change', exact: true })
        : form.locator('button[type=submit]');
      const [response] = await Promise.all([
        page.waitForResponse((r) => {
          const req = r.request();
          return (
            req.method() === 'POST' &&
            r.url() === host.origin + '/workbench/v1' &&
            req.postDataJSON()?.body?.action === 'ar.' + active
          );
        }),
        target.click(),
      ]);
      const result = reply(await response.json()) as {
        ok: boolean;
        error?: string;
        result: { value: unknown };
      };
      if (!result.ok) throw Error(result.error);
      await ui.locator('article .record').waitFor();
      expect(errors).toEqual([]);
      return result.result.value;
    }
    return { submit, close };
  } catch (e) {
    await close();
    throw e;
  }
}
