import type { Manifest, Lifecycle } from './generated.js';
export interface PackagePort {
  registerPackage(manifest: Manifest): Lifecycle;
  enablePackage(id: string): Lifecycle;
  disablePackage(id: string): Promise<Lifecycle>;
}
export interface Transport {
  request(method: string, params: unknown, signal: AbortSignal): Promise<unknown>;
  close(): Promise<void>;
}
