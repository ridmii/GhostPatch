/** Text rendering for errors captured in the page. Used by the injected hook and by tests. */

export const HOOK_SOURCE = "ghostpatch-hook";

interface ErrorLike {
  name?: unknown;
  message: string;
}

const isErrorLike = (v: unknown): v is ErrorLike =>
  typeof v === "object" && v !== null && typeof (v as ErrorLike).message === "string";

function formatOne(value: unknown): string {
  if (typeof value === "string") return value;
  if (isErrorLike(value)) return `${typeof value.name === "string" ? value.name : "Error"}: ${value.message}`;
  try {
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  } catch {
    return String(value);
  }
}

export function formatConsoleArgs(args: unknown[]): string {
  return args.map(formatOne).join(" ");
}

/** For window "error" events and unhandled rejections. */
export function formatWindowError(error: unknown, message?: string): string {
  if (error !== undefined && error !== null) return formatOne(error);
  return message ?? "Unknown error";
}
