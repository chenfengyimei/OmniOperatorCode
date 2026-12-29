import { createResourceCoordinator } from '@omnioperator/storage';
import { unwrap } from '@omnioperator/testing';

const [, , directory, serialized] = process.argv;
const coordinator = unwrap(createResourceCoordinator(directory));
try {
  const lease = JSON.parse(serialized);
  const { key, operationId, bootId, fence } = lease;
  unwrap(coordinator.release({ key, operationId, bootId, fence }));
} finally {
  unwrap(coordinator.close());
}
