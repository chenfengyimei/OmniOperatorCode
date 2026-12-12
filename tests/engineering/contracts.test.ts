import { expect, test } from 'vitest';
import * as M from '@omnioperator/md-contracts';
import * as E from '@omnioperator/ex-contracts';
import * as C from '@omnioperator/cp-contracts';
const fixtures = {
  md: {
    md01: { requestId: 'demo', code: 'invalid', retryable: false },
    md02: { id: 'demo', protocol: 'chat', endpoint: 'demo', revision: 1, local: false, enabled: false },
    md03: {
      provider: 'demo',
      model: 'demo',
      context: 1,
      maxOutput: 1,
      features: ['demo'],
      status: 'verified',
      privacy: 'local',
      priceVersion: '1.0.0',
    },
    md04: {
      id: 'demo',
      project: 'demo',
      role: 'demo',
      providers: ['demo'],
      models: ['demo'],
      required: ['demo'],
      external: false,
      maxOutput: 1,
    },
    md05: { role: 'system', text: 'demo' },
    md06: {
      id: 'demo',
      project: 'demo',
      model: 'demo',
      messages: [{ role: 'system', text: 'demo' }],
      tools: ['demo'],
      output: 1,
      deadline: 1,
    },
    md07: { requestId: 'demo', message: { role: 'system', text: 'demo' }, finish: 'stop' },
    md08: { requestId: 'demo', seq: 0, kind: 'text' },
    md09: { input: 0, output: 0, cached: 0, cacheWrite: 0, reasoning: 0 },
    md10: {
      provider: 'demo',
      model: 'demo',
      version: '1.0.0',
      currency: 'demo',
      input: 0,
      output: 0,
      cached: 0,
      cacheWrite: 0,
    },
    md11: {
      profile: 'demo',
      provider: 'demo',
      model: 'demo',
      revision: 1,
      priceVersion: '1.0.0',
      binding: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      reason: 'demo',
    },
    md12: {
      project: 'demo',
      providers: ['demo'],
      expires: 1,
      maxCost: 0,
      maxTokens: 1,
      maxRequests: 1,
      state: 'active',
    },
  },
  ex: {
    ex01: {
      id: 'demo',
      version: '1.0.0',
      kind: 'builtin',
      content: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      dependencies: [{ id: 'demo', version: '1.0.0' }],
      contributions: [{ kind: 'tool', name: 'demo', version: '1.0.0' }],
      permissions: ['demo'],
      isolation: 'trusted',
      schemaDigest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    },
    ex02: { id: 'demo', version: '1.0.0' },
    ex03: { kind: 'tool', name: 'demo', version: '1.0.0' },
    ex04: { id: 'demo', version: '1.0.0', state: 'discovered', generation: 1 },
    ex05: {
      packageId: 'demo',
      name: 'demo',
      capability: 'demo',
      version: '1.0.0',
      input: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      output: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      effect: 'read',
    },
    ex06: {
      name: 'demo',
      description: 'demo',
      version: '1.0.0',
      content: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      resources: ['demo'],
      capabilities: ['demo'],
    },
    ex07: {
      id: 'demo',
      transport: 'stdio',
      protocol: '2025-11-25',
      generation: 1,
      target: 'demo',
      tools: ['demo'],
      timeoutMs: 1,
    },
    ex08: { project: 'demo', packages: ['demo'], permissions: ['demo'], expires: 1, revision: 1 },
  },
  cp: {
    cp01: { project: 'demo', request: 'demo', code: 'invalid' },
    cp02: {
      id: 'demo',
      project: 'demo',
      identity: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      revision: 1,
      source: 'git',
      base: 'demo',
    },
    cp03: {
      id: 'demo',
      repository: 'demo',
      assignment: 'demo',
      generation: 1,
      base: 'demo',
      revision: 1,
      state: 'requested',
    },
    cp04: {
      id: 'demo',
      workspace: 'demo',
      provider: 'demo',
      image: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      toolchain: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      policy: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      expires: 1,
    },
    cp05: {
      repository: 'demo',
      revision: 1,
      modules: ['demo'],
      languages: ['demo'],
      tests: ['demo'],
      digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    },
    cp06: {
      repository: 'demo',
      root: 'demo',
      digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      revision: 1,
      source: 'project',
    },
    cp07: {
      workspace: 'demo',
      path: 'demo',
      revision: 1,
      actor: 'demo',
      digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      size: 0,
      encoding: 'utf8',
      newline: 'lf',
      bom: false,
    },
    cp08: { kind: 'read', path: 'demo' },
    cp09: { workspace: 'demo', query: 'demo', kind: 'text', limit: 1 },
    cp10: {
      path: 'demo',
      expected: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      before: 'demo',
      after: 'demo',
    },
    cp11: {
      workspace: 'demo',
      revision: 1,
      edits: [
        {
          path: 'demo',
          expected: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          before: 'demo',
          after: 'demo',
        },
      ],
      digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    },
    cp12: {
      program: 'demo',
      args: ['demo'],
      cwd: 'demo',
      timeoutMs: 1,
      shell: false,
      environmentRefs: ['demo'],
    },
    cp13: {
      id: 'demo',
      workspace: 'demo',
      generation: 1,
      operation: 'demo',
      deadline: 1,
      cursor: 0,
      state: 'starting',
    },
    cp14: {
      manager: 'demo',
      lock: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      toolchain: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      origin: 'demo',
      allowScripts: false,
    },
    cp15: { id: 'demo', extensions: ['demo'], markers: ['demo'], tools: ['demo'] },
    cp16: {
      workspace: 'demo',
      path: 'demo',
      digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      symbol: 'demo',
      line: 0,
      column: 0,
      encoding: 'utf-8',
    },
    cp17: { repository: 'demo', ref: 'demo', oid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
    cp18: {
      id: 'demo',
      assignment: 'demo',
      base: 'demo',
      candidate: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      paths: ['demo'],
      patch: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      operations: ['demo'],
    },
    cp19: {
      repository: 'demo',
      target: 'demo',
      expected: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      candidate: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      action: 'merge',
    },
    cp20: {
      id: 'demo',
      framework: 'demo',
      modules: ['demo'],
      command: {
        program: 'demo',
        args: ['demo'],
        cwd: 'demo',
        timeoutMs: 1,
        shell: false,
        environmentRefs: ['demo'],
      },
    },
    cp21: {
      candidate: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      level: 'L0',
      suites: ['demo'],
      reasons: ['demo'],
    },
    cp22: {
      id: 'demo',
      candidate: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      fingerprint: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      suite: 'demo',
      result: 'passed',
      count: 0,
      expires: 1,
      author: 'demo',
    },
    cp23: {
      id: 'demo',
      candidate: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      author: 'demo',
      severity: 'blocker',
      evidence: ['demo'],
      resolved: false,
    },
    cp24: {
      goal: 'demo',
      revision: 1,
      candidate: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      changes: ['demo'],
      tests: ['demo'],
      reviews: ['demo'],
      risks: ['demo'],
      state: 'candidate',
    },
  },
};
type Contract = {
  validate: (kind: never, input: unknown, v?: string) => unknown;
  transitions: object;
  transition: (machine: never, from: never, to: never) => unknown;
};
function contracts(api: Contract, samples: Record<string, object>) {
  for (const [key, value] of Object.entries(samples))
    test(key + ' validates closed data, independent copies and version', () => {
      const fresh = api.validate(key as never, value);
      expect(fresh).toEqual(value);
      expect(fresh).not.toBe(value);
      expect(() => api.validate(key as never, value, '2.0.0')).toThrow('VERSION');
      expect(() => api.validate(key as never, { ...value, grant: 'override' })).toThrow('INVALID');
      expect(() => api.validate(key as never, {})).toThrow('INVALID');
    });
  for (const [m, t] of Object.entries(api.transitions) as [string, Record<string, string[]>][])
    test(m + ' checks every permitted and forbidden edge', () => {
      for (const [a, targets] of Object.entries(t))
        for (const b of [...Object.keys(t), 'bogus']) {
          const change = () => api.transition(m as never, a as never, b as never);
          if (targets.includes(b)) expect(change()).toBe(b);
          else expect(change).toThrow('CONFLICT');
        }
    });
}
contracts(M, fixtures.md);
contracts(E, fixtures.ex);
contracts(C, fixtures.cp);
