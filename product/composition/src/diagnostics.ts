import { stripVTControlCharacters } from 'node:util';
import { privateText, safeText } from '@omnioperator/product-core';

// Enable only under a matching approved engineering scope. Fixed rechecks
// and terminal leases have separate, immutable execution policies.
export function diagnostics(spec: { diagnostic?: 'bash-v1'; verification?: string }) {
  return spec.diagnostic === 'bash-v1' && !spec.verification ? ['bash'] : [];
}
export function diagnosticOutput(input: string) {
  const text = safeText(stripVTControlCharacters(input)).replaceAll(/\/tmp\/job-[\w-]+\//g, './');
  if (
    privateText(input) ||
    privateText(text) ||
    /(?:oc_sk_|sk-|ghp_)\S|(?:bearer|authorization)\s+|(?:password|token|secret|api[_-]?key|authorization)["']?\s*[:=]/i.test(
      text,
    )
  )
    return '[sensitive output withheld]';
  return text;
}

// An inconclusive command has no exit code. Never interpret a contradictory
// receipt as a passing test or successful shell investigation.
export function validExit(status: unknown, exit: unknown) {
  if (exit === null) return status === 'inconclusive';
  return (
    typeof exit === 'number' &&
    Number.isInteger(exit) &&
    exit >= 0 &&
    exit <= 255 &&
    status === (exit === 0 ? 'passed' : 'failed')
  );
}
