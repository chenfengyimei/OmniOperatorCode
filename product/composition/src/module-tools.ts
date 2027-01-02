import { pathOf } from '@omnioperator/cp-core';
import { cleanText, requireThat } from '@omnioperator/product-core';
import type { ModelSource } from '@omnioperator/rt-gateway';
import { fitsEditArguments } from './build-files.js';
import { commandInput } from './diagnostics.js';
import { emptyRead, type ModuleRead } from './module-read.js';
import { usableTool } from './subagent.js';
import type { Motion } from './team-tasks.js';
import type { Member } from './worker-directory.js';

type Request = Parameters<ModelSource['stream']>[0];
// CP10 normalizes CRLF before matching a unique fragment. Keep the original
// arguments and byte cursor intact for CP's own validation and write.
const lf = (text: string) => text.replaceAll('\r\n', '\n');

// Project only the active CP binding. In particular, a pinned candidate can
// have different edit limits from a small inline job.
export function fileFields(request: Request, name: 'read' | 'edit' | 'create') {
  const tool = request.tools?.find((t) => t.name === name);
  if (!tool?.parameters) return;
  const schema = JSON.parse(tool.parameters);
  const fields = schema?.properties;
  if (schema?.type !== 'object' || schema.additionalProperties !== false || !fields) return;
  const bounded = (key: string, type: 'integer' | 'string' = 'string') => {
    const field = fields[key];
    if (field?.type !== type) return false;
    const value = type === 'integer' ? field.maximum : field.maxLength;
    return Number.isSafeInteger(value) && value > 0;
  };
  if (!bounded('file')) return;
  if (name === 'read' && (!bounded('limit', 'integer') || !bounded('offset', 'integer'))) return;
  if (name === 'edit' && (!bounded('before') || !bounded('after') || !bounded('expected'))) return;
  if (name === 'create' && !bounded('text')) return;
  return fields;
}

export function moduleTools(
  request: Request,
  member: Member,
  observed: ModuleRead | undefined,
  roots: string[],
  readOnly: string[],
) {
  const tools: Request['tools'] = [];
  // Keep the read tool usable even when the enum would overflow the schema.
  // moduleAction checks the authoritative membership for every call.
  const read = fileFields(request, 'read');
  if (!read) return tools;
  const readable = [...member.files, ...readOnly];
  const file = { ...read.file, enum: readable };
  const string = { type: 'string' };
  function add(
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required = Object.keys(properties),
  ) {
    const encode = () =>
      JSON.stringify({ type: 'object', properties, required, additionalProperties: false });
    let parameters = encode();
    if (parameters.length > 4096 && (name === 'read' || name === 'create')) {
      // A large enum is a presentation hint only. The host rechecks the
      // authoritative membership and create roots in moduleAction and the
      // team acceptor. Dropping the enum keeps the tool available for a
      // legitimate large module instead of silently removing read/create.
      const file = properties['file'];
      if (file && typeof file === 'object' && !Array.isArray(file)) {
        const unlisted = { ...(file as Record<string, unknown>) };
        delete unlisted['enum'];
        properties['file'] = unlisted;
      }
      parameters = encode();
    }
    if (parameters.length <= 4096) tools.push({ name, description, parameters });
  }
  add(
    'read',
    'Read assigned files or tests. Continue at next (UTF-8 bytes).',
    { file, offset: read.offset, limit: read.limit },
    ['file'],
  );
  const edit = fileFields(request, 'edit');
  if (observed && member.files.includes(observed.file) && edit) {
    const empty = emptyRead(observed);
    add(
      'edit',
      empty
        ? 'Initialize this empty file. Use "" for before and supply its content in after.'
        : 'Replace unique text. Fit 16384 JSON characters including escaping and bound digest.',
      {
        file: { ...edit.file, enum: [observed.file] },
        expected: { type: 'string', enum: ['observed'] },
        before: empty ? { type: 'string', enum: [''] } : { ...edit.before, minLength: 1 },
        after: edit.after,
      },
    );
  }
  const command = request.tools.find((t) => usableTool(t, 'bash'));
  if (command) tools.push(command);
  // A module Worker may need to reproduce an existing failure before making
  // its first edit. The host and team receipt validator still require the
  // final check on the current candidate, so exposing this read-only test does
  // not grant a write or success path.
  if (request.tools.some((t) => usableTool(t, 'test')))
    add('test', 'Check the current candidate.', { suite: { type: 'string', enum: ['unit'] } });
  add('coordinate', 'Ask Main to align an interface with the owner of another target.', {
    target: string,
    message: { type: 'string', maxLength: 800 },
  });
  const create = fileFields(request, 'create');
  if (roots.length && create) {
    const createDescription =
      'Create a new file inside this Worker module. Allowed relative parent directories: ' +
      JSON.stringify(roots);
    add(
      'create',
      createDescription.length <= 1024
        ? createDescription
        : 'Create a new file inside this Worker module. The host validates approved relative parent directories.',
      { file: create.file, text: create.text },
    );
  }
  return tools;
}

