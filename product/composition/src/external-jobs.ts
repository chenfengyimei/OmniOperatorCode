import type { ProductInput, ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import type { Job, Source } from './external-records.js';

type Producer = { source: string; revision: number; trust: number; attached: boolean };

// A scheduled time can recur after a clock adjustment and a source edit.
// A network read also loses ownership once a reporter run takes over.
export function outstanding(db: Journal, job: Job) {
  const saved = db.get<Job>('external-job', job.id);
  if (
    saved?.id === job.id &&
    saved.revision === job.revision &&
    saved.slot === job.slot &&
    saved.run === job.run &&
    !saved.done
  )
    return saved;
  return;
}

export const reportKey = (job: Job) => digest([job.id, job.slot]);

// Admission, scheduler and registry all resolve the same private binding.
// A normal chat in the same Worker conversation is never a report.
function checkReport(db: Journal, source: Source, job: Job, run: ProductRun, producer: Producer) {
  requireThat(
    source.adapter === 'agent' &&
      source.state === 'active' &&
      source.id === job.id &&
      source.revision === job.revision &&
      producer.source === source.id &&
      producer.revision === source.revision &&
      producer.trust === source.trust &&
      producer.attached === !!source.url &&
      run.id === job.run &&
      run.project === db.project &&
      run.session === source.producer &&
      run.mode === 'ask' &&
      run.key === reportKey(job) &&
      db.need<{ trust: number }>('binding', run.id).trust === source.trust,
    'DENIED',
  );
  const input = db.need<ProductInput>('input', run.id);
  requireThat(
    input.project === run.project &&
      input.session === run.session &&
      input.mode === run.mode &&
      input.key === run.key,
    'DENIED',
  );
}

export function reportRun(db: Journal, source: Source, job: Job) {
  requireThat(job.run, 'DENIED');
  const run = db.need<ProductRun>('run', job.run);
  checkReport(db, source, job, run, db.need<Producer>('external-producer', job.run));
  return run;
}

export function producerFor(db: Journal, run: ProductRun, trust: number) {
  const producer = db.get<Producer>('external-producer', run.id);
  if (!producer) return;
  const source = db.need<Source>('external-source', producer.source);
  const job = db.need<Job>('external-job', producer.source);
  requireThat(source.trust === trust && !job.done, 'DENIED');
  checkReport(db, source, job, run, producer);
  return { attached: producer.attached };
}
