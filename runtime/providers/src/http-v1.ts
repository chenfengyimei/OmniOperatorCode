import { RateRejection } from '@omnioperator/rt-contracts/rejection-v1';
import { responseFault } from './failures.js';

// Only the trusted MD transport consumes this entry. Do not give callers
// the rejection constructor or an arbitrary provider error body.
export async function modelHttpFault(response: Response): Promise<Error> {
  return responseFault(response);
}

export function rejectedBeforeStream(error: unknown) {
  return error instanceof RateRejection;
}
