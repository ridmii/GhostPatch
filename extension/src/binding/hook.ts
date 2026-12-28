/** Runs in the page's own JS world. Patches nothing but console.error and listens for uncaught errors. */
import { formatConsoleArgs, formatWindowError, HOOK_SOURCE } from "../pure/console.js";

const report = (text: string) => window.postMessage({ source: HOOK_SOURCE, text }, "*");

const originalError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  report(formatConsoleArgs(args));
  originalError(...args);
};

window.addEventListener("error", (e) => report(formatWindowError(e.error, e.message)));
window.addEventListener("unhandledrejection", (e) => report(formatWindowError(e.reason)));
