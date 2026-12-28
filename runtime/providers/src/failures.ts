import { ensure, RuntimeFault } from '@omnioperator/rt-contracts';
import { RateRejection, rateRejection } from '@omnioperator/rt-contracts/rejection-v1';

type Obj = Record<string, unknown>;

// Keep the runtime's closed fault vocabulary. Only the local host can read
// these categories, never response text, headers or arbitrary provider codes.
class ProviderFault extends RuntimeFault {
  readonly hint: string;
  constructor(code: 'DENIED' | 'INTERRUPTED' | 'TIMEOUT', hint: string) {
    super(code);
    this.hint = hint;
  }
}
export function retryableProviderLimit(error: unknown) {
  return error instanceof RateRejection && rateRejection(error) === 'transient';
}
export function providerFailure(error: unknown) {
  if (error instanceof RateRejection)
    return { reason: rateRejection(error) === 'quota' ? 'MODEL_QUOTA' : 'MODEL_RATE_LIMIT', rejected: true };
  if (error instanceof ProviderFault) return { reason: error.hint, rejected: false };
  if (!(error instanceof RuntimeFault)) return;
  const reason = {
    TIMEOUT: 'MODEL_TIMEOUT',
    ABORTED: 'MODEL_ABORTED',
    INTERRUPTED: 'MODEL_INTERRUPTED',
    INVALID: 'MODEL_INVALID',
    DENIED: 'MODEL_BLOCKED',
    LIMIT: 'MODEL_LIMIT',
  }[error.code as string];
  return reason ? { reason, rejected: false } : undefined;
}
function codes(error: unknown) {
  if (!error || typeof error !== 'object' || Array.isArray(error)) return [];
  const e = error as Obj;
  return [e['code'], e['type']].filter((v): v is string => typeof v === 'string');
}
function quotaError(error: unknown) {
  return codes(error).some((code) =>
    /^(insufficient_quota|insufficient_balance|billing_hard_limit_reached|credit_balance_too_low|quota_exceeded)$/i.test(
      code,
    ),
  );
}
export async function responseFault(response: Response) {
  const status = response.status;
  if (status === 401 || status === 403) return new ProviderFault('DENIED', 'MODEL_AUTH');
  if (status === 402) return new ProviderFault('DENIED', 'MODEL_QUOTA');
  if (status === 404) return new ProviderFault('DENIED', 'MODEL_NOT_FOUND');
  if (status === 408 || status === 504) return new ProviderFault('TIMEOUT', 'MODEL_TIMEOUT');
  if (status >= 500) return new ProviderFault('INTERRUPTED', 'MODEL_UNAVAILABLE');
  // A 429 may signal exhausted credit. Inspect only a small, bounded JSON
  // error. A slow, missing or malformed body cannot trigger a second request.
  const limited = status === 429;
  const reader = response.body?.getReader();
  if (reader) {
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      void reader.cancel().catch(() => {});
    }, 500);
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let raw = '',
        bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (expired) break;
        if (done) {
          const error: unknown = JSON.parse(raw + decoder.decode())?.error;
          if (quotaError(error))
            return limited ? new RateRejection('quota') : new ProviderFault('DENIED', 'MODEL_QUOTA');
          if (
            limited &&
            codes(error).some((code) =>
              /^(rate_limit_exceeded|rate_limit_error|rate_limit|too_many_requests|requests_per_minute|tokens_per_minute)$/i.test(
                code,
              ),
            )
          )
            return new RateRejection('transient');
          break;
        }
        bytes += value.byteLength;
        if (bytes > 8192) break;
        raw += decoder.decode(value, { stream: true });
      }
    } catch {
      // Fall back to the HTTP status.
    } finally {
      clearTimeout(timer);
      reader.releaseLock();
    }
  }
  return limited ? new RateRejection('unclassified') : new ProviderFault('DENIED', 'MODEL_REJECTED');
}
export function checkError(body: Obj) {
  if (quotaError(body['error'])) throw new ProviderFault('INTERRUPTED', 'MODEL_QUOTA');
  ensure(!body['error']);
}
