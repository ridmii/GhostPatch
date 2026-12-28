import { pickSelector } from "./selector.js";
import type { RecordedStep } from "./types.js";

export type RawAction =
  | { kind: "click"; target: Element }
  | { kind: "input"; target: Element }
  | { kind: "keydown"; target: Element; key: string };

const INTERACTIVE = 'button, a[href], input, select, textarea, label, [role="button"], [data-testid]';
const RECORDED_KEYS = new Set(["Enter", "Escape"]);
const NON_TEXT_INPUT_TYPES = new Set(["checkbox", "radio", "button", "submit", "reset", "file", "image", "range", "color"]);

export function resolveClickTarget(el: Element): Element {
  return el.closest(INTERACTIVE) ?? el;
}

function isTextEntry(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === "textarea") return true;
  if (tag !== "input") return false;
  return !NON_TEXT_INPUT_TYPES.has((el.getAttribute("type") ?? "text").toLowerCase());
}

/** DOM event -> step. null means "not worth recording". */
export function serializeAction(raw: RawAction): RecordedStep | null {
  switch (raw.kind) {
    case "click": {
      const target = resolveClickTarget(raw.target);
      const tag = target.tagName.toLowerCase();
      // Focusing a field or opening a select is not an action; the later input event is.
      if (isTextEntry(target) || tag === "select") return null;
      return { type: "click", selector: pickSelector(target) };
    }
    case "input": {
      if (!isTextEntry(raw.target)) return null;
      return {
        type: "type",
        selector: pickSelector(raw.target),
        text: (raw.target as HTMLInputElement | HTMLTextAreaElement).value,
      };
    }
    case "keydown": {
      if (!RECORDED_KEYS.has(raw.key)) return null;
      // Enter on a button or link already produces a click event.
      const tag = raw.target.tagName.toLowerCase();
      if (raw.key === "Enter" && (tag === "button" || tag === "a")) return null;
      return { type: "keypress", selector: pickSelector(raw.target), text: raw.key };
    }
  }
}
