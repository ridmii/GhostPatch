# Manual Chrome walkthrough

Everything below the line "Automated coverage" is already verified by scripts. This checklist covers what scripts cannot: **your own Chrome (stable) with a human at the keyboard**. It has **not** been run by a human yet.

## Setup

```powershell
npm install
npm run build:extension      # writes extension/dist
npm run demo-app             # terminal 1: http://localhost:3100  (bug ON by default)
npm run server               # terminal 2: http://localhost:3000, SQLite file ghostpatch.sqlite
```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, choose `extension/dist`. Expect: no errors on the extension card. Open the service worker's "Inspect views" and check that its console is clean.
2. Open http://localhost:3100/ in a tab. Leave the app logged out.

## Walkthrough

1. Click the GhostPatch toolbar icon. Backend URL should read `http://localhost:3000`. Click **Record this tab**. The tab reloads and the popup status reads "Recording: 1 steps...".
2. In the app: log in (`demo` / `demo`), add 3 items, click **Checkout**. The page goes to `/error` and the console shows the `TypeError` (reading 'total').
3. Click the toolbar icon, then **Bug happened**. Expect a link "Open run ... in the dashboard" and a "session JSON" link.
4. Open the "session JSON" link. Check:
   - 8 steps: navigate `/`, type username, type password, click login, three `add-*` clicks, click checkout.
   - `failureMarkerStep` is 7.
   - `failureSignature` is `{ consoleErrorMatches: ["TypeError: Cannot read properties of undefined (reading 'total')"], urlEquals: "/error" }`.
   - `networkFailures` contains the 500 on `/error`.
5. Check storage: `GET http://localhost:3000/sessions` lists the session, and `GET http://localhost:3000/sessions/<id>/snapshots/7` returns the checkout-page HTML.
6. Replay it: `Invoke-RestMethod -Method Post http://localhost:3000/sessions/<id>/replay -ContentType application/json -Body '{}'`. Expect `status: fail`, `failureDetected: true`, `stepsExecuted: 8`.

The "dashboard" link points at `http://localhost:3000/#/sessions/<id>`. The dashboard does not exist until Phase 7, so that URL currently serves nothing useful.

## Known edge to watch

The checkout handler calls `console.error(err)` and navigates in the same tick. The console error is relayed to the content script by `postMessage` just before the page unloads. In the automated Chromium run it always arrived. If a real Chrome run ever shows an empty `consoleErrors`, that race is the first suspect.

## Automated coverage (already verified)

- `npm run demo-phase-3`: the pure layer's unit tests, synthetic events to a session identical to the fixture, then `POST /sessions` and the runner.
- `npm run e2e:extension`: loads `extension/dist` unpacked in Playwright's Chromium, drives the real popup and a real page, then checks storage and the replay. It writes screenshots to `extension/e2e-screenshots/`.
