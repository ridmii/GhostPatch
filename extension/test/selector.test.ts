import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { cssPath, pickSelector } from "../src/pure/selector.js";

const page = (html: string) => new JSDOM(`<!doctype html><body>${html}</body>`).window.document;

test("data-testid wins over id, name and role", () => {
  const d = page(`<button id="b" name="n" data-testid="go">Go</button>`);
  assert.equal(pickSelector(d.querySelector("button")!), `[data-testid="go"]`);
});

test("id is used when there is no data-testid", () => {
  const d = page(`<button id="go">Go</button>`);
  assert.equal(pickSelector(d.querySelector("button")!), `#go`);
});

test("non-unique data-testid falls through to the next candidate", () => {
  const d = page(`<button data-testid="x" id="first">A</button><button data-testid="x" id="second">B</button>`);
  assert.equal(pickSelector(d.querySelector("#second")!), `#second`);
});

test("name attribute is used before role", () => {
  const d = page(`<input name="email"><button>Save</button>`);
  assert.equal(pickSelector(d.querySelector("input")!), `[name="email"]`);
});

test("button falls back to role + accessible name", () => {
  const d = page(`<div><button>Checkout</button><button>Cancel</button></div>`);
  assert.equal(pickSelector(d.querySelector("button")!), `role=button[name="Checkout"]`);
});

test("link uses role=link", () => {
  const d = page(`<a href="/x">Back to shop</a>`);
  assert.equal(pickSelector(d.querySelector("a")!), `role=link[name="Back to shop"]`);
});

test("duplicate role+name falls back to a CSS path", () => {
  const d = page(`<div><button>Add</button></div><div><button>Add</button></div>`);
  const second = d.querySelectorAll("button")[1];
  const sel = pickSelector(second);
  assert.equal(sel, "body > div:nth-of-type(2) > button:nth-of-type(1)");
  assert.equal(d.querySelector(sel), second);
});

test("CSS path is stable for the same DOM and resolves back to the element", () => {
  const html = `<div><span>a</span><span>b</span><ul><li>1</li><li id="t">2</li></ul></div>`;
  const first = cssPath(page(html).querySelector("#t")!);
  const d = page(html);
  assert.equal(cssPath(d.querySelector("#t")!), first);
  assert.equal(d.querySelector(first), d.querySelector("#t"));
});

test("ids with special characters use an attribute selector", () => {
  const d = page(`<button id="a:b">X</button>`);
  assert.equal(pickSelector(d.querySelector("button")!), `[id="a:b"]`);
});
