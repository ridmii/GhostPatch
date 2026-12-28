# Decisions and deviations

## Phase 1

- **Demo app client is plain JavaScript** (`demo-app/public/app.js`), not TypeScript. It is served statically with no build step, so the patcher can edit the exact file that runs in the browser. The server is TypeScript (run with `tsx`).
- **Where the bug lives:** with the toggle ON, `/api/checkout` omits `summary` when the cart has more than 2 lines. The client then reads `order.summary.total` and throws `TypeError: Cannot read properties of undefined (reading 'total')`. It logs the error with `console.error` and navigates to `/error`. This is Chrome's real wording, not the brief's paraphrase. Failure signatures will use the substring `reading 'total'`.
- **Known-good fix:** guard `order.summary` in the checkout handler in `app.js`. Turning the toggle off also makes the flow pass.
- **`/__reset` keeps the bug toggle.** It clears the user, cart and order counter. The toggle is a dev setting and not session state. Otherwise every replay would silently turn the bug off.
- **`/__toggle-bug`** accepts any HTTP method. It flips the flag, or sets it with `?set=on|off`. The bug is ON by default, or OFF with `DEMO_BUG=off`.
- **Single-user in-memory state:** the demo app has one global user and one global cart. That is fine because every replay runs `/__reset` and replays run one at a time.
- **Existing tests** (`demo-app/tests/login.spec.ts` and `small-checkout.spec.ts`) cover login and a 2-item checkout. They pass whether the bug is on or off, so they work as the "other tests" check.
- **npm workspaces:** the root `package.json` holds the shared tooling. More workspaces will be added in later phases.

## Phase 2

- **Sandbox issue (Phase 1 note):** the sandbox is the tool sandbox around the agent's shell, not Playwright or the app. Under it, `npx playwright test` with the `webServer` config failed with ECONNREFUSED on ::1 and 127.0.0.1 port 3100. The same command passed outside the sandbox. `npm run demo-phase-1` passes inside it because the app and the browser run in one process. The root cause was not diagnosed.
- **No webServer in the runner or generated tests.** The runner never starts the demo app. It takes a `baseUrl` (default `session.appUrl`, scripts use `GHOSTPATCH_DEMO_URL` or `http://localhost:3100`). If `POST /__reset` fails it throws `AppUnreachableError` instead of returning a result. The existing demo-app tests still use `webServer` with `reuseExistingServer`, so they also work against an app that is already running.
- **Selector strings are Playwright selector syntax:** `[data-testid="x"]`, `#id`, `[name="x"]`, `role=button[name="Y"]`, or a CSS path. The runner passes them to `page.locator` and the generated tests will use the same strings.
- **Signature semantics:** every condition present in the signature must hold (AND). Within `consoleErrorMatches` any one string may match. An empty signature never matches. The detector runs after every step. On a match the replay stops, and `stepsExecuted` counts the matching step.
- **Settling:** after each step the runner waits until no requests are in flight for two consecutive 40ms polls (capped at 3s). Without this, the checkout click can race the last add-to-cart request. After the final step it polls up to 3s for the signature, because the redirect lands asynchronously.
- **Result status:** `fail` means the signature was reproduced, `pass` means all steps ran with no signature, and `error` means a step could not run (for example the selector is missing after ddmin removed the login) or the 15s cap was hit. Minimization will only read `failureDetected`. The per-step timeout is 2s.
- **Log shape:** `ReplayResult.log` is structured `ReplayLogEntry[]`, not the brief's `string[]`. `formatLog` renders lines for display and for the persisted `Attempt.log`.
- **Cost note for Phase 4:** a replay that does not reproduce waits the full 3s signal window after its last step. That is about 4.5s per negative trial, so 40 trials could take about 3 minutes in the worst case. Phase 4 should revisit this before the 90s rerun target.

- **Phase 4 rule (carried from review): `error` is never a valid reproduction.** The minimizer must accept a removal only when the trial returns `failureDetected: true` (status `fail`). A trial with status `error` (missing selector, step timeout, replay cap) means REJECT the removal. Do not treat it as no failure or as an acceptable shrink. Trials that end in `error` should still be logged as attempts and counted toward the 40-replay budget.

## Phase 3

