import { validate } from '@omnioperator/ow-contracts/record-v1';
import type { Artifact, Task } from '@omnioperator/ow-contracts';
import { fingerprint } from '@omnioperator/owa-core';
import type { Store } from '@omnioperator/project-store';

// OW09 allows 8,192 code points. OW19 accepts distinct 2,048-character
// items. Number long sections so even repeated passages remain intact.
function remaining(objective: string) {
  const chars = Array.from(objective);
  if (chars.length <= 2048) return [objective];
  const width = 2040;
  const count = Math.ceil(chars.length / width);
  return Array.from(
    { length: count },
    (_, i) => '[' + (i + 1) + '/' + count + '] ' + chars.slice(i * width, (i + 1) * width).join(''),
  );
}

export function prepareHandoff(
  db: Store,
  t: Task,
  previous: string,
  checkpoint: string,
  operations: string[],
) {
  const body = {
    taskId: t.id,
    generation: t.generation,
    previous,
    checkpoint,
    artifacts: db
      .list<Artifact>('artifact')
      .filter((x) => x.taskId === t.id && x.state === 'published')
      .map((x) => x.id),
    operations,
    completed: [],
    remaining: remaining(t.objective),
    risks: ['prior-attempt'],
    next: t.criteria,
  };
  return validate('ow19', { ...body, digest: fingerprint(body) });
}
