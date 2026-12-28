import type { BugReply, PopupMessage, StartReply, StatusReply } from "./messages.js";

const DEFAULT_BACKEND = "http://localhost:3000";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const send = <R>(m: PopupMessage): Promise<R> => chrome.runtime.sendMessage(m);

const backend = $<HTMLInputElement>("backend");
const recordBtn = $<HTMLButtonElement>("record");
const bugBtn = $<HTMLButtonElement>("bug");
const statusEl = $("status");
const resultEl = $("result");

async function refresh() {
  const s = await send<StatusReply>({ type: "status" });
  recordBtn.disabled = s.recording;
  bugBtn.disabled = !s.recording;
  statusEl.textContent = s.recording
    ? `Recording: ${s.steps} steps, ${s.consoleErrors} console errors, ${s.networkFailures} network failures`
    : "Not recording";
}

function showError(message: string) {
  resultEl.textContent = message;
  resultEl.className = "error";
}

recordBtn.addEventListener("click", async () => {
  resultEl.textContent = "";
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id || !tab.url) return showError("No active tab");
  const reply = await send<StartReply>({ type: "start", tabId: tab.id, tabUrl: tab.url });
  if (!reply.ok) showError(reply.error);
  await refresh();
});

bugBtn.addEventListener("click", async () => {
  await chrome.storage.local.set({ backendUrl: backend.value });
  const reply = await send<BugReply>({ type: "bug-happened", backendUrl: backend.value });
  if (!reply.ok) {
    showError(reply.error);
  } else {
    resultEl.className = "";
    resultEl.innerHTML = "";
    const a = document.createElement("a");
    a.href = reply.link;
    a.target = "_blank";
    a.textContent = `Open run ${reply.sessionId.slice(0, 8)} in the dashboard`;
    a.id = "dashboard-link";
    const api = document.createElement("a");
    api.href = reply.apiLink;
    api.target = "_blank";
    api.textContent = "session JSON";
    api.id = "api-link";
    resultEl.append(a, document.createElement("br"), api);
  }
  await refresh();
});

void chrome.storage.local.get("backendUrl").then((v) => {
  backend.value = (v.backendUrl as string | undefined) ?? DEFAULT_BACKEND;
});
void refresh();
