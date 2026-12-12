import * as protocol from '@omnioperator/protocols';
import { fixtures, codecContracts } from '@omnioperator/testing';
import { test, expect } from 'vitest';

test('every registered record has one typed example', () => {
  expect(protocol.recordNames().slice().sort()).toEqual(Object.keys(fixtures()).sort());
  expect(new Set(protocol.wireRecords().map((r) => r.protocol)).size).toBe(19);
});
for (const contract of codecContracts()) test(contract.name, () => contract.run(protocol));
