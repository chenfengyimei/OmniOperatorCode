// Capture the self-contained product showcase used by the README.
// It opens the local HTML file only and makes no network requests.
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const output = resolve(process.env.OMNI_SHOWCASE_SCREENSHOTS ?? resolve(root, 'docs/showcase/images/latest'));
const pageFile = resolve(root, 'docs/showcase/commerce-control-center.html');
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.OMNI_WEB_EXECUTABLE ? { executablePath: process.env.OMNI_WEB_EXECUTABLE } : {}),
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(pageFile).href, { waitUntil: 'load' });
  await page.screenshot({ path: resolve(output, 'commerce-overview.png'), fullPage: true });
  await page.getByRole('button', { name: /Agent 协作/ }).click();
  await page.screenshot({ path: resolve(output, 'commerce-orchestration.png'), fullPage: true });
  console.log(`Showcase screenshots written to ${output}`);
} finally {
  await browser.close();
}
