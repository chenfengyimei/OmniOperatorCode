import type { RecordsByProtocol } from './generated.js';
export interface Reader {
  read<K extends keyof RecordsByProtocol>(kind: K, id: string): RecordsByProtocol[K] | undefined;
}
export interface Writer {
  put<K extends keyof RecordsByProtocol>(
    kind: K,
    id: string,
    expected: number,
    value: RecordsByProtocol[K],
  ): void;
}
