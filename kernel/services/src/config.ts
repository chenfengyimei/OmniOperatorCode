import * as P from '@omnioperator/protocols';
import { checked, hash, immutable, requireThat, safe } from '@omnioperator/core';
export const configuration: P.Configuration = {
  resolveConfig(host = {}, instance = {}, previous) {
    return safe(() => {
      const values = { ...P.defaultSettings };
      const origins = Object.fromEntries(Object.keys(values).map((k) => [k, 'default']));
      for (const [source, data] of [
        ['host', host],
        ['instance', instance],
      ] as const) {
        const partial = checked('JsonObject', data);
        for (const field of Object.keys(partial)) {
          requireThat(Object.hasOwn(values, field));
          const k = field as keyof P.Settings;
          values[k] = checked('Pos', partial[k]);
          origins[k] = source;
        }
        checked('Settings', values);
      }
      const digest = hash('config.v1', values);
      const old = previous === undefined ? undefined : checked('ConfigSnapshot', previous);
      const revision = old ? old.revision + Number(old.digest !== digest) : 1;
      requireThat(Number.isSafeInteger(revision), 'LIMIT');
      return immutable(checked('ConfigSnapshot', { values, origins, digest, revision }));
    });
  },
};
