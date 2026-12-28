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
