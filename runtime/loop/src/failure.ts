import { terminal, type FaultCode, type Journal, type RunRecord } from '@omnioperator/rt-contracts';
import { discard, move, type Emit } from '@omnioperator/rt-session';

// A terminal model outcome and its charge must be committed together.
// A tool that crossed the sent boundary still needs its original receipt.
export function finishFailure(d: Journal, r: RunRecord, emit: Emit, code: FaultCode) {
  if (terminal(r.view.state)) return;
  if (r.pending) move(r, 'waiting-review', code);
  else {
    if (r.cancel && r.view.state !== 'cancelling') move(r, 'cancelling');
    move(r, r.cancel ? 'cancelled' : 'failed', code);
    discard(d, r);
  }
  emit(r.view.id, 'state');
}