- **Two-layer extension.** Logic lives in `extension/src/pure/` (unit-tested against jsdom). The `extension/src/binding/` layer only wires Chrome APIs. See `extension/DESIGN.md`.
- **Recording state lives in the service worker** (`chrome.storage.session`), not in content scripts, because the page navigates (checkout redirects to `/error`). Updates go through one promise queue so concurrent events cannot lose writes.
- **Base URL** = origin of the active tab at record start (`chrome.tabs`). The first step is `navigate` to that tab's path.
- **Record start resets and reloads.** The background worker calls `POST {origin}/__reset` and reloads the tab, so the recorded flow starts from the same clean state the runner replays from. If the reset fails, the popup shows the error and recording does not start.
- **Snapshots are not in the session.** `Step.domSnapshotId` is not emitted. The upload is `{ session, snapshots: string[] }` and `snapshots[i]` belongs to step `i`. The server stores them in a `snapshots` table keyed by `(session_id, step_index)`. The initial `navigate` step has an empty snapshot (there is no DOM before the first load). Each other snapshot is taken at event time in the capture phase, so it shows the page just before the action takes effect.
- **Step coalescing.** One `input` event fires per keystroke. Consecutive `type` steps on the same selector collapse into one with the latest value, and `type` replays with Playwright `fill`. Clicks into text fields are not recorded (focus is not an action). Only `Enter` and `Escape` are recorded as `keypress`, and `Enter` on a button or link is skipped because the browser also fires a click. `select` elements are not supported (cut from the MVP).
- **Signature derivation:** `consoleErrorMatches` holds the distinct first lines of every console error seen in the session, and `urlEquals` is the URL path when the bug button was clicked. The runner ANDs these conditions. The full error line is used, not a fragment, so the Phase 1 and 2 fixture `checkout-bug.session.json` was changed from `reading 'total'` to the full `TypeError: Cannot read properties of undefined (reading 'total')`. The phase 2 acceptance still passes.
- **Console capture:** a `world: MAIN` content script patches `console.error` and listens for `error` and `unhandledrejection`, then `postMessage`s the text to the isolated content script. It only sees JS-initiated errors, not browser-generated ones such as failed resource loads. Those are covered by network failures.
- **Network failures:** `webRequest.onErrorOccurred` records status 0 and `onCompleted` records HTTP status 400 or higher. Aborted requests, `/favicon.ico` and non-http URLs are dropped. The real recording therefore includes `{url: /error, status: 500}`, because the demo app answers `/error` with HTTP 500. This is correct and harmless: the signature does not use it.
- **Backend:** Fastify and better-sqlite3 (`server/src`) with `POST /sessions`, `GET /sessions`, `GET /sessions/:id`, `GET /sessions/:id/snapshots/:i` and `POST /sessions/:id/replay`. Uploads are validated and rejected with 400 and details. A duplicate id returns 409. Replays are serialised because the demo app has one global state. A failed replay is stored as a run with `status: error` and surfaced as 502, not hidden.
- **Dashboard link** is `{backend}/#/sessions/{id}`. The dashboard (Phase 7) will be served by the server at `/`. The API keeps the plain `/sessions` paths. Until Phase 7 the link goes nowhere useful.
- **Verification split:** `demo-phase-3` needs no Chrome. `e2e:extension` loads the built extension unpacked in Playwright's Chromium (not Chrome stable, not a human). The human walkthrough in Chrome stable is listed in `extension/MANUAL.md` and has not been done.

## Phase 3 follow-up: console.error race

- **Mitigation:** the content script forwards every console error to the background service worker the moment the page-context hook relays it (`chrome.runtime.sendMessage({type: 'console-error', text})`). The worker appends it to the per-session array in `chrome.storage.session`. This was already how it worked, so no error depends on the page staying alive. `Bug happened` reads the accumulated list from the worker, not from the page.
- **Fallback (new):** if the worker has recorded zero console errors when `Bug happened` is clicked, it waits up to 500ms (`CONSOLE_ERROR_GRACE_MS`, polling every 50ms) for one to arrive. The wait is outside the update queue, so an in-flight message can still be applied. The decision lives in the pure `needsConsoleErrorGrace` and is unit-tested. A session that genuinely has no console error still uploads after 500ms, with only `urlEquals` in its signature.
- **Status:** automated-verified in Chromium. Manual Chrome-stable walkthrough pending (see `extension/MANUAL.md`).

## Phase 4

- The minimizer treats `error` as reject-removal, not as a valid reproduction. See Phase 4 acceptance case 5.
- The minimizer never removes steps after `failureMarkerStep`. The failure anchor is the checkpoint, not the end of the session.
- **Event-based failure detection in runner:** `page.on('console')`, `page.on('pageerror')`, and `page.on('framenavigated')` evaluate the signature continuously and resolve immediately when all conditions match, cutting positive trials to ~0.6–0.9s. Public runner keeps `signalWaitMs = 3000` and `stepTimeoutMs = 2000`; internal minimizer trials pass `signalWaitMs = 1500` and `stepTimeoutMs = 1000` and reuse one Chromium `Browser` with a fresh `BrowserContext` per trial.
- **ddmin single-element sweep:** at single-element granularity (`n >= candidates.length`), ddmin sweeps right-to-left (preferring later removals) without restarting from the tail after every single removal, then runs a confirmation pass to guarantee 1-minimality. Previously restarting from the tail re-tested the same non-removable suffix on every shrink and exhausted the 40-trial cap.
- **Persistence & API:** added `POST /sessions/:id/minimize` (serialized with replays via `replayLock`) and `minimal_session_json` / `minimization_json` columns on `sessions`, plus a `kind: 'minimized'` run entry containing the trial log and final replay log.

## Phase 5

