// Disposable projects for the shared-test and real local model routes.
// These checks run in the authorized guest. The host only compares bytes.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const api = 'services/api/count.js';
export const areas = ['apps/web/main.js', api, 'packages/charts/display.js'];
export const companion = 'services/api/count.test.cjs';
const moduleInput = new Map([
  [
    areas[0],
    `module.exports = {
  count: 12,
  render() { return '<h1>' + this.count + ' 单</h1>'; }
};
`,
  ],
  [
    api,
    `module.exports = {
  count: 12,
  response() { return JSON.stringify({ count: this.count }); }
};
`,
  ],
  [
    areas[2],
    `module.exports = {
  count: 12,
  chart() { return '<svg><rect width="' + (this.count * 4) + '"/></svg>'; }
};
`,
  ],
]);
const suiteBody = `const { test } = require('node:test');
const assert = require('node:assert/strict');
const api = require('./count');
const web = require('../../apps/web/main');
const chart = require('../../packages/charts/display');
test('orders endpoint', () => assert.deepEqual(JSON.parse(api.response()), { count: 76 }));
test('order heading', () => assert.equal(web.render(), '<h1>76 单</h1>'));
test('bar width', () => assert.equal(chart.chart(), '<svg><rect width="304"/></svg>'));
test('all modules agree', () => {
  const {count} = JSON.parse(api.response());
  assert.equal(web.count, count);
  assert.equal(chart.count, count);
});
`;

export function seedModules(path) {
  for (const [file, code] of moduleInput) {
    mkdirSync(dirname(join(path, file)), { recursive: true });
    writeFileSync(join(path, file), code, { flag: 'wx' });
  }
  writeFileSync(join(path, companion), suiteBody, { flag: 'wx' });
}

export function verifyModules(disk) {
  for (const [file, code] of moduleInput) assert.equal(disk(file), code.replace('count: 12', 'count: 76'));
  assert.equal(disk(companion), suiteBody);
}
