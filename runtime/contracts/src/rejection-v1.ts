import { RuntimeFault } from './validation.js';

type Cause = 'transient' | 'quota' | 'unclassified';

// This is local evidence for one rejected pre-stream request. No response
// body or provider-specific code belongs in a fault or in the journal.
export class RateRejection extends RuntimeFault {
  readonly classification: Cause;
  constructor(classification: Cause) {
    super('RATE_LIMIT');
    this.classification = classification;
  }
}

export function rateRejection(error: unknown): Cause | undefined {
  if (!(error instanceof RuntimeFault) || error.code !== 'RATE_LIMIT') return;
  // A trusted custom ModelSource can explicitly signal transient throttling.
  return error instanceof RateRejection ? error.classification : 'transient';
}
