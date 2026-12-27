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
