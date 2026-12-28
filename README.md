# GhostPatch

**GhostPatch turns a recorded browser bug session into a minimal automated Playwright repro and a sandbox-verified candidate patch.** Unlike a session replay or log viewer, its deliverable is a standalone failing test plus a minimal diff proven to flip the test from fail to pass without breaking existing tests.

## Pipeline

```text
Chrome Extension          Fastify + SQLite Backend                         React Dashboard
  Record clicks/types ──► POST /sessions
  "Bug happened"      ──► Runner (fresh Chromium + /__reset)
                      ──► Minimizer (ddmin, error-rejecting, 14 → 8 steps)
                      ──► Test Generator (standalone Playwright .spec.ts)  ──► http://localhost:3000/
                      ──► Patcher (LLM + guardrails + isolated sandbox)        Runs / Detail / Demo
                          before=FAIL ✓  after=PASS ✓  other tests=PASS ✓
```

## Quickstart

Prerequisites: Node.js 22+, Git, and Playwright Chromium (`npx playwright install chromium`).

```bash
npm install
npx playwright install chromium
npm run demo
```

Then open:
- **Dashboard (seeded demo session):** `http://localhost:3000/#/sessions/demo-checkout-bug`
- **Runs list:** `http://localhost:3000/`
- **Demo shop (bug ON):** `http://localhost:3100/`

Press `Ctrl-C` to stop both servers cleanly (or run `npm run demo:stop` to clear ports `3000`, `3100`, and `3101`).

To enable live LLM patch proposals instead of the deterministic fallback, set an OpenAI-compatible key before starting:

```bash
OPENAI_API_KEY=sk-... npm run demo
# Optional: OPENAI_BASE_URL=https://api.openai.com/v1  OPENAI_MODEL=gpt-4o-mini
```

## Architecture

```text
extension/          Chrome MV3 recorder (pure logic layer + thin Chrome binding layer)
server/             Fastify API + SQLite store (sessions, snapshots, runs, patches, llm_cache)
  src/runner/       Playwright headless replay + event-based failure signature detector
  src/minimizer/    Delta debugging (ddmin) with anchor rule, error rejection, and budget caps
  src/testgen/      Pure minimal-session -> standalone Playwright .spec.ts generator
  src/patcher/      OpenAI-compatible LLM client, diff guardrails, isolated sandbox verifier
web/                React + Vite dashboard (built to web/dist and served by server at /)
demo-app/           Frozen Express + static HTML shop with injectable checkout bug
scripts/            One-command demo launcher and phase acceptance scripts (demo-phase-1..8)
```

## How It Works

- **Extension (`extension/`)**: Splits pure, jsdom-tested logic (`pickSelector`, `serializeAction`, `deriveFailureSignature`, `buildSession`) from a thin MV3 binding layer. A `world: "MAIN"` hook captures `console.error` / `window.onerror` and relays them immediately to the background service worker; clicking **Bug happened** uploads the lean session plus per-step DOM snapshots to `POST /sessions`.
- **Runner (`server/src/runner/`)**: Opens a fresh Chromium `BrowserContext` per replay, calls `POST /__reset` on the demo app, replays semantic steps, and evaluates the failure signature (`consoleErrorMatches` AND `urlEquals`) continuously via `console`, `pageerror`, and `framenavigated` events. Never launches the app itself; throws `AppUnreachableError` if the app is down.
- **Minimizer (`server/src/minimizer/`)**: Runs deterministic delta debugging (`ddmin`) over `steps[0..failureMarkerStep]` reusing one Chromium browser with fresh contexts. Only `status === "fail" && failureDetected === true` accepts a removal; `error` trials (missing selectors, timeouts) are rejected and logged. Bounded at 40 trials / 90s with right-to-left tie-breaking.
- **Test Generator (`server/src/testgen/`)**: Pure function emitting a plain, standalone `demo-app/tests/ghostpatch-{sessionId}.spec.ts` with env-derived `BASE_URL`, loud `/__reset` check, readable step comments, and literal assertions checking both `consoleErrors` and `pageErrors`. Contains no GhostPatch imports, helpers, or `webServer` config.
- **Patcher (`server/src/patcher/`)**: Copies `demo-app/` into an isolated `sandboxes/patch-<id>/` with its own git repo, boots it on port `3101` with `/__toggle-bug?set=on`, verifies the generated test **fails** before patching (halting loudly if it passes), validates the proposed diff against guardrails (blocking toggle/server-branch cheats), applies with `git apply --check --recount`, restarts with bug ON, verifies the test **passes**, runs existing tests (`login.spec.ts`, `small-checkout.spec.ts`) to catch regressions, retries once on failure, caches responses in SQLite by `(session_id, sha256(prompt))`, and cleans up completely.
- **Dashboard (`web/`)**: Production React bundle served directly by Fastify at `/` using hash routing (`#/`, `#/sessions/:id`, `#/demo`). Shows the full pipeline in one scroll—original steps, minimal repro with ddmin trial log, syntax-highlighted Playwright test, colorized unified diff, verification badges, and a **Rerun pipeline** button (~12s from cache).

