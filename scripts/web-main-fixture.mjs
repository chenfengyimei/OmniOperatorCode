// Test composition only. No calls to a guest, shell or user engine.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock } from 'node:test';
import { replaceExact, textDigest, treeDigest } from '@omnioperator/cp-core';
import { digest } from '@omnioperator/product-store';
import {
  additionalChecks,
  checkSuite,
  creationTargets,
  groupSuite,
  starterContent,
  timedSuite,
} from '../product/composition/dist/build-files.js';
import * as engineering from '../product/composition/dist/engineering.js';
import { checksum } from '../product/composition/dist/link.js';
import { engineeringSource } from '../product/composition/dist/main.js';
import { observeTask, observeWorker } from '../product/composition/dist/observed-work.js';
import { recordReview } from '../product/composition/dist/review.js';
import { observeMessages } from '../product/composition/dist/worker-thread.js';

// Test-only CP declarations. Keep the numbers configurable to catch
// hard-coded limits in the module view, including stricter future bindings.
export function fileTools({ before = 4096, after = 14000, text = 12000, limit = 16384 } = {}) {
  const string = (maxLength, minLength = 1) => ({ type: 'string', minLength, maxLength });
  const file = string(4096);
  const tool = (name, properties) => ({
    name,
    description: name,
    parameters: JSON.stringify({
      type: 'object',
      properties,
      required: name === 'read' ? ['file'] : Object.keys(properties),
      additionalProperties: false,
    }),
  });
  return [
    tool('read', {
      file,
      offset: { type: 'integer', minimum: 0, maximum: 64 * 1024 * 1024 },
      limit: { type: 'integer', minimum: 1, maximum: limit },
    }),
    tool('edit', { file, expected: string(64, 64), before: string(before, 0), after: string(after, 0) }),
    tool('create', { file, text: string(text) }),
  ];
}

