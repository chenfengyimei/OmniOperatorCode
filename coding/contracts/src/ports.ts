import type { Patch, FileObservation, Command, TestPlan, TestEvidence } from './generated.js';
export interface WorkspacePort {
  observe(path: string): FileObservation;
  apply(patch: Patch, key: string): string;
}
export interface CommandPort {
  submit(command: Command, key: string): Promise<string>;
  inspect(key: string): Promise<'waiting' | 'settled' | 'review'>;
}
export interface TestGate {
  verify(plan: TestPlan, evidence: TestEvidence[]): boolean;
}