- **Anchor-rule note for test generation:** Minimal session may include steps after `failureMarkerStep` by design (anchor rule); the test generator replays them faithfully and they do not affect the failure assertion. (In Phase 4 our minimizer slices to `steps[0..failureMarkerStep]`, so trailing steps are not currently included; if that rule changes later, the generator already replays all `session.steps` faithfully.)
- **Overwrite policy:** `POST /sessions/:id/generate-test` writes to `demo-app/tests/ghostpatch-{sessionId}.spec.ts` and deliberately overwrites an existing file for the same session ID so the path stays deterministic for the dashboard and rerun flow.
- **No `webServer` in generated tests:** generated specs read `process.env.BASE_URL || '<appUrl>'`, call `POST /__reset` loudly before step 0, and contain no Playwright `webServer` config or GhostPatch imports/helpers.

## Phase 6

- **Phase 5 follow-up:** generated Playwright tests collect `consoleErrors` and `pageErrors` separately and assert against `[...consoleErrors, ...pageErrors]`, so uncaught `pageerror` exceptions are checked even if the app never calls `console.error`.
- **Sandbox isolation:** each patch verification copies `demo-app/` into `sandboxes/patch-<id>/` (excluding `node_modules` and test artifacts — Node resolves workspace dependencies upward from root `node_modules`), initializes an isolated `git` repo inside the sandbox for `git apply --check` / `git apply` / `git diff`, runs the sandbox server on port `3101` with `DEMO_BUG=on` and explicit `POST /__toggle-bug?set=on` before both before-patch and after-patch runs, and always stops the server before deleting the sandbox directory.
- **LLM caching:** For the demo, the LLM call is cached in SQLite (`llm_cache` keyed by `(session_id, sha256(prompt))`). Fresh sessions call the OpenAI-compatible LLM live (`temperature: 0`); the demo reruns from cache for determinism. Judge-facing screenshots use the cached result.
- **Guardrails & retry:** `validatePatchDiff` rejects any diff touching `/__toggle-bug`, `bugEnabled`, the server's `BUG_CART_THRESHOLD`/`injected` branch, or files outside `demo-app/`. On guardrail rejection, `git apply` failure, or after-patch test failure, the patcher retries once with the error/log appended to the prompt, then marks `patch-failed` / `diff-rejected` / `diff-apply-failed` honestly.

## Phase 7

- **Live LLM status (honest disclosure):** No `OPENAI_API_KEY`, `LLM_API_KEY`, or local Ollama instance is available in this environment. The diff shown in the demo is either LLM-generated (cached) or the deterministic fallback, and the verification object's `model` field distinguishes them (e.g. `gpt-4o-mini` vs `deterministic-fallback (no OPENAI_API_KEY set)`). Judges can see which was used directly on the dashboard.
- **Dashboard routing & serving:** Built with React + Vite into `web/dist/` and served directly by Fastify at `/` (zero dev server in demo/acceptance). Uses hash routing (`#/`, `#/sessions/:id`, `#/demo`) so it matches the Chrome extension's `dashboardLink` (`http://localhost:3000/#/sessions/{id}`) without conflicting with `/sessions` API endpoints.
- **Rerun pipeline speed:** `POST /sessions/:id/rerun` runs full minimization if the session has not been minimized yet (or if `forceMinimize: true` is passed, capped at 45s so the total pipeline stays under 60s). When a cached minimization already exists, rerun replays the minimal repro once to confirm reproduction, regenerates the Playwright test, and runs the full 10-step sandbox patch verification using the SQLite LLM cache (~10-15s).

## Phase 8

- **Frozen demo app:** `demo-app/` is frozen after Phase 7 commit `51599d2`. Any change invalidates the LLM cache, the generated test, and the verification record.
- **Fixed demo session ID (Option A):** `POST /demo/seed` always writes to the fixed session ID `demo-checkout-bug` (overwriting any previous record idempotently) and pre-seeds its 14-step noisy session, cached 8-step minimal repro, generated Playwright test, verification record, and `llm_cache` entry keyed by `('demo-checkout-bug', sha256(prompt))`. This guarantees `POST /sessions/demo-checkout-bug/rerun` always hits the cache deterministically in < 30s.
- **No live LLM key in sandbox (final status):** No API key or local LLM is available in this environment. The pipeline is LLM-complete and unit-tested against a mocked OpenAI-compatible client, while the seeded demo uses the deterministic fallback transparently (`model: deterministic-fallback (no OPENAI_API_KEY set)`). Setting `OPENAI_API_KEY` switches the live path on automatically.
- **Manual Chrome stable walkthrough:** Explicitly declined in this automated environment (no human Chrome-stable GUI access). The extension is verified end-to-end in Playwright Chromium (`npm run e2e:extension`); the human Chrome-stable checklist in `extension/MANUAL.md` is included as a pre-flight item in `DEMO.md`.
- **Screenshots:** `web/screenshots/` and `extension/e2e-screenshots/` are kept tracked as verification artifacts; `sandboxes/`, `web/dist/`, `extension/dist/`, `*.db`, `*.sqlite`, and `demo-app/tests/ghostpatch-*.spec.ts` are gitignored.
