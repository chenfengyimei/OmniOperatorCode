// Managed candidate operations. Reserve time within the one-hour RT10 step
// for model inference, stopping the guest and collecting the receipt.
export const developmentLimits = Object.freeze({
  // Shared large-project envelope for the host and isolated development guests.
  files: 65536,
  fileBytes: 256 * 1024 * 1024,
  bytes: 2 * 1024 * 1024 * 1024,
  diagnosticBytes: 16 * 1024,
  diagnosticEnvelopeBytes: 17 * 1024,
  bashMs: 55 * 60_000,
  checkMs: 10 * 60_000,
  testWindowMs: 30 * 60_000,
  // The guest window and the kernel operation window are distinct. This
  // margin lets the host collect a signed receipt after the child exits.
  receiptMarginMs: 20_000,
});
