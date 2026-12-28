import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildSession,
  dashboardLink,
  deriveFailureSignature,
  finishRecording,
  needsConsoleErrorGrace,
  networkFailureFrom,
  recordConsoleError,
  recordNetworkFailure,
  recordStep,
  startRecording,
} from "../src/pure/index.js";
import { deepDiff, syntheticCheckoutPayload, withoutVolatile } from "./synthetic.js";

test("deriveFailureSignature: distinct first lines of errors plus the URL path", () => {
  const sig = deriveFailureSignature(
    ["TypeError: x is undefined\n    at foo (app.js:1:1)", "TypeError: x is undefined", "Other"],
    "http://localhost:3100/error?from=checkout",
  );
  assert.deepEqual(sig, { consoleErrorMatches: ["TypeError: x is undefined", "Other"], urlEquals: "/error" });
});

test("deriveFailureSignature: no console errors leaves only the URL condition", () => {
  assert.deepEqual(deriveFailureSignature([], "http://localhost:3100/error"), { urlEquals: "/error" });
});

test("startRecording: appUrl is the tab origin and the first step navigates to its path", () => {
  const s = startRecording({ tabId: 7, tabUrl: "http://localhost:3100/shop?x=1" });
  assert.equal(s.appUrl, "http://localhost:3100");
  assert.deepEqual(s.steps, [{ type: "navigate", url: "/shop?x=1" }]);
  assert.equal(s.snapshots.length, 1);
});

test("recordStep: consecutive type steps on one selector collapse; other steps do not", () => {
  let s = startRecording({ tabId: 1, tabUrl: "http://localhost:3100/" });
  s = recordStep(s, { type: "type", selector: "#u", text: "d" }, "a");
  s = recordStep(s, { type: "type", selector: "#u", text: "demo" }, "b");
  s = recordStep(s, { type: "type", selector: "#p", text: "x" }, "c");
  s = recordStep(s, { type: "click", selector: "#go" }, "d");
  assert.deepEqual(s.steps.map((x) => [x.type, x.selector, x.text]), [
    ["navigate", undefined, undefined],
    ["type", "#u", "demo"],
    ["type", "#p", "x"],
    ["click", "#go", undefined],
  ]);
  assert.deepEqual(s.snapshots, ["", "b", "c", "d"]);
});

test("reducers ignore events once recording has stopped", () => {
  const s = { ...startRecording({ tabId: 1, tabUrl: "http://localhost:3100/" }), recording: false };
  assert.equal(recordStep(s, { type: "click", selector: "#a" }, "x"), s);
  assert.equal(recordConsoleError(s, "e"), s);
  assert.equal(recordNetworkFailure(s, { url: "http://localhost/x", status: 500 }), s);
});

test("networkFailureFrom keeps real failures and drops noise", () => {
  assert.deepEqual(networkFailureFrom({ url: "http://localhost:3100/api/x", statusCode: 500 }), { url: "http://localhost:3100/api/x", status: 500 });
  assert.deepEqual(networkFailureFrom({ url: "http://localhost:3100/api/x", error: "net::ERR_CONNECTION_REFUSED" }), { url: "http://localhost:3100/api/x", status: 0 });
  assert.equal(networkFailureFrom({ url: "http://localhost:3100/api/x", error: "net::ERR_ABORTED" }), null);
  assert.equal(networkFailureFrom({ url: "http://localhost:3100/favicon.ico", statusCode: 404 }), null);
  assert.equal(networkFailureFrom({ url: "chrome-extension://abc/x.js", statusCode: 404 }), null);
});

test("buildSession assigns ids s0..sN and anchors the marker on the last step", () => {
  const s = buildSession({
    id: "i",
    createdAt: "t",
    appUrl: "http://localhost:3100",
    steps: [{ type: "navigate", url: "/" }, { type: "click", selector: "#a" }],
    failureSignature: { urlEquals: "/error" },
    consoleErrors: [],
    networkFailures: [],
  });
  assert.deepEqual(s.steps.map((x) => x.id), ["s0", "s1"]);
  assert.equal(s.failureMarkerStep, 1);
  assert.throws(() => buildSession({ ...s, steps: [] }), /no steps/);
});

test("finishRecording returns a lean session plus one snapshot per step", () => {
  const { session, snapshots } = syntheticCheckoutPayload();
  assert.equal(snapshots.length, session.steps.length);
  assert.ok(session.steps.every((st) => !("domSnapshotId" in st)));
  assert.ok(snapshots[session.failureMarkerStep].includes('data-testid="checkout"'));
});

test("needsConsoleErrorGrace is true only while recording with no console error yet", () => {
  let s = startRecording({ tabId: 1, tabUrl: "http://localhost:3100/" });
  assert.equal(needsConsoleErrorGrace(s), true);
  assert.equal(needsConsoleErrorGrace(recordConsoleError(s, "TypeError: x")), false);
  assert.equal(needsConsoleErrorGrace({ ...s, recording: false }), false);
});

test("dashboardLink", () => {
  assert.equal(dashboardLink("http://localhost:3000/", "abc"), "http://localhost:3000/#/sessions/abc");
});

test("synthetic event sequence yields a session identical to server/fixtures/checkout-bug.session.json (modulo id, createdAt)", () => {
  const fixture = JSON.parse(readFileSync(new URL("../../server/fixtures/checkout-bug.session.json", import.meta.url), "utf8"));
  const diff = deepDiff(withoutVolatile(fixture), withoutVolatile(syntheticCheckoutPayload().session));
  assert.deepEqual(diff, []);
});
