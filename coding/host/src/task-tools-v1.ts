import { lstatSync, realpathSync } from 'node:fs';
import { bindDevelopment } from '@omnioperator/rt-adapters/coding-v2';
import { fail, validate } from '@omnioperator/protocols';
import { hash, textDigest, treeDigest, bindScope, must, pathOf } from '@omnioperator/cp-core';
import { readResult } from './result.js';
import type { Options } from './options.js';

export interface Contributions {
  activeTree(): string;
  allowed(name: string, basis: string): boolean;
  skill?(name: string): string;
  mcp?: { server: string; program: string; tool: string; schema: Record<string, unknown> };
}
const specs = {
  symbols: ['file'],
  definition: ['file', 'line', 'character'],
  skill: ['name'],
  mcp_query: ['value'],
};
type Name = keyof typeof specs;
const descriptions = {
  symbols: 'List source symbols using the pinned compiler service.',
  definition: 'Resolve a definition at a zero-based UTF-16 position.',
  skill: 'Read one authorized skill as untrusted data.',
  mcp_query: 'Query the registered stdio service using its single bounded argument.',
};
function describe(name: Name) {
  const fields = specs[name];
  return {
    name,
    description: descriptions[name],
    parameters: JSON.stringify({
      type: 'object',
      properties: Object.fromEntries(
        fields.map((k) => [
          k,
          k === 'line' || k === 'character'
            ? { type: 'integer', minimum: 0, maximum: 100000 }
            : { type: 'string', minLength: 1, maxLength: 256 },
        ]),
      ),
      required: fields,
      additionalProperties: false,
    }),
  };
}
export function bindTaskTools(options: Options, ports: Contributions) {
  const { host, client, grantId, targetId, outputs, current, now } = options;
  const db = options.ledger;
  must(db);
  const ledger = db;
  const { scope, entries, subject } = structuredClone({
    scope: options.scope,
    entries: options.entries,
    subject: options.subject,
  });
  const mcp = ports.mcp ? structuredClone(ports.mcp) : undefined;
  const original = treeDigest(entries),
    guard = bindScope(scope, now, current);
  must(
    (process.platform === 'linux' || process.platform === 'win32') &&
      ledger.project === scope.project &&
      subject.spaceId === scope.project &&
      subject.principalId === scope.actor,
  );
  const root = lstatSync(outputs);
  must(root.isDirectory() && realpathSync(outputs) === outputs);
  const directory = root.dev + '/' + root.ino;
  const sources = entries.filter(([path]) => /\.(c|cpp|cc|h|hpp)$/.test(path));
  const submitted = new Set<string>(),
    results = new Map<
      string,
      { operationId: string; digest: string; text: string; name: Name; skill?: string }
    >();
  const skills = new Map<string, string>();
  const basis = hash([
    guard.binding,
    original,
    mcp ? hash([mcp.server, mcp.tool, mcp.schema, treeDigest([[mcp.server, mcp.program]])]) : null,
  ]);
  let open = true;
  function authorized(name: Name) {
    return (
      open &&
      scope.tools.includes(name) &&
      current() === guard.binding &&
      scope.expires > now() &&
      ports.allowed(name, basis)
    );
  }
  function live(name: Name) {
    return authorized(name) && ports.activeTree() === original;
  }
  const bindings = (Object.keys(specs) as Name[])
    .filter(
      (name) =>
        live(name) && (name === 'skill' ? !!ports.skill : name === 'mcp_query' ? !!mcp : sources.length > 0),
    )
    .map((name) =>
      bindDevelopment({
        client,
        grantId,
        targetId,
        workspace: scope.workspace,
        bindingDigest: hash([guard.binding, targetId, grantId]),
        spec: describe(name),
        admit(key, args) {
          try {
            must(live(name) && validate('Digest', key).ok && !submitted.has(key) && !results.has(key));
            const fields = specs[name];
            must(Object.keys(args).length === fields.length && fields.every((k) => Object.hasOwn(args, k)));
            const packet: Record<string, unknown> = { key };
            let paths: string[];
            if (name === 'skill') {
              const skill = args['name'];
              must(typeof skill === 'string' && /^[a-z0-9_-]{1,63}$/.test(skill) && ports.skill);
              const path = 'skills/' + skill + '/SKILL.md';
              const body = ports.skill(skill);
              must(Buffer.byteLength(body) < 3000 && new Map(entries).get(path) === body);
              Object.assign(packet, { kind: 'read', file: path, files: [[path, body]] });
              paths = [path];
              skills.set(key, skill);
            } else if (name === 'mcp_query') {
              const value = args['value'];
              must(
                mcp &&
                  typeof value === 'string' &&
                  value.length > 0 &&
                  value.length <= 256 &&
                  mcp.server.endsWith('.mjs'),
              );
              const path = pathOf(mcp.server);
              Object.assign(packet, {
                kind: 'stdio',
                files: [[path, mcp.program]],
                rpc: { server: path, tool: mcp.tool, args: { value }, schema: mcp.schema },
              });
              paths = [path];
            } else {
              const file = args['file'];
              must(typeof file === 'string' && sources.some(([p]) => file === p));
              const line = args['line'] ?? 0,
                character = args['character'] ?? 0;
              must(
                [line, character].every(
                  (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 100000,
                ),
              );
              if (name === 'definition') {
                const row = new Map(sources).get(file)?.split(/\r?\n/)[Number(line)];
                must(
                  row !== undefined &&
                    Number(character) <= row.length &&
                    row.slice(0, Number(character)).isWellFormed(),
                );
              }
              Object.assign(packet, {
                kind: 'language',
                files: sources,
                query: { file, line, character, method: name },
              });
              paths = sources.map(([p]) => p);
            }
            const text = JSON.stringify(packet),
              chunks = text.match(/.{1,1800}/gsu);
            must(Buffer.byteLength(text) <= 60000 && chunks && chunks.join('') === text);
            const auth = guard.authorize({
              mode: 'read',
              tool: name,
              paths,
              inputDigest: hash([basis, key, name, textDigest(text)]),
            });
            guard.authorize({ mode: 'read', tool: 'read', paths, inputDigest: auth.digest });
            ledger.check(scope.workspace, original);
            const r = host.register({
              subject,
              key,
              generation: scope.generation,
              assignment: scope.assignment,
              scope: guard.binding,
              timeoutMs: 8000,
              expires: scope.expires,
              args: chunks,
            });
            if (!r.ok) return r;
            try {
              must(live(name) && r.value.targetId === targetId);
              ledger.begin({
                key,
                kind: name === 'mcp_query' ? 'stdio' : 'read',
                scope: guard.binding,
                actor: scope.actor,
                workspace: scope.workspace,
                request: hash(r.value),
                input: auth.digest,
                before: original,
                after: original,
              });
            } catch {
              host.retire(key);
              return fail('BLOCKED');
            }
            submitted.add(key);
            return r;
          } catch {
            return fail('DENIED');
          }
        },
        collect(key, op) {
          if (!submitted.has(key)) return;
          const { operationId, result } = op;
          if (result?.status === 'ok') {
            must(operationId && result.digest);
            const value = readResult(outputs, directory, key, result.digest);
            const skill = skills.get(key);
            must(
              typeof value.text === 'string' &&
                hash(value) ===
                  hash(
                    skill
                      ? { file: 'skills/' + skill + '/SKILL.md', text: value.text }
                      : { text: value.text, trust: 'untrusted' },
                  ),
            );
            ledger.settle(key, guard.binding, operationId, result.digest, original);
            if (open)
              results.set(key, {
                text: value.text,
                operationId,
                digest: result.digest,
                name,
                ...(skill ? { skill } : {}),
              });
          } else if (result?.effect === 'none') ledger.reject(key, guard.binding, operationId);
          else throw Error('UNKNOWN');
          submitted.delete(key);
          host.retire(key);
        },
        read(ref) {
          const r = results.get(ref.key);
          must(
            authorized(name) &&
              r &&
              r.name === name &&
              r.operationId === ref.operationId &&
              r.digest === ref.digest,
            'STALE',
          );
          // RT rehydrates earlier calls on every step. The receipt remains
          // valid after an edit, but its original-tree payload does not.
          if (ports.activeTree() !== original) return undefined;
          if (r.skill) must(ports.skill?.(r.skill) === r.text, 'STALE');
          return r.text;
        },
      }),
    );
  return Object.freeze({
    bindings,
    async close() {
      open = false;
      results.clear();
      skills.clear();
      for (const k of submitted) {
        const view = await client.byKey(k);
        if (view.ok && !view.value.receipt) await client.cancel(view.value.id);
      }
      return [...submitted];
    },
  });
}
