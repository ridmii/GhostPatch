import { HOOK_SOURCE } from "../pure/console.js";
import { serializeAction, type RawAction } from "../pure/actions.js";
import type { ContentMessage } from "./messages.js";

const send = (message: ContentMessage) =>
  chrome.runtime.sendMessage(message).catch((err) => console.warn("[ghostpatch] send failed:", err));

function capture(raw: RawAction) {
  const step = serializeAction(raw);
  if (!step) return;
  send({ type: "action", step, snapshot: document.documentElement.outerHTML });
}

// Capture phase, so page handlers cannot swallow events before we see them.
document.addEventListener("click", (e) => e.isTrusted && capture({ kind: "click", target: e.target as Element }), true);
document.addEventListener("input", (e) => e.isTrusted && capture({ kind: "input", target: e.target as Element }), true);
document.addEventListener(
  "keydown",
  (e) => e.isTrusted && capture({ kind: "keydown", target: e.target as Element, key: e.key }),
  true,
);

window.addEventListener("message", (e) => {
  if (e.source !== window || e.data?.source !== HOOK_SOURCE) return;
  send({ type: "console-error", text: String(e.data.text) });
});
