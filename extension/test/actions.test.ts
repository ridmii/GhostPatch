import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { serializeAction } from "../src/pure/actions.js";
import { formatConsoleArgs, formatWindowError } from "../src/pure/console.js";

const page = (html: string) => new JSDOM(`<!doctype html><body>${html}</body>`).window.document;

test("click on a button records a click with its selector", () => {
  const d = page(`<button data-testid="checkout">Checkout</button>`);
  assert.deepEqual(serializeAction({ kind: "click", target: d.querySelector("button")! }), {
    type: "click",
    selector: `[data-testid="checkout"]`,
  });
});

test("click on a child node records the interactive ancestor", () => {
  const d = page(`<button data-testid="checkout"><span>Check</span>out</button>`);
  const step = serializeAction({ kind: "click", target: d.querySelector("span")! });
  assert.equal(step?.selector, `[data-testid="checkout"]`);
});

test("click into a text field is ignored (the input event records the action)", () => {
  const d = page(`<input data-testid="u">`);
  assert.equal(serializeAction({ kind: "click", target: d.querySelector("input")! }), null);
});

test("click on a checkbox is recorded", () => {
  const d = page(`<input type="checkbox" data-testid="agree">`);
  assert.equal(serializeAction({ kind: "click", target: d.querySelector("input")! })?.type, "click");
});

test("input event records a type step with the current value", () => {
  const d = page(`<input data-testid="u">`);
  const input = d.querySelector("input")!;
  input.value = "demo";
  assert.deepEqual(serializeAction({ kind: "input", target: input }), { type: "type", selector: `[data-testid="u"]`, text: "demo" });
});

test("input on a non-text element is ignored", () => {
  const d = page(`<input type="checkbox">`);
  assert.equal(serializeAction({ kind: "input", target: d.querySelector("input")! }), null);
});

test("Enter in a text field is a keypress; Enter on a button is not (its click is recorded)", () => {
  const d = page(`<input data-testid="u"><button data-testid="b">Go</button>`);
  assert.deepEqual(serializeAction({ kind: "keydown", target: d.querySelector("input")!, key: "Enter" }), {
    type: "keypress",
    selector: `[data-testid="u"]`,
    text: "Enter",
  });
  assert.equal(serializeAction({ kind: "keydown", target: d.querySelector("button")!, key: "Enter" }), null);
});

test("ordinary character keys are not recorded as keypress", () => {
  const d = page(`<input data-testid="u">`);
  assert.equal(serializeAction({ kind: "keydown", target: d.querySelector("input")!, key: "a" }), null);
});

test("formatConsoleArgs renders errors without a stack, and mixed args", () => {
  assert.equal(
    formatConsoleArgs([new TypeError("Cannot read properties of undefined (reading 'total')")]),
    "TypeError: Cannot read properties of undefined (reading 'total')",
  );
  assert.equal(formatConsoleArgs(["failed:", { a: 1 }, 7]), 'failed: {"a":1} 7');
});

test("formatWindowError prefers the error object, then the message", () => {
  assert.equal(formatWindowError(new RangeError("bad"), "Uncaught RangeError: bad"), "RangeError: bad");
  assert.equal(formatWindowError(undefined, "Script error."), "Script error.");
});
