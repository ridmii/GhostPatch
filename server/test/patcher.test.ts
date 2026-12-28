import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { stripMarkdownFences, validatePatchDiff } from "../src/patcher/guard.js";
import { createOpenAICompatibleLlm, MissingLlmKeyError, type LlmClient } from "../src/patcher/llm.js";
import { runPatchWorkflow, type SandboxHarness } from "../src/patcher/patcher.js";
import { normalizeDiffForSandbox } from "../src/patcher/sandbox.js";
import { Store } from "../src/store.js";
import type { Session } from "../src/types.js";

const fixture: Session = JSON.parse(
  readFileSync(new URL("../fixtures/checkout-bug.session.json", import.meta.url), "utf8"),
);

const GOOD_DIFF = [
  "--- a/demo-app/public/app.js",
  "+++ b/demo-app/public/app.js",
  "@@ -54,7 +54,8 @@",
  "     if (!res.ok) throw new Error(res.data.error);",
  "     const order = res.data;",
  "     const confirmation = $(\"#confirmation\");",
  "-    confirmation.textContent = `Order ${order.orderId} placed. Total: ${money(order.summary.total)}`;",
  "+    const totalText = order.summary ? ` Total: ${money(order.summary.total)}` : \"\";",
  "+    confirmation.textContent = `Order ${order.orderId} placed.${totalText}`;",
  "     confirmation.classList.remove(\"hidden\");",
  "     renderCart({ lines: [], count: 0 });",
  "",
].join("\n");

const TOGGLE_CHEAT_DIFF = [
  "--- a/demo-app/src/app.ts",
  "+++ b/demo-app/src/app.ts",
  "@@ -78,4 +78,4 @@",
  "   app.all(\"/__toggle-bug\", (req, res) => {",
  "-    bugEnabled = set === \"on\" ? true : set === \"off\" ? false : !bugEnabled;",
  "+    bugEnabled = false;",
  "     res.json({ bugEnabled });",
  "",
].join("\n");

const SERVER_BRANCH_CHEAT_DIFF = [
  "--- a/demo-app/src/app.ts",
  "+++ b/demo-app/src/app.ts",
  "@@ -21,3 +21,3 @@",
  " /** Cart size above which the injected bug triggers. */",
  "-const BUG_CART_THRESHOLD = 2;",
  "+const BUG_CART_THRESHOLD = 999;",
  " ",
  "",
].join("\n");

function mockHarness(overrides: Partial<SandboxHarness> = {}): SandboxHarness & { stopped: number; removed: number } {
  const state = { stopped: 0, removed: 0 };
  return {
    get stopped() {
      return state.stopped;
    },
    get removed() {
      return state.removed;
    },
    createSandbox: () => "/mock/sandbox",
    writeTest: () => undefined,
    startServer: async (_dir, port) => ({
      baseUrl: `http://localhost:${port}`,
      port,
      stop: async () => {
        state.stopped++;
      },
    }),
    setBugToggle: async (_url, on) => on,
    runTest: async () => ({ ok: true, exitCode: 0, output: "1 passed" }),
    applyDiff: () => ({ ok: true, appliedDiff: GOOD_DIFF }),
    resetFiles: () => undefined,
    removeSandbox: async () => {
      state.removed++;
    },
    ...overrides,
  };
}

test("validatePatchDiff accepts clean client guard diff and strips markdown fences", () => {
  const stripped = stripMarkdownFences(`\`\`\`diff\n${GOOD_DIFF}\`\`\``);
  assert.equal(validatePatchDiff(stripped).ok, true);
  assert.ok(normalizeDiffForSandbox(stripped).includes("--- a/public/app.js"));
});

test("validatePatchDiff rejects diffs touching /__toggle-bug or bugEnabled", () => {
  const res = validatePatchDiff(TOGGLE_CHEAT_DIFF);
  assert.equal(res.ok, false);
  assert.match(res.reason, /__toggle-bug|bugEnabled/i);
});

test("validatePatchDiff rejects diffs touching the server bug-injection branch", () => {
  const res = validatePatchDiff(SERVER_BRANCH_CHEAT_DIFF);
  assert.equal(res.ok, false);
  assert.match(res.reason, /bug-injection/i);
});

test("validatePatchDiff rejects paths outside demo-app/", () => {
  const bad = "--- a/server/src/app.ts\n+++ b/server/src/app.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n";
  const res = validatePatchDiff(bad);
  assert.equal(res.ok, false);
  assert.match(res.reason, /outside demo-app/i);
});

