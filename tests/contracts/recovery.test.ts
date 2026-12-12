import { test } from 'vitest';
import {
  MemoryStore,
  ManualClock,
  storeContracts,
  testRecordKey,
  simulateRecovery,
  recoveryContracts,
} from '@omnioperator/testing';

for (const contract of storeContracts())
  test(contract.name, async () => {
    const store = new MemoryStore(new ManualClock());
    const key = testRecordKey();
    await contract.run({ store, key, state: store.stateFor(key) });
  });
for (const contract of recoveryContracts()) test(contract.name, () => contract.run(simulateRecovery));
