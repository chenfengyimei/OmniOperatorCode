import { fail, type Result } from '@omnioperator/protocols';
import { openCandidate, type NativeOptions, type NativeCandidate } from './native.js';
export type { NativeOptions, NativeCandidate } from './native.js';
export { directoryPort, type DirectoryOptions } from './workspace.js';

export function openNative(options: NativeOptions): Promise<Result<NativeCandidate>> {
  return openCandidate(options);
}
export {
  openContainer,
  containerInspector,
  type GatewayBinding,
  type ContainerOptions,
  type ContainerCandidate,
} from './container.js';
export { httpsTransport, substitutionPort, type SecretStore, type TlsOptions } from './https.js';
export { openJournal, type JournalDriver } from './journal.js';
export { inputLimits, developmentResources } from './input-limits.js';
export { openWindows, type WindowsOptions, type WindowsCandidate } from './windows.js';

/** Bound a trusted port call without claiming its work has stopped on timeout. */
export function bounded<T>(pending: Promise<Result<T>>, ms: number): Promise<Result<T>> {
  return new Promise((resolve) => {
    const timer = setTimeout(
      () => resolve(fail('TIMEOUT')),
      Number.isFinite(ms) ? Math.max(1, Math.min(3_600_000 + 15_000, ms)) : 1,
    );
    pending.then(resolve, () => resolve(fail('UNAVAILABLE'))).finally(() => clearTimeout(timer));
  });
}
