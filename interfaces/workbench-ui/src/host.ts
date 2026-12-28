import { createContext, useContext } from 'react';
import type { WorkbenchAdapter } from '@omnioperator/workbench-client';
export type HostServices = WorkbenchAdapter & {
  writeText(text: string): Promise<void>;
  onProjects?(open: () => void): () => void;
  notify?(reason: 'approval' | 'decision'): Promise<void>;
};
export const Host = createContext<HostServices | undefined>(undefined);
export function useHost() {
  const host = useContext(Host);
  if (!host) throw Error('UNAVAILABLE');
  return host;
}
