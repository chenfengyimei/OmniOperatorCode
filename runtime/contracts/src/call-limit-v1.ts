import type { Usage } from './generated.js';
import { check, ensure, RuntimeFault } from './validation.js';

// The assembler can reject a complete, metered call without exposing its
// arguments as a Decision, an executable tool intent or a persisted body.
export class MeteredCallLimit extends RuntimeFault {
  readonly tool: string;
  readonly length: number;
  readonly argumentBytes: number;
  readonly usage: Usage;
  constructor(tool: string, length: number, argumentBytes: number, usage: Usage) {
    super('LIMIT');
    this.tool = tool;
    this.length = length;
    this.argumentBytes = argumentBytes;
    this.usage = usage;
    check('Usage', usage);
    ensure(
      Number.isSafeInteger(length) &&
        length > 16384 &&
        Number.isSafeInteger(argumentBytes) &&
        argumentBytes >= length &&
        argumentBytes <= 65536,
      'LIMIT',
    );
  }
}
