import { withToolFault, toolFaultOf } from '@omnioperator/rt-contracts/tool-fault-v1';
import { ArgumentFault, cleanupOf, withCleanup } from '@omnioperator/rt-contracts/facts-v1';
import { structuredPorts, parameters, validateValues } from './parameters.js';
import { connect } from './projection-v2.js';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import { visit } from 'jsonc-parser';
import {
  ensure,
  RuntimeFault,
  check,
  codeOf,
  hash,
  assertSafe,
  validate,
  type ToolPort,
  type ToolSpec,
  type Call,
  type Operation,
  type ToolIntent,
} from '@omnioperator/rt-contracts';
export interface Binding {
  spec: ToolSpec;
  workspace: string;
  identity: string;
  mode: 'read' | 'exclusive';
  port: ToolPort;
}
function parse(text: string): Record<string, unknown> {
  const keys: Set<string>[] = [];
  visit(
    text,
    {
      onObjectBegin() {
        keys.push(new Set());
      },
      onObjectEnd() {
        keys.pop();
      },
      onObjectProperty(k) {
        const layer = keys.at(-1);
        ensure(layer && !layer.has(k) && !['__proto__', 'prototype', 'constructor'].includes(k));
        layer.add(k);
      },
      onError() {
        throw new RuntimeFault('INVALID');
      },
    },
    { disallowComments: true },
  );
  const v: unknown = JSON.parse(text);
  ensure(v && typeof v === 'object' && !Array.isArray(v));
  return v as Record<string, unknown>;
}
// V1 takes a closed, scalar object schema. No executable formats, references or host selectors.
function schema(spec: ToolSpec, structured: boolean) {
  const d = parse(spec.parameters);
  parameters(d, structured, spec.name);
  try {
    return new Ajv2020({ strict: true, ownProperties: true }).compile(d);
  } catch {
    throw new RuntimeFault('INVALID');
  }
}
interface Entry extends Binding {
  allow: ValidateFunction;
}
export class Catalog {
  readonly #map = new Map<string, Entry>();
  readonly fingerprint: string;
  constructor(bindings: readonly Binding[]) {
    for (const b of bindings) {
      const spec = validate('rt08', b.spec);
      check('Id', b.workspace);
      assertSafe(spec.description);
      assertSafe(spec.parameters);
      ensure(
        !this.#map.has(spec.name) && b.identity && (b.mode === 'read' || b.mode === 'exclusive'),
        'CONFLICT',
      );
      for (const previous of this.#map.values())
        ensure(previous.workspace !== b.workspace || previous.identity === b.identity, 'CONFLICT');
      this.#map.set(spec.name, { ...b, spec, allow: schema(spec, structuredPorts.has(b.port)) });
    }
    connect(this, bindings);
    this.fingerprint = hash(bindings.map((b) => [b.spec, b.workspace, b.mode, b.identity]));
  }
  describe(names: readonly string[], workspace?: string) {
    return names.map((name) => {
      const b = this.#map.get(name);
      ensure(b && (!workspace || b.workspace === workspace), 'DENIED');
      return structuredClone(b.spec);
    });
  }
  plan(calls: Call[], allowed: readonly string[], runId: string, step: number) {
    ensure(calls.length > 0 && new Set(calls.map((c) => c.id)).size === calls.length);
    return calls.map((call, index): ToolIntent => {
      check('Call', call);
      const b = this.#map.get(call.name);
      ensure(b && allowed.includes(call.name), 'DENIED');
      assertSafe(call.arguments);
      const args = parse(call.arguments);
      if (structuredPorts.has(b.port)) validateValues(args);
      if (!b.allow(args)) {
        const error = b.allow.errors?.[0];
        let actual: unknown = args;
        for (const part of error?.instancePath.slice(1).split('/') ?? []) {
          if (!actual || typeof actual !== 'object' || !Object.hasOwn(actual, part)) {
            actual = undefined;
            break;
          }
          actual = (actual as Record<string, unknown>)[part];
        }
        throw new ArgumentFault(index, error?.keyword, actual, error?.params['limit']);
      }
      return { call: structuredClone(call), key: hash([runId, step, index, call.id]), state: 'planned' };
    });
  }
  /** Persist sent before admission. All later observations are by key, including cancellation. */
  async advance(
    intents: ToolIntent[],
    parallel: number,
    cancelling: () => boolean,
    save: (item: ToolIntent) => void,
  ) {
    ensure(parallel >= 1 && parallel <= 32 && Number.isInteger(parallel));
    // Preflight all new engineering intents together. Never revalidate a sent intent in place of inspecting it.
    const inputs = new Map<ToolIntent, Record<string, unknown>>();
    for (const t of intents) {
      if (t.state !== 'planned') continue;
      const b = this.#map.get(t.call.name);
      if (!b || !structuredPorts.has(b.port)) continue;
      check('Call', t.call);
      assertSafe(t.call.arguments);
      const args = parse(t.call.arguments);
      validateValues(args);
      ensure(b.allow(args));
      inputs.set(t, args);
    }
    const execute = async (t: ToolIntent) => {
      if (t.state === 'settled') return;
      const b = this.#map.get(t.call.name);
      ensure(b, 'DENIED');
      let op: Operation;
      if (t.state === 'planned' && cancelling()) {
        op = { state: 'settled', result: { callId: t.call.id, status: 'cancelled', effect: 'none' } };
      } else {
        const submit = t.state === 'planned';
        if (submit) {
          t.state = 'sent';
          save(structuredClone(t));
        }
        try {
          op = submit
            ? await b.port.submit(t.key, t.call.id, inputs.get(t) ?? parse(t.call.arguments))
            : await b.port.inspect(t.key, t.call.id, cancelling());
          // A failed by-key lookup can report a cause without observing an
          // operation. It cannot change identity or settle the original call.
          if (t.operationId && !(op.state === 'review' && op.operationId === undefined))
            ensure(t.operationId === op.operationId);
          if (op.operationId) check('Id', op.operationId);
          ensure(['waiting', 'review', 'settled'].includes(op.state));
          if (op.state === 'settled') {
            check('ToolResult', op.result);
            ensure(op.result?.callId === t.call.id && op.result.effect !== 'unknown');
            if (op.result.code) ensure(/^[A-Z0-9_]{1,64}$/.test(op.result.code));
          } else ensure(!op.result);
        } catch (error) {
          op = withToolFault({ state: 'review' }, error);
        }
      }
      t.state = op.state;
      if (op.operationId) t.operationId = op.operationId;
      if (op.result) t.result = structuredClone(op.result);
      const saved = withCleanup(structuredClone(t), cleanupOf(op));
      const fault = toolFaultOf(op) ?? op.result?.code;
      save(fault ? withToolFault(saved, { code: fault }) : saved);
    };
    // A waiting write fences subsequent batches. An earlier parallel group is drained before the next.
    for (let i = 0; i < intents.length; ) {
      const group: ToolIntent[] = [];
      for (; i < intents.length && group.length < parallel; i++) {
        const t = intents[i];
        ensure(t);
        if (this.#map.get(t.call.name)?.mode !== 'read') {
          if (!group.length) {
            group.push(t);
            i++;
          }
          break;
        }
        group.push(t);
      }
      const outcomes = await Promise.allSettled(group.map(execute));
      const rejected = outcomes.find(
        (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
      );
      // `execute` normally converts provider failures to a review receipt, but
      // a journal callback or a transport boundary can still reject outside
      // that inner try block. Keep its stable fault code so the run does not
      // become an opaque UNKNOWN solely because Promise.allSettled was used.
      if (rejected) throw new RuntimeFault(codeOf(rejected.reason));
      if (group.some((t) => t.state !== 'settled') && !cancelling()) break;
    }
    return intents.every((t) => t.state === 'settled')
      ? 'settled'
      : intents.some((t) => t.state === 'review')
        ? 'review'
        : 'waiting';
  }
}
