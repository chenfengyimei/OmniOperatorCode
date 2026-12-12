import { deepStrictEqual as equal } from 'node:assert/strict';
import { type Codec, type Records, type Result, wireRecords } from '@omnioperator/protocols';
import { fixtures, unwrap } from './fixtures.js';

export type CodecSubject = Codec & {
  validate<K extends keyof Records>(key: K, input: unknown): Result<Records[K]>;
};
export type ContractCase<T> = { name: string; run: (implementation: T) => void | Promise<void> };

// Pass an adapter with these operations to run the same assertions against a later release.
export function codecContracts(): ContractCase<CodecSubject>[] {
  const cases: ContractCase<CodecSubject>[] = [];
  const data = fixtures();
  for (const name of Object.keys(data) as (keyof Records)[]) {
    const body = data[name];
    cases.push({
      name: `${name} accepts a valid value, rejects unknown fields and a wrong type`,
      run(subject) {
        equal(unwrap(subject.validate(name, body)), body);
        equal(subject.validate(name, { ...body, extra: 1 }).ok, false);
        equal(subject.validate(name, null).ok, false);
        const key = Object.keys(body)[0];
        if (!key) throw new Error('Empty example');
        equal(subject.validate(name, { ...body, [key]: null }).ok, false);
      },
    });
  }
  for (const { name, protocol, kind } of wireRecords()) {
    const frame = { protocol, kind, traceId: 't1', version: '1.0.0', body: data[name] };
    cases.push({
      name: `${protocol}.${kind} round-trips with a closed envelope`,
      run(subject) {
        const bytes = unwrap(subject.encode(frame));
        equal(unwrap(subject.decode(bytes, protocol, kind)), frame);
        equal(subject.encode({ ...frame, extra: null }).ok, false);
        equal(subject.encode({ ...frame, body: { ...frame.body, unknown: true } }).ok, false);
      },
    });
    cases.push({
      name: `${protocol}.${kind} rejects malformed and unsupported versions`,
      run(subject) {
        for (const version of ['1.0.1', '2.0.0', false, '01.0.0', '65536.0.0']) {
          const bytes = new TextEncoder().encode(JSON.stringify({ ...frame, version }));
          const result = subject.decode(bytes, protocol, kind);
          equal(
            result.ok ? 'accepted' : result.error.code,
            version === '1.0.1' || version === '2.0.0' ? 'VERSION' : 'INVALID',
          );
        }
      },
    });
  }
  return cases;
}