## Honest Scope & Verification Status

- **LLM vs. Fallback:** The OpenAI-compatible LLM client, prompt builder, guardrails, retry loop, and SQLite cache are implemented and unit-tested against a mocked `fetch` client. Because no API key was provisioned in this environment, the seeded demo run uses `deterministic-fallback (no OPENAI_API_KEY set)` and displays that exact string in the dashboard's `model:` badge. Setting `OPENAI_API_KEY` (or `LLM_API_KEY`) enables live LLM calls automatically.
- **Chrome Extension:** Verified end-to-end with 30 unit tests (`npm run test:extension`) and an unpacked Chromium Playwright run (`npm run e2e:extension`). A human Chrome-stable walkthrough is **pending** and documented as a pre-flight checklist in [extension/MANUAL.md](extension/MANUAL.md) and [DEMO.md](DEMO.md).
- **Demo App:** `demo-app/` is frozen after Phase 7 (`51599d2`) to preserve prompt hashes, generated tests, and cached verification records.

## Development & Acceptance Scripts

| Command | Purpose |
|---|---|
| `npm run demo` | Build `web/dist`, start demo app (3100) + server (3000), seed `demo-checkout-bug` |
| `npm run demo:stop` | Kill any processes listening on ports 3000, 3100, 3101 |
| `npm run demo-app` | Start only the demo shop on `http://localhost:3100` |
| `npm run server` | Start only the GhostPatch API + dashboard on `http://localhost:3000` |
| `npm run build:web` | Build the React dashboard into `web/dist/` |
| `npm run build:extension` | Bundle the Chrome MV3 extension into `extension/dist/` |
| `npm run test:extension` | Run extension pure-layer unit tests (30 tests) |
| `npm run test:server` | Run server minimizer, testgen, and patcher unit tests (18 tests) |
| `npm run e2e:extension` | Load `extension/dist` unpacked in Playwright Chromium and record/replay live |
| `npm run demo-phase-1` … `demo-phase-8` | Runnable acceptance scripts proving each phase's criteria |

## Known Limitations

- Single-user, local-only MVP (no auth, multi-tenancy, secrets redaction, or GitHub PR creation).
- Scoped to the controlled `demo-app/` (no iframes, file uploads, native dialogs, or arbitrary third-party sites).
- Live LLM patch quality has not been benchmarked against a live API key in this environment (fallback acts as demo insurance).
- Manual Chrome-stable extension check has not been run by a human yet (see [extension/MANUAL.md](extension/MANUAL.md)).

See [DECISIONS.md](DECISIONS.md) for all architecture trade-offs and deviations from the original brief, and [DEMO.md](DEMO.md) for the timed 3-minute presenter walkthrough.
