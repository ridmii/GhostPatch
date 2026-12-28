import type { FailureSignature } from "../types.js";

export interface PageState {
  consoleErrors: string[];
  urlPath: string;
  selectorCount: (selector: string) => Promise<number>;
}

export interface Detection {
  matched: boolean;
  /** Matched: what was reproduced. Not matched: which conditions were unmet. Deterministic text. */
  reason: string;
  matchedConsoleError?: string;
}

/** First line of an error message; stack frames carry line/column numbers we do not want to compare. */
const firstLine = (s: string) => s.split("\n")[0];

/**
 * Every condition present in the signature must hold (AND). An empty signature never matches,
 * so a malformed session cannot report a false reproduction.
 */
export async function evaluateSignature(sig: FailureSignature, state: PageState): Promise<Detection> {
  const met: string[] = [];
  const unmet: string[] = [];
  let matchedConsoleError: string | undefined;

  if (sig.consoleErrorMatches?.length) {
    const needle = sig.consoleErrorMatches.find((m) => state.consoleErrors.some((e) => e.includes(m)));
    const label = `console error contains ${JSON.stringify(sig.consoleErrorMatches)}`;
    if (needle !== undefined) {
      met.push(`console error contains ${JSON.stringify(needle)}`);
      matchedConsoleError = firstLine(state.consoleErrors.find((e) => e.includes(needle))!);
    } else unmet.push(label);
  }
  if (sig.urlEquals !== undefined) {
    const label = `url path equals ${JSON.stringify(sig.urlEquals)}`;
    (state.urlPath === sig.urlEquals ? met : unmet).push(
      state.urlPath === sig.urlEquals ? label : `${label} (was ${JSON.stringify(state.urlPath)})`,
    );
  }
  if (sig.selectorPresent !== undefined) {
    const label = `selector present ${JSON.stringify(sig.selectorPresent)}`;
    ((await state.selectorCount(sig.selectorPresent)) > 0 ? met : unmet).push(label);
  }
  if (sig.selectorAbsent !== undefined) {
    const label = `selector absent ${JSON.stringify(sig.selectorAbsent)}`;
    ((await state.selectorCount(sig.selectorAbsent)) === 0 ? met : unmet).push(label);
  }

  if (met.length + unmet.length === 0) return { matched: false, reason: "failure signature has no conditions" };
  if (unmet.length > 0) return { matched: false, reason: `unmet: ${unmet.join("; ")}` };
  return { matched: true, reason: met.join(" AND "), matchedConsoleError };
}