export function moduleAction(
  name: string,
  args: Record<string, unknown>,
  member: Member,
  observed: ModuleRead | undefined,
  readOnly: string[],
  parameters?: string,
): Motion | { name: 'coordinate'; target: string; message: string } {
  const keys = Object.keys(args);
  if (name === 'coordinate') {
    const { target, message } = args;
    requireThat(
      keys.length === 2 && typeof target === 'string' && typeof message === 'string' && message.length <= 800,
      'DENIED',
    );
    return { name, target, message: cleanText(message) };
  }
  if (name === 'bash') {
    requireThat(parameters, 'DENIED');
    return { name, args: commandInput(args, parameters) };
  }
  if (name === 'test') {
    requireThat(keys.length === 1 && args['suite'] === 'unit', 'DENIED');
    return { name, args: { suite: 'unit' } };
  }
  if (name === 'create') {
    const { file, text } = args;
    requireThat(
      keys.length === 2 && typeof file === 'string' && typeof text === 'string' && text.length > 0,
      'DENIED',
    );
    const path = pathOf(file);
    return { name, args: { file: path, text } };
  }
  const { file, before, after, offset, limit } = args;
  requireThat(
    typeof file === 'string' && (member.files.includes(file) || (name === 'read' && readOnly.includes(file))),
    'DENIED',
  );
  if (name === 'read') {
    requireThat(
      keys.every((k) => ['file', 'offset', 'limit'].includes(k)) &&
        (offset === undefined || (Number.isSafeInteger(offset) && Number(offset) >= 0)) &&
        (limit === undefined || (Number.isSafeInteger(limit) && Number(limit) > 0)),
      'DENIED',
    );
    return {
      name,
      args: {
        file,
        ...(typeof offset === 'number' && { offset }),
        ...(typeof limit === 'number' && { limit }),
      },
    };
  }
  requireThat(
    name === 'edit' &&
      keys.length === 4 &&
      observed?.file === file &&
      args['expected'] === 'observed' &&
      typeof before === 'string' &&
      typeof after === 'string' &&
      (before !== '' || (emptyRead(observed) && after.trim())) &&
      lf(before) !== lf(after) &&
      !lf(before).includes('\r') &&
      !lf(after).includes('\r') &&
      lf(observed.text).includes(lf(before)),
    'DENIED',
  );
  const edit = { file, expected: observed.digest, before, after };
  return { name, args: edit };
}

// Run after path ownership and the visible read have been checked. Never
// convert a permission error or an unknown execution outcome into a retry.
export function sizeProblem(command: Motion, request: Request) {
  if (command.name === 'bash' || command.name === 'test') return;
  const fields = fileFields(request, command.name);
  requireThat(fields, 'DENIED');
  for (const [key, value] of Object.entries(command.args)) {
    const field = fields[key];
    if (typeof value === 'number' && value > field.maximum)
      return key + ' exceeds ' + field.maximum + ' bytes';
    if (typeof value === 'string' && Array.from(value).length > field.maxLength)
      return key + ' exceeds ' + field.maxLength + ' characters';
  }
  if (!fitsEditArguments(JSON.stringify(command.args))) return 'the complete bound JSON is too large';
  return undefined;
}
