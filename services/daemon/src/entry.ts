import { startDaemon } from './index.js';
import { fault } from '@omnioperator/product-core';
process.umask(0o077);
try {
  const server = await startDaemon();
  const stop = () => void server.close();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  await server.ended;
} catch (e) {
  process.stderr.write(fault(e) + '\n');
  process.exitCode = 1;
}