test("before-patch-must-fail halts immediately without calling the LLM", async () => {
  let llmCalls = 0;
  const llm: LlmClient = {
    model: "mock",
    async proposeDiff() {
      llmCalls++;
      return GOOD_DIFF;
    },
  };
  const harness = mockHarness({
    runTest: async () => ({ ok: true, exitCode: 0, output: "unexpectedly passed" }),
  });

  const record = await runPatchWorkflow(fixture, { llm, harness, sourceFiles: [] });
  assert.equal(record.verification.status, "before-test-did-not-fail");
  assert.equal(record.verification.beforePatchTestResult, "pass");
  assert.equal(record.verification.afterPatchTestResult, "not-run");
  assert.equal(record.verification.otherTestsResult, "not-run");
  assert.equal(llmCalls, 0, "LLM must not be called if before-patch test did not fail");
  assert.equal(harness.stopped, 1);
  assert.equal(harness.removed, 1);
});

test("retry path: bad diff on attempt 1 triggers one retry and passes on attempt 2", async () => {
  const prompts: string[] = [];
  const responses = [TOGGLE_CHEAT_DIFF, GOOD_DIFF];
  const llm: LlmClient = {
    model: "mock",
    async proposeDiff(prompt) {
      prompts.push(prompt);
      return responses.shift()!;
    },
  };
  let testCall = 0;
  const harness = mockHarness({
    runTest: async () => {
      testCall++;
      // Call 1 = before-patch (must fail); Call 2 = after-patch (pass); Call 3 = other tests (pass).
      return testCall === 1
        ? { ok: false, exitCode: 1, output: "failed on reading 'total'" }
        : { ok: true, exitCode: 0, output: "passed" };
    },
  });

  const record = await runPatchWorkflow(fixture, { llm, harness, sourceFiles: [] });
  assert.equal(record.verification.status, "passed");
  assert.equal(record.verification.beforePatchTestResult, "fail");
  assert.equal(record.verification.afterPatchTestResult, "pass");
  assert.equal(record.verification.otherTestsResult, "pass");
  assert.equal(record.verification.attempts.length, 2);
  assert.equal(record.verification.attempts[0].guardPassed, false);
  assert.equal(record.verification.attempts[1].guardPassed, true);
  assert.ok(prompts[1].includes("PREVIOUS ATTEMPT FAILED"));
});

test("LLM cache reuses cached diff on rerun without calling LLM again", async () => {
  const store = new Store(":memory:");
  let llmCalls = 0;
  const llm: LlmClient = {
    model: "mock-cached",
    async proposeDiff() {
      llmCalls++;
      return GOOD_DIFF;
    },
  };
  const makeTestRunner = () => {
    let n = 0;
    return async () => {
      n++;
      return n === 1 ? { ok: false, exitCode: 1, output: "fail" } : { ok: true, exitCode: 0, output: "pass" };
    };
  };

  try {
    const first = await runPatchWorkflow(fixture, {
      llm,
      cache: store.llmCache(),
      harness: mockHarness({ runTest: makeTestRunner() }),
      sourceFiles: [],
    });
    const second = await runPatchWorkflow(fixture, {
      llm,
      cache: store.llmCache(),
      harness: mockHarness({ runTest: makeTestRunner() }),
      sourceFiles: [],
    });
    assert.equal(first.cached, false);
    assert.equal(second.cached, true);
    assert.equal(llmCalls, 1);
  } finally {
    store.close();
  }
});

test("OpenAI-compatible LLM client sends temperature=0 and fails loudly without API key", async () => {
  const noKey = createOpenAICompatibleLlm({ apiKey: "" });
  await assert.rejects(() => noKey.proposeDiff("hi"), MissingLlmKeyError);

  let capturedBody: Record<string, unknown> | undefined;
  let capturedAuth = "";
  const client = createOpenAICompatibleLlm({
    apiKey: "test-key",
    baseUrl: "https://example.test/v1",
    model: "gpt-4o-mini",
    fetchFn: (async (_url, init) => {
      capturedAuth = (init?.headers as Record<string, string>).Authorization;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ choices: [{ message: { content: GOOD_DIFF } }] }), { status: 200 });
    }) as typeof fetch,
  });

  const out = await client.proposeDiff("fix it");
  assert.equal(out, GOOD_DIFF);
  assert.equal(capturedAuth, "Bearer test-key");
  assert.equal(capturedBody?.temperature, 0);
  assert.equal(capturedBody?.model, "gpt-4o-mini");
});
