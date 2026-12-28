/// <reference lib="dom" />
// Playwright's locator types use DOM declarations. Only tests compile this driver.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Collaboration } from '@omnioperator/product-sdk/collaboration-v1';
import { descriptions, envelope, reply } from '@omnioperator/wb-contracts';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium, firefox, type Response, webkit } from 'playwright-core';
import { expect } from 'vitest';
import { type Packet, watchWorkbench } from './bidi.ts';

type Observed = { action: string; key?: string; intent?: string };
const groups = {
  Network: 'list graph subject propose relationship activate suspend resume close history templates',
  Contracts: 'changes contract validate impact change vote approve publish',
  Dependencies: 'dependencies dependency sync ack obligation',
  Groups: 'membership group members integrate',
  Intervention: 'pending intervene',
};
// This explicit browser run never seeds the project registry or sends an API call
// on the browser's behalf. Read the response to the submit performed by the UI.
export async function browserEditor(root: string, path: string, phase?: 'interrupt' | 'recover') {
  const engine = process.env['OMNI_WEB_BROWSER'] ?? 'chromium';
  const executablePath = process.env['OMNI_WEB_EXECUTABLE'];
  const moz = process.env['OMNI_WEB_FORMS_BIDI'] === '1';
  if (moz && (engine !== 'firefox' || !executablePath)) throw Error('Select the verified Firefox executable');
  const runtime =
    engine === 'webkit'
      ? webkit
      : engine === 'firefox'
        ? firefox
        : engine === 'chromium'
          ? chromium
          : undefined;
  if (!runtime) throw Error('Invalid browser');
  const browser = await runtime.launch({
    headless: true,
    ...(moz && { channel: 'moz-firefox', args: ['--no-remote'] }),
    ...(executablePath ? { executablePath } : {}),
  });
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
  // BiDi omits POST bodies. Correlate each response only with the action
  // and original key seen at this test's own temporary gateway.
  const seen = new Map<string, Observed>();
  const withoutBody = new Set<string>();
  const checked: string[] = [];
  let interrupt: ((action: string, key: string, drop: Packet['drop']) => void) | undefined;
  const writes: string[] = [];
  const watcher =
    moz || phase
      ? watchWorkbench(host.origin, ({ packet, drop }) => {
          const { request, body } = envelope(packet);
          if ('key' in body) writes.push(body.action);
          if (body.action === 'lookup') seen.set(request, { action: body.action, intent: body.intent });
          if (!body.action.startsWith('ar.')) return;
          if ('key' in body) {
            seen.set(request, { action: body.action, key: body.key });
            interrupt?.(body.action, body.key, drop);
          } else seen.set(request, { action: body.action });
        })
      : undefined;
  const close = async () => {
    try {
      await browser.close();
    } finally {
      watcher?.close();
      await host.close();
    }
    if (watcher) {
      for (const r of watcher.repeats)
        expect.soft(r).toEqual({ samePacket: true, error: 'DENIED', accepted: 'unknown' });
      if (phase) return;
      expect.soft(checked).toEqual(['publish', 'intervene']);
      const file = process.env['OMNI_WEB_FORMS_RESULT'];
      if (file)
        writeFileSync(
          file,
          JSON.stringify({
            browser: browser.version(),
            channel: 'moz-firefox',
            checked,
            actions: new Set(
              [...seen.values()].filter((r) => r.action.startsWith('ar.')).map((r) => r.action),
            ).size,
            repeatedAndDenied: watcher.repeats.length,
            responsesWithoutPostBody: withoutBody.size,
          }),
          { flag: 'wx' },
        );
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
    host.allow(code, phase === 'recover' ? 'read' : 'collab', [scope.id]);
    await page.locator('.rail').waitFor();
    const dashboard = await page
      .locator('.rail .links')
      .getByRole('button', { name: 'Workbench', exact: true })
      .count();
    const unified =
      dashboard &&
      !(await page.locator('.links').getByRole('button', { name: 'Collaboration', exact: true }).count());
    const dashboardHome = () =>
      page.locator('.links').getByRole('button', { name: 'Workbench', exact: true }).click();
    async function collaboration() {
      if (unified) await dashboardHome();
      await page
        .locator(unified ? '.wb-utilities' : '.links')
        .getByRole('button', { name: 'Collaboration', exact: true })
        .click();
      if (dashboard)
        await page.getByRole('button', { name: 'Advanced collaboration settings', exact: true }).click();
    }
    await collaboration();
    const ui = page.locator('section.arcs');
    const form = ui.locator('form.fields');
    const cuts = new Set(['publish', 'intervene']);
    const url = host.origin + '/workbench/v1';
    async function command(response: Response): Promise<Observed | undefined> {
      if (response.url() !== url || response.request().method() !== 'POST') return;
      if (!watcher) return response.request().postDataJSON()?.body;
      const value = reply(await response.json()) as { request: string };
      const observed = seen.get(value.request);
      if (observed && response.request().postData() === null) withoutBody.add(value.request);
      return observed;
    }
    const waitFor = (action: string) =>
      page.waitForResponse(async (r) => (await command(r))?.action === action);
    async function recover(original: string) {
      if (phase !== 'recover') throw Error('Expected a new read-only page');
      const button = (name: string) => page.getByRole('button', { name, exact: true }).first();
      if (unified) await dashboardHome();
      else if (dashboard) await button('Project status').click();
      await button('Recovery').click();
      const row = page.locator('.recent-row button.nav[data-intent="' + original + '"]');
      await row.waitFor();
      expect(await row.textContent()).not.toContain(original.slice(0, 10));
      const [response] = await Promise.all([waitFor('lookup'), row.click()]);
      expect((await command(response))?.intent === original).toBe(true);
      const data = reply(await response.json()) as { ok: boolean; result: { intent: unknown } };
      expect(data.ok).toBe(true);
      await page
        .getByTestId('intent-detail')
        .locator('.receipt-result[data-intent="' + original + '"]')
        .waitFor();
      await collaboration();
      return data.result.intent;
    }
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
        else if (await form.locator('input[type=hidden][name="' + name + '"]').count()) {
          const value = String(v);
          if (k === 'revision' && value === '1' && (await node.inputValue()) === '3') {
            // Simulate a tab which selected this relationship before activation.
            // The host must reject the stale version even though the form hides it.
            await node.evaluate((input, previous) => {
              (input as HTMLInputElement).value = previous;
            }, value);
          } else expect(await node.inputValue()).toBe(value);
        } else if (await form.locator('select[name="' + name + '"]').count())
          await node.selectOption(String(v));
        else await node.fill(String(v));
      }
    }
    async function inspectOriginal(original: string, action: string) {
      const check = ui.getByRole('button', { name: 'Check original operation', exact: true });
      await check.waitFor();
      const [lookup] = await Promise.all([waitFor('lookup'), check.click()]);
      expect((await command(lookup))?.intent === original).toBe(true);
      const response = reply(await lookup.json()) as {
        ok: boolean;
        result: { intent: { key: string; action: string; state: string; reason?: string } };
      };
      expect(response.ok).toBe(true);
      const intent = response.result.intent;
      expect(intent.key === original).toBe(true);
      expect(intent.action).toBe('ar.' + action);
      return intent;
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
      if (active === 'propose') {
        const preset = ui.getByRole('combobox', { name: 'Relationship preset' });
        await preset.selectOption('L3');
        await ui.getByRole('button', { name: 'Apply preset', exact: true }).click();
        expect(await form.locator('[name="types"]:checked').count()).toBe(3);
        expect(await preset.locator('option').count()).toBe(17);
        expect(await form.locator('input[name=target]').getAttribute('list')).toBe('registered-subject');
      }
      if (active === 'validate') {
        const { input, output, ...rest } = cmd.data['agreement'] as Record<string, unknown>;
        await fill({ agreement: rest });
        for (const [key, expected] of Object.entries({ input, output })) {
          const editor = form.locator('[data-schema="' + key + '"]');
          await editor.locator('summary').click();
          const name = editor.getByRole('textbox', { name: 'Field name' });
          await name.fill('__proto__');
          expect(await editor.getByRole('button', { name: 'Add field' }).isDisabled()).toBe(true);
          expect(await editor.getByRole('alert').textContent()).toBe('Reserved field name');
          await name.fill('field');
          await editor.getByRole('button', { name: 'Add field' }).click();
          await editor.getByRole('button', { name: 'Use schema' }).click();
          expect(await editor.locator('textarea').inputValue()).toEqual(expected);
        }
      } else await fill(cmd.data);
      if (active === 'ack') {
        const selected = form.locator('select[name="id"] option:checked');
        expect(await selected.textContent()).toContain('event → b');
        expect(await form.textContent()).not.toContain(cmd.data['id']);
      }
      if (write) {
        await form.locator('button[type=submit]').click();
        await ui.getByRole('button', { name: 'Confirm change', exact: true }).first().click();
      }
      const target = write
        ? page.getByRole('dialog').getByRole('button', { name: 'Confirm change', exact: true })
        : form.locator('button[type=submit]');
      if (cuts.delete(active)) {
        // The real signed edit reaches the host. Discard its response before
        // the page sees it and require a read by the original request key.
        let edits = 0;
        let original = '';
        let accepted = false,
          lost = false;
        if (watcher)
          interrupt = (action, key, drop) => {
            if (action !== 'ar.' + active) return;
            if (++edits !== 1) throw Error('Repeated edit');
            original = key;
            drop(
              (value) => {
                accepted = (reply(value) as { ok: boolean }).ok;
              },
              (interrupted) => {
                lost = interrupted;
              },
            );
          };
        else
          await page.route(url, async (route) => {
            const body = route.request().postDataJSON()?.body;
            if (body?.action !== 'ar.' + active) return route.fallback();
            edits++;
            if (edits > 1) return route.abort();
            original = body.key;
            const committed = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
            try {
              expect(reply(await committed.json())).toMatchObject({ ok: true });
              await route.abort('connectionfailed');
            } finally {
              await committed.dispose();
            }
          });
        try {
          await target.click();
          const check = ui.getByRole('button', { name: 'Check original operation', exact: true });
          await check.waitFor(watcher ? { timeout: 22000 } : {});
          if (watcher) expect(accepted && lost).toBe(true);
          expect(await form.locator('button[type=submit]').isDisabled()).toBe(true);
          expect(original).toBeTruthy();
          if (phase === 'interrupt') {
            // Shut down with no in-page lookup. Only the new, read-only
            // gateway may establish what happened to this signed change.
            expect(active).toBe('publish');
            expect(edits).toBe(1);
            expect(errors).toEqual([]);
            return original;
          }
          // Changing workspace tabs must not bypass an unconfirmed edit.
          await page.getByRole('button', { name: 'Intervention', exact: true }).first().click();
          await check.waitFor();
          await ui.getByRole('button', { name: 'intervene', exact: true }).first().click();
          expect(await form.locator('button[type=submit]').isDisabled()).toBe(true);
          await page
            .getByRole('button', { name: dashboard ? 'Relationships' : 'Collaboration', exact: true })
            .first()
            .click();
          await check.waitFor();
          // This view opens on ar.list. Pending edits do not block authorized reads.
          expect(await form.getByRole('button', { name: 'Query', exact: true }).isEnabled()).toBe(true);
          expect((await inspectOriginal(original, active)).state).toBe('accepted');
          await ui.getByText(/^Original operation accepted/).waitFor();
          expect(edits).toBe(1);
          expect(errors).toEqual([]);
          checked.push(active);
          return;
        } finally {
          if (watcher) interrupt = undefined;
          else await page.unroute(url);
        }
      }
      const [response] = await Promise.all([waitFor('ar.' + active), target.click()]);
      const result = reply(await response.json()) as {
        ok: boolean;
        error?: string;
        accepted?: 'no' | 'unknown';
        result: { value: unknown };
      };
      if (!result.ok && write && result.accepted === 'unknown') {
        const original = (await command(response))?.key;
        if (!original) throw Error('Missing original edit');
        await ui.getByRole('button', { name: 'Check original operation', exact: true }).waitFor();
        expect(await form.locator('button[type=submit]').isDisabled()).toBe(true);
        const intent = await inspectOriginal(original, active);
        expect(intent.state).toBe('declined');
        expect(intent.reason).toBe(result.error);
        await ui.getByText(/^Original operation declined/).waitFor();
        expect(await form.locator('button[type=submit]').isEnabled()).toBe(true);
      }
      if (!result.ok) throw Error(result.error);
      await ui.locator('article .record').waitFor();
      if (active === 'changes' && Array.isArray(result.result.value) && result.result.value.length === 2) {
        const diff = ui.locator('.agreement-delta').first();
        await diff.waitFor();
        expect(await diff.textContent()).toContain('1.0.0 → 2.0.0');
        expect(await diff.locator('del').first().textContent()).toContain('field');
        expect(await diff.locator('ins').first().textContent()).not.toContain('field');
      }
      if (active === 'history') {
        const chain = ui.locator('.revision-log');
        await chain.waitFor();
        expect(await chain.locator('li').count()).toBe(7);
        expect(await chain.locator('li').first().textContent()).toContain('closed');
        expect(await chain.locator('li').last().textContent()).toContain('proposed');
      }
      expect(errors).toEqual([]);
      return result.result.value;
    }
    return {
      submit,
      close,
      recover,
      observation: () => ({
        browser: browser.version(),
        writes: [...writes],
        lookups: [...seen.values()].filter((v) => v.action === 'lookup').length,
        repeatedAndDenied: watcher?.repeats.length ?? 0,
      }),
    };
  } catch (e) {
    await close();
    throw e;
  }
}
