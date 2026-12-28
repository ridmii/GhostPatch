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
