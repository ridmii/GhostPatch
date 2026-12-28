# Extension design: pure layer vs binding layer

The rule: **if it can be written without `chrome.*` or live page events, it lives in `src/pure/` and has unit tests.** The binding layer in `src/binding/` only wires browser events and APIs to the pure functions. It contains no decisions.

Pure code uses only duck-typed DOM (`tagName`, `getAttribute`, `closest`, `ownerDocument.querySelectorAll`, ...). It never uses `instanceof Element`, so tests run it against jsdom.

## Pure layer (`src/pure/`, tested in Node)

| Function | Signature | Purpose |
|---|---|---|
| `pickSelector` | `(el: Element) => string` | First unique match of: `data-testid`, `id`, `name`, `role=<role>[name="..."]`, CSS path. Returns a Playwright selector string. |
| `resolveClickTarget` | `(el: Element) => Element` | Climb from the clicked node to the nearest interactive ancestor (so a click on a `<span>` inside a button records the button). |
| `serializeAction` | `(raw: RawAction) => RecordedStep \| null` | Turn a DOM event (`click`, `input`, `keydown`) into a step. Returns `null` for noise: clicks into text fields, unsupported keys, Enter on buttons. |
| `formatConsoleArgs` | `(args: unknown[]) => string` | Render `console.error` arguments as text. Errors become `Name: message` with no stack. |
| `formatWindowError` | `(error: unknown, message?: string) => string` | Same for `window.onerror` and unhandled rejections. |
| `deriveFailureSignature` | `(consoleErrors: string[], currentUrl: string) => FailureSignature` | `consoleErrorMatches` = distinct first lines of the errors seen. `urlEquals` = current URL path. |
| `networkFailureFrom` | `(d: {url; statusCode?; error?}) => NetworkFailure \| null` | Turn a webRequest event into `{url, status}`. Drops noise: aborted requests, favicon, extension URLs. Status is 0 for network-level errors. |
| `startRecording` | `({tabId, tabUrl}) => RecordingState` | New state. `appUrl` = tab origin. The first step is `navigate` to the tab's path. |
| `recordStep` | `(state, step, snapshot) => RecordingState` | Append a step with its DOM snapshot. Consecutive `type` steps on the same selector collapse into one with the latest text. |
| `recordConsoleError` / `recordNetworkFailure` | `(state, x) => RecordingState` | Accumulate session-wide errors. |
| `buildSession` | `(input) => Session` | Assemble the lean `Session`. Assigns step ids `s0..sN`. `failureMarkerStep` = last step index. |
| `finishRecording` | `(state, {currentUrl, id, createdAt}) => UploadPayload` | "Bug happened" logic: derive the signature, build the session, return `{session, snapshots}`. |
| `dashboardLink` | `(backendUrl, sessionId) => string` | Link shown in the popup after upload. |

`UploadPayload = { session: Session; snapshots: string[] }`. `snapshots[i]` is the DOM snapshot for step `i`. The `Session` stays lean and carries no HTML. The server stores snapshots in a separate table keyed by `(sessionId, stepIndex)`.

## Binding layer (`src/binding/`, thin, verified by inspection and the e2e script)

| File | World | Job |
|---|---|---|
| `hook.ts` | page (`world: "MAIN"`) | Patch `console.error`; listen for `error` and `unhandledrejection`; `postMessage` the text out via `formatConsoleArgs` / `formatWindowError`. |
| `content.ts` | isolated | Capture-phase `click`, `input` and `keydown` listeners. Call `serializeAction`, add `outerHTML`, `sendMessage` to the background. Relay hook messages. |
| `background.ts` | service worker | Holds `RecordingState` in `chrome.storage.session`. Applies pure reducers to messages, one at a time through a queue. Listens to `webRequest`. Handles start and "Bug happened". Uploads to `POST /sessions`. |
| `popup.ts` | popup | Record and "Bug happened" buttons, backend URL input, status and links. Sends messages to the background and renders replies. |

State lives in the service worker and not in content scripts, because the page navigates (checkout redirects to `/error`) and would destroy any in-page buffer.
