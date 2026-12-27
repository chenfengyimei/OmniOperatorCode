import { registerHooks } from 'node:module';
const guard = registerHooks({
  resolve(id, ctx, next) {
    if (/^@omnioperator\/(composition|core|services|sb-|storage|execution|testing)/.test(id))
      throw Error('Unexpected system implementation ' + id);
    return next(id, ctx);
  },
});
try {
  await import('./owa-receipts.test.mjs');
  const { scenario } = await import('./owa-lab.mjs');
  console.log('Offline OWA through managed Runtime', await scenario());
} finally {
  guard.deregister();
}