export function fixtureEngine(folder, guest) {
  const write = (name, obj) => {
    const raw = JSON.stringify(obj);
    writeFileSync(name, raw, { mode: 0o600 });
    return checksum(Buffer.from(raw));
  };
  const hash = 'a'.repeat(64);
  const manifest = write(join(guest, 'fixture.json'), { image: 'sha256:' + hash, executableDigest: hash });
  const bridge = write(join(guest, 'bridge.json'), {
    instance: 'omnicode-123456789012',
    boot: randomUUID(),
    machine: hash,
    packageDigest: hash,
    launcher: hash,
    program: join(guest, 'unavailable'),
  });
  writeFileSync(join(guest, 'bridge.key'), 'b'.repeat(32), { mode: 0o600 });
  write(join(folder, 'build-engine.json'), { path: guest, manifest, bridge, automatic: hash });
}
export function syntheticExecutor(options) {
  async function receipt(...args) {
    try {
      return await executeFixture(...args);
    } catch (error) {
      options.onFailure?.(error);
      throw error;
    }
  }
  async function executeFixture(_, db, id, objective, settings, plan, meter) {
    const { spec } = plan;
    // Exercise real project approval, review, verification and delivery with
    // synthetic candidate bytes. The isolated executor is the only substitute.
    if (spec.commandOnly === 'test' && options.observation) {
      assert.deepEqual(spec.writable, []);
      assert.deepEqual(spec.createRoots, []);
      assert.equal(spec.diagnostic, undefined);
      assert.equal(spec.mainReport, undefined);
      assert.equal(objective, db.need('input', id).text);
      assert.match(objective, /^\/test /);
      const exit = options.observation(spec);
      return record(db, id, spec, [], [], 0, [{ kind: 'test' }], exit);
    }
    const expected = options.delivery?.(spec, db, id);
    if (expected) {
      assert.equal(treeDigest(spec.verification ? expected.final : expected.base), spec.base);
      const initial = new Map(expected.base);
      const primary = expected.base.slice(0, 128).map(([file]) => file);
      assert.deepEqual(spec.files, [
        ...expected.base.map(([file]) => file),
        ...(spec.verification
          ? expected.final
              .map(([file]) => file)
              .filter((file) => !initial.has(file))
              .sort()
          : []),
      ]);
      assert.deepEqual(spec.writable, spec.verification ? [] : spec.files);
      assert.deepEqual(
        spec.suite,
        timedSuite(
          expected.base.length > 1 ? groupSuite(primary) : checkSuite(expected.base[0][0], true),
          spec.regression,
        ),
      );
      if (expected.base.length > primary.length) {
        assert.deepEqual(spec.checkBase, primary);
        assert.deepEqual(
          additionalChecks(spec.files, primary, spec.regression).covers,
          spec.files.slice(primary.length),
        );
      }
      let actions;
      if (spec.verification) {
        assert.deepEqual(spec.createRoots, []);
        if (expected.final.length > expected.base.length && expected.base.length === primary.length) {
          assert.deepEqual(
            spec.checkBase,
            expected.base.map(([file]) => file),
          );
          assert.equal(
            additionalChecks(spec.files, spec.checkBase).covers.length,
            expected.final.length - expected.base.length,
          );
        }
      } else if (options.develop) {
        actions = await options.develop({ db, id, objective, settings, plan, meter, expected });
      } else {
        meter.started();
        meter.usage(100);
      }
      // CP fileEntries uses tree.list(), which sorts paths independently
      // from the user-requested order and the approved command arguments.
      const sorted = [...expected.final].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return record(db, id, spec, expected.base, sorted, expected.reads, actions);
    }
    const group = [options.group, options.large, options.review].find(
      (g) =>
        g &&
        spec.files.length === g.base.length &&
        spec.base === treeDigest(spec.verification ? g.final : g.base),
    );
    if (group) {
      const { base, final } = group;
      const text = group === options.review && !spec.verification ? db.need('input', id).text : group.text;
      const recheck = !!spec.verification;
      assert.deepEqual(spec.suite, timedSuite(groupSuite(spec.files), spec.regression));
      assert.equal(treeDigest(recheck ? final : base), spec.base);
      if (!recheck) {
        if (group === options.review) {
          assert(objective.endsWith(text));
          assert(text.startsWith(group.text) && (text.match(/Diff reference/g) ?? []).length === 2);
        } else assert.equal(objective, text);
        const observe = observeMessages(db, id, spec.files, true, meter.assigned);
        const driver = engineering.prepareTeam(db, id, plan, meter, settings, meter.valid);
        const source = engineeringSource(
          settings,
          db.project,
          id,
          [],
          spec,
          undefined,
          undefined,
          observe,
          text,
          undefined,
          driver,
          meter,
        );
        const messages = [
          { role: 'system', content: 'Develop in the approved project.' },
          {
            role: 'user',
            content: JSON.stringify({
              objective: text,
              criteria: 'change all assigned modules',
              inputs: [],
              format: 'json',
            }),
          },
        ];
        const tools = ['read', 'edit', 'test'].map((name) => ({
          name,
          description: name,
          parameters: JSON.stringify({ type: 'object', properties: { file: {}, suite: {} } }),
        }));
        const coordination = await Array.fromAsync(
          source.stream(
            { model: settings.model, maxTokens: 2048, messages, tools: [] },
            new AbortController().signal,
          ),
        );
        assert(coordination.some((frame) => frame.kind === 'text' && frame.text.includes('developer')));
        const working = new Map(base);
        for (const [file, original] of base) {
          for (const name of ['read', 'edit']) {
            const frames = await Array.fromAsync(
              source.stream(
                { model: settings.model, maxTokens: 2048, messages, tools },
                new AbortController().signal,
              ),
            );
            const call = frames.find((f) => f.kind === 'call');
            assert.equal(call?.name, name);
            const args = JSON.parse(call.arguments);
            assert.equal(args.file, file);
            if (name === 'edit')
              working.set(
                file,
                replaceExact(original, {
                  path: file,
                  before: args.before,
                  after: args.after,
                  expected: args.expected,
                }),
              );
            const data =
              name === 'read'
                ? { file, text: original, digest: textDigest(original) }
                : { file, digest: textDigest(working.get(file)), candidate: treeDigest([...working]) };
            messages.push(
              { role: 'assistant', content: '', calls: [{ name, id: call.id, arguments: call.arguments }] },
              {
                role: 'tool',
                callId: call.id,
                content: JSON.stringify({
                  callId: call.id,
                  status: 'ok',
                  effect: 'none',
                  untrustedData: JSON.stringify(data),
                }),
              },
            );
          }
        }
        assert.deepEqual([...working], final);
        observe('developer', { messages });
        const args = JSON.stringify({ suite: 'unit' });
        observe('developer', { messages }, [
          { kind: 'call', name: 'test', index: 0, id: 'group-check', arguments: args },
          { kind: 'end', finish: 'tool_calls' },
          { kind: 'done' },
        ]);
        messages.push(
          { role: 'assistant', content: '', calls: [{ id: 'group-check', name: 'test', arguments: args }] },
          {
            role: 'tool',
            callId: 'group-check',
            content: JSON.stringify({
              callId: 'group-check',
              status: 'ok',
              effect: 'none',
              untrustedData: JSON.stringify({
                candidate: treeDigest(final),
                status: 'passed',
                exit: 0,
                outputDigest: digest('test output'),
              }),
            }),
          },
        );
        observe('developer', { messages });
        observe('developer', { messages: [] }, [
          {
            kind: 'text',
            text: JSON.stringify({
              summary: group.summary ?? '两个模块已完成修改。',
              remaining: [],
              requests: [],
              risks: [],
              artifacts: [],
            }),
          },
          { kind: 'end', finish: 'stop' },
          { kind: 'done' },
        ]);
      }
      // The synthetic executor bypasses the outer OWA host. Replay one
      // developer allocation for the entire team, including a new one on recheck.
      if (group === options.group) {
        const taskId = randomUUID();
        db.atomic(() => {
          observeTask(db, {
            id: taskId,
            run: id,
            state: 'completed',
            generation: 1,
            revision: 4,
            profile: 'developer',
          });
          observeWorker(db, {
            id: randomUUID(),
            taskId,
            run: id,
            state: 'settled',
            generation: 1,
            attempt: 1,
          });
        });
      }
      return record(db, id, spec, base, final);
    }
    const edit = options.edits?.find(
      (e) =>
        e.file === spec.files[0] &&
        spec.target?.create === false &&
        (spec.base === treeDigest([[e.file, e.original]]) ||
          (spec.verification && spec.base === treeDigest([[e.file, e.content]]))),
    );
    const {
      text,
      file,
      note,
      content: expectedContent,
    } = edit ?? (spec.direct && options.worker ? options.worker : options);
    let content = expectedContent;
    const { attempt } = options;
    const target = edit
      ? { file, create: false }
      : file === 'index.html'
        ? undefined
        : { file, create: true, lines: 10 };
    assert.equal(settings.provider, 'local');
    const recheck = !!spec.verification;
    const fault = attempt(recheck);
    assert.deepEqual(spec.files, [file]);
    assert.deepEqual(spec.writable, recheck ? [] : [file]);
    assert.deepEqual(spec.target, target);
    assert.deepEqual(spec.suite, timedSuite(checkSuite(file, true, target?.lines), spec.regression));
    if (!recheck) {
      if (options.worker && !edit && spec.direct) {
        assert.equal(spec.mainReport, undefined);
        assert(objective.includes(JSON.stringify(options.note)) && objective.includes(options.text));
        assert(objective.endsWith(text));
        assert(!objective.includes('仅新建 ' + options.file));
      } else if (edit?.prior) {
        assert(
          objective.includes('Prior Worker exchange') &&
            objective.includes(edit.prior) &&
            objective.endsWith(text),
        );
      } else assert.equal(objective, text);
      meter.started();
      meter.usage(100);
      await options.afterFirstRequest?.(meter, spec, id, settings);
      const observe = observeMessages(db, id, spec.files, true, meter.assigned);
      const messages = [
        {
          role: 'user',
          content: JSON.stringify({
            format: 'json',
            inputs: [],
            objective: text,
            criteria: target?.lines ? '仅新建 ' + file + '，校验 10 行非空文本。' : '检查页面结构。',
          }),
        },
      ];
      await options.beforeAssignment?.(edit);
      observe('developer', { messages });
      const child = spec.direct ? options.directChild : !edit && options.child;
      if (child) {
        const driver = engineering.prepareTeam(
          db,
          id,
          plan,
          meter,
          settings,
          () => db.need('run', id).state === 'running',
        );
        const result = await driver({
          source: child,
          signal: new AbortController().signal,
          request: { messages, tools: [] },
          touched: new Set(),
        });
        assert.match(result.note, spec.direct ? /已分析本轮文件/ : /已定位待创建的文件/);
      }
      const original = edit?.original ?? starterContent(file);
      for (const name of ['read', 'edit', 'test']) {
        const callId = 'test-' + name;
        const args = JSON.stringify(
          name === 'test'
            ? { suite: 'unit' }
            : name === 'edit'
              ? { file, expected: textDigest(original), before: original, after: content }
              : { file },
        );
        observe('developer', { messages }, [
          {
            kind: 'call',
            name,
            id: callId,
            index: 0,
            arguments: args,
          },
          { kind: 'end', finish: 'tool_calls' },
          { kind: 'done' },
        ]);
        if (!spec.direct || edit?.guided) await options.afterCall?.(name, edit);
        const data =
          name === 'read'
            ? { file, text: original, digest: textDigest(original) }
            : name === 'edit'
              ? { file, digest: textDigest(content), candidate: treeDigest([[file, content]]) }
              : {
                  candidate: treeDigest([[file, content]]),
                  status: 'passed',
                  exit: 0,
                  outputDigest: digest('test output'),
                };
        messages.push(
          { role: 'assistant', content: '', calls: [{ id: callId, name, arguments: args }] },
          {
            role: 'tool',
            callId,
            content: JSON.stringify({
              callId,
              status: 'ok',
              effect: 'none',
              untrustedData: JSON.stringify(data),
            }),
          },
        );
        observe('developer', { messages });
        if (edit?.guided && name === 'read') {
          // Exercise the production adapter between the read and edit. Only
          // the local HTTP fixture and the tool execution are simulated.
          assert(meter.guidance.pending(file));
          const source = engineeringSource(
            settings,
            db.project,
            id,
            [],
            spec,
            undefined,
            undefined,
            undefined,
            text,
            undefined,
            undefined,
            meter,
          );
          const frames = await Array.fromAsync(
            source.stream(
              {
                model: settings.model,
                maxTokens: 2048,
                messages: [{ role: 'system', content: 'Develop in the approved project.' }, ...messages],
                tools: ['read', 'edit', 'test'].map((name) => ({
                  name,
                  description: name,
                  parameters: JSON.stringify({ type: 'object', properties: { file: {}, suite: {} } }),
                })),
              },
              new AbortController().signal,
            ),
          );
          const action = frames.find((frame) => frame.kind === 'call');
          assert.equal(action?.name, 'edit');
          const replacement = JSON.parse(action.arguments);
          assert.deepEqual(replacement, {
            file,
            expected: textDigest(original),
            before: original,
            after: content,
          });
          content = replacement.after;
          assert.equal(meter.guidance.pending(), false);
          assert.deepEqual(meter.guidance.take(), []);
        }
      }
      observe('developer', { messages: [] }, [
        {
          kind: 'text',
          text: JSON.stringify({ summary: note, requests: [], risks: [], remaining: [], artifacts: [] }),
        },
        { kind: 'end', finish: 'stop' },
        { kind: 'done' },
      ]);
    }
    const raw = fault === 'wrong' ? content.trim().split('\n').slice(0, 9).join('\n') : content;
    return record(db, id, spec, [[file, edit?.original ?? starterContent(file)]], [[file, raw]]);
  }
  function record(db, id, spec, original, files, reads = 0, actions, observedExit) {
    const recheck = !!spec.verification,
      project = db.project,
      candidate = treeDigest(files);
    const ticket = db.need('approval', id);
    const ref = {
      version: '4.0.0',
      project,
      job: id,
      snapshot: spec.base,
      manifest: spec.manifest,
      workspaceRevision: spec.workspaceRevision,
      guest: digest('fixture'),
      bootId: randomUUID(),
      generation: db.generation,
      toolchain: digest(spec.suite),
      inputs: digest(spec.files),
      outputs: engineering.outputBinding(spec),
      delivery: digest(['candidate-only', id]),
      approval: ticket.digest,
      until: ticket.expires,
    };
    const binding = engineering.checkReference(ref);
    const sequence =
      actions ??
      (recheck
        ? ['test']
        : [...Array(reads).fill('read'), ...files.flatMap(() => ['read', 'edit']), 'test']
      ).map((kind) => ({ kind }));
    const operations = sequence.map(({ kind, head }, i) => {
      const key = digest([id, kind, i]);
      const result = {
        status: observedExit ? 'failed' : 'passed',
        exit: observedExit ?? 0,
        outputDigest: digest('test output'),
      };
      return {
        kind,
        key,
        digest: kind === 'test' ? checksum(JSON.stringify({ key, result })) : digest([id, kind, i, 'result']),
        operationId: randomUUID(),
        ...(kind === 'test' && { test: { ...result, candidate: head ?? candidate } }),
      };
    });
    const proofs = operations.map((o) => ({
      operation: o.operationId,
      result: o.digest,
      stop: digest(o.operationId),
    }));
    db.atomic(() => {
      for (const o of operations)
        db.put('operation', o.key, { id, key: o.key, operation: o.operationId, channel: 'candidate' });
      db.put('execution-ref', id, { ref, binding });
      const observations =
        observedExit === undefined
          ? undefined
          : operations.map(({ operationId, key, digest }) => ({
              operationId,
              key,
              digest,
              exit: observedExit,
              candidate: spec.base,
            }));
      db.put('execution-evidence', id, { binding, proofs, ...(observations && { observations }) });
      if (spec.bridge) db.put('bridge-stop', id, { binding, digest: digest(proofs) });
      if (observations) return;
      db.put('candidate', id, { files, base: spec.base, report: { candidate, operations } });
      recordReview(
        db,
        id,
        recheck ? files : original,
        files,
        spec.writable,
        candidate,
        proofs.map((x) => x.operation),
        operations
          .filter((o) => o.kind === 'test')
          .map((o) => ({ operation: o.operationId, status: 'passed', exit: 0 })),
        creationTargets(spec),
        spec.createRoots,
      );
    });
    return observedExit === undefined
      ? 'Verified isolated candidate ' + candidate
      : 'Observed isolated execution';
  }
  if (process.platform === 'linux')
    mock.module('../product/composition/dist/engineering.js', {
      exports: { ...engineering, build: receipt },
    });
  else mock.module('../product/composition/dist/bridge.js', { exports: { remoteBuild: receipt } });
}
