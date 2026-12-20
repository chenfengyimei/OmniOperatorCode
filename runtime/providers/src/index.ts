import type { ModelSource } from '@omnioperator/rt-gateway';
import { go as defaults } from './catalogue.js';
import { transport } from './transport.js';
export interface ChatConfig {
  base: string;
  model: string;
  credential?: () => string;
  local?: boolean;
  stream?: boolean;
  timeoutMs?: number;
}
export const go = { ...defaults } as const;
export function chat(config: ChatConfig): ModelSource {
  return transport(config);
}
