import {
  CONSOLE_ERROR_GRACE_MS,
  dashboardLink,
  finishRecording,
  needsConsoleErrorGrace,
  networkFailureFrom,
  recordConsoleError,
  recordNetworkFailure,
  recordStep,
  startRecording,
} from "../pure/session.js";
import type { RecordingState } from "../pure/types.js";
import type { BugReply, ContentMessage, PopupMessage, StartReply, StatusReply } from "./messages.js";

const STATE_KEY = "recording";

const getState = async (): Promise<RecordingState | undefined> =>
  (await chrome.storage.session.get(STATE_KEY))[STATE_KEY] as RecordingState | undefined;
const setState = (state: RecordingState) => chrome.storage.session.set({ [STATE_KEY]: state });

// The service worker handles events concurrently; serialise read-modify-write so no update is lost.
let queue: Promise<unknown> = Promise.resolve();
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn);
  queue = run.catch(() => undefined);
  return run;
}

/** Apply a pure reducer to the stored state, only while recording and only for the recorded tab. */
const update = (tabId: number | undefined, reduce: (s: RecordingState) => RecordingState) =>
  enqueue(async () => {
    const state = await getState();
    if (state?.recording && state.tabId === tabId) await setState(reduce(state));
  });

async function start(tabId: number, tabUrl: string): Promise<StartReply> {
  let url: URL;
  try {
    url = new URL(tabUrl);
  } catch {
    return { ok: false, error: `Cannot record this tab (${tabUrl})` };
  }
  if (!/^https?:$/.test(url.protocol)) return { ok: false, error: `Cannot record this tab (${tabUrl})` };
  // Record from the same clean state the runner replays from.
  try {
    const res = await fetch(`${url.origin}/__reset`, { method: "POST" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    return { ok: false, error: `POST ${url.origin}/__reset failed: ${String(err)}` };
  }
  await enqueue(() => setState(startRecording({ tabId, tabUrl })));
  await chrome.tabs.reload(tabId);
  return { ok: true };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function bugHappened(backendUrl: string): Promise<BugReply> {
  // Console errors are forwarded to this worker the moment they fire. As a fallback, if none has arrived yet,
  // give an in-flight one a short grace period. This wait is outside the queue so incoming updates still apply.
  const graceEnd = Date.now() + CONSOLE_ERROR_GRACE_MS;
  for (let s = await getState(); s && needsConsoleErrorGrace(s) && Date.now() < graceEnd; s = await getState()) {
    await sleep(50);
  }
  return enqueue(async (): Promise<BugReply> => {
    const state = await getState();
    if (!state?.recording) return { ok: false, error: "Not recording" };
    const tab = await chrome.tabs.get(state.tabId);
    const base = backendUrl.replace(/\/+$/, "");
    const payload = finishRecording(state, {
      currentUrl: tab.url ?? state.appUrl,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    });
    let res: Response;
    try {
      res = await fetch(`${base}/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      return { ok: false, error: `Upload to ${base}/sessions failed: ${String(err)}` };
    }
    if (!res.ok) return { ok: false, error: `Upload rejected (HTTP ${res.status}): ${await res.text()}` };
    await setState({ ...state, recording: false });
    return {
      ok: true,
      sessionId: payload.session.id,
      link: dashboardLink(base, payload.session.id),
      apiLink: `${base}/sessions/${payload.session.id}`,
    };
  });
}

chrome.runtime.onMessage.addListener((message: ContentMessage | PopupMessage, sender, sendResponse) => {
  switch (message.type) {
    case "action":
      void update(sender.tab?.id, (s) => recordStep(s, message.step, message.snapshot));
      return false;
    case "console-error":
      void update(sender.tab?.id, (s) => recordConsoleError(s, message.text));
      return false;
    case "start":
      void start(message.tabId, message.tabUrl).then(sendResponse);
      return true;
    case "bug-happened":
      void bugHappened(message.backendUrl).then(sendResponse);
      return true;
    case "status":
      void getState().then((s): void =>
        sendResponse({
          recording: !!s?.recording,
          steps: s?.steps.length ?? 0,
          consoleErrors: s?.consoleErrors.length ?? 0,
          networkFailures: s?.networkFailures.length ?? 0,
        } satisfies StatusReply),
      );
      return true;
  }
});

// Observation-only webRequest (allowed in MV3) for network failures.
const filter = { urls: ["<all_urls>"] };
chrome.webRequest.onErrorOccurred.addListener((d) => {
  const failure = networkFailureFrom({ url: d.url, error: d.error });
  if (failure) void update(d.tabId, (s) => recordNetworkFailure(s, failure));
}, filter);
chrome.webRequest.onCompleted.addListener((d) => {
  if (d.statusCode < 400) return;
  const failure = networkFailureFrom({ url: d.url, statusCode: d.statusCode });
  if (failure) void update(d.tabId, (s) => recordNetworkFailure(s, failure));
}, filter);
