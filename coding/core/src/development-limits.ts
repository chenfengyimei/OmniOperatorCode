// Managed candidate operations. Reserve time within the one-hour RT10 step
// for model inference, stopping the guest and collecting the receipt.
export const developmentLimits = Object.freeze({
  files: 16384,
  fileBytes: 64 * 1024 * 1024,
  bytes: 512 * 1024 * 1024,
  diagnosticBytes: 16 * 1024,
  diagnosticEnvelopeBytes: 17 * 1024,
  bashMs: 55 * 60_000,
  checkMs: 10 * 60_000,
  testWindowMs: 30 * 60_000,
});
