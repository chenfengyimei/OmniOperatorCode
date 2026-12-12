import type * as P from '@omnioperator/protocols';
import type { Command } from '@omnioperator/cp-contracts';
import type { Scope, FileEntry } from '@omnioperator/cp-core';
import type { DevelopmentHost } from '@omnioperator/composition/development-v1';
import type { Client } from '@omnioperator/sdk';
import type { EngineeringLedger } from './ledger.js';
export interface Options {
  ledger?: EngineeringLedger;
  host: DevelopmentHost;
  client: Client;
  grantId: string;
  targetId: string;
  scope: Scope;
  subject: P.Subject;
  now: () => number;
  current: () => string;
  outputs: string;
  entries: FileEntry[];
  suites: Record<string, Command>;
}
