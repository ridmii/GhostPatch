import type { FailureSignature } from "./types.js";

const firstLine = (s: string) => s.split("\n")[0].trim();

/**
 * Deterministic default signature: every distinct console error seen (first line only) and the URL path
 * at the moment "Bug happened" was clicked. The runner requires all present conditions to hold.
 */
export function deriveFailureSignature(consoleErrors: string[], currentUrl: string): FailureSignature {
  const matches = [...new Set(consoleErrors.map(firstLine).filter((e) => e.length > 0))];
  const signature: FailureSignature = {};
  if (matches.length > 0) signature.consoleErrorMatches = matches;
  signature.urlEquals = new URL(currentUrl).pathname;
  return signature;
}
