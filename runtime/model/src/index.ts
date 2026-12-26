import {
  validate,
  ensure,
  assertSafe,
  RuntimeFault,
  type ModelSource,
  type Decision,
  type ModelRequest,
  type Usage,
  type Call,
} from '@omnioperator/rt-contracts';
/** No tool can escape this assembler until the provider finishes AND closes the stream. */
export async function assemble(
  source: ModelSource,
  request: ModelRequest,
  signal: AbortSignal,
  delta?: (text: string) => void,
): Promise<Decision> {
  const pieces = new Map<number, Call>();
  const argumentSizes = new Map<number, number>();
  let text = '',
    characters = 0,
    done = false,
    end: string | undefined,
    usage: Usage | undefined,
    frames = 0,
    published = 0;
  try {
    for await (const raw of source.stream(request, signal)) {
      ensure(!signal.aborted, 'ABORTED');
      ensure(++frames <= 32768, 'LIMIT');
      const f = validate('rt07', raw);
      ensure(!done && (!end || f.kind === 'usage' || f.kind === 'done'));
      switch (f.kind) {
        case 'text': {
          text += f.text;
          characters += Array.from(f.text ?? '').length;
          ensure(characters <= 65536, 'LIMIT');
          // Keep a trailing incomplete token private. Publish only screened text.
          const tail = text.slice(published);
          const safeEnd = Math.max(
            tail.lastIndexOf(' '),
            tail.search(/[\p{Script=Han}。！？、][^\p{Script=Han}。！？、]*$/u) + 1,
          );
          const until = published + safeEnd;
          if (until > published && (safeEnd >= 32 || until === text.length)) {
            assertSafe(text);
            delta?.(text.slice(published, until));
            published = until;
          }
          break;
        }
        case 'call': {
          const i = f.index;
          ensure(i !== undefined);
          const part = pieces.get(i) ?? { id: '', name: '', arguments: '' };
          if (f.id) {
            ensure(!part.id || part.id === f.id);
            part.id = f.id;
          }
          part.name += f.name ?? '';
          part.arguments += f.arguments ?? '';
          // Each RT07 fragment is well formed. Count Unicode code points
          // once per fragment, matching JSON Schema even across many deltas.
          const size = (argumentSizes.get(i) ?? 0) + Array.from(f.arguments ?? '').length;
          ensure(part.name.length <= 64 && size <= 16384, 'LIMIT');
          argumentSizes.set(i, size);
          pieces.set(i, part);
          break;
        }
        case 'end':
          end = f.finish;
          break;
        case 'usage':
          ensure(end && !usage);
          usage = f.usage;
          break;
        case 'done':
          ensure(end, 'INTERRUPTED');
          done = true;
      }
    }
  } catch (error) {
    if (frames > 0 && error instanceof RuntimeFault && error.code === 'RATE_LIMIT')
      throw new RuntimeFault('INTERRUPTED');
    throw error;
  }
  ensure(!signal.aborted, 'ABORTED');
  ensure(done && end, 'INTERRUPTED');
  if (end === 'length' || end === 'content_filter')
    throw new RuntimeFault(end === 'length' ? 'LIMIT' : 'DENIED');
  ensure((end === 'tool_calls') === pieces.size > 0);
  const calls: Call[] = [];
  for (let i = 0; i < pieces.size; i++) {
    const part = pieces.get(i);
    ensure(part);
    assertSafe(part.id);
    assertSafe(part.name);
    assertSafe(part.arguments);
    calls.push(part);
  }
  assertSafe(text);
  const message = validate('rt04', { role: 'assistant', content: text, ...(calls.length ? { calls } : {}) });
  if (text.length > published) delta?.(text.slice(published));
  return { message, ...(usage ? { usage } : {}) };
}
