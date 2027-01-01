import { expect, test } from 'vitest';
import { supportedNode } from '@omnioperator/web-gateway';

test.each([
  ['24.16.0', true],
  ['24.16.1', true],
  ['24.17.0', true],
  ['24.99.99', true],
  ['24.15.9', false],
  ['25.0.0', false],
  ['024.16.0', false],
  ['24.016.0', false],
  ['24.16.00', false],
  ['v24.16.0', false],
  ['24.16', false],
] as const)('desktop launcher accepts only supported Node versions (%s)', (version, accepted) => {
  expect(supportedNode(version)).toBe(accepted);
});
