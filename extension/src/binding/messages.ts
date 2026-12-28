import type { RecordedStep } from "../pure/types.js";

export type ContentMessage =
  | { type: "action"; step: RecordedStep; snapshot: string }
  | { type: "console-error"; text: string };

export type PopupMessage =
  | { type: "start"; tabId: number; tabUrl: string }
  | { type: "bug-happened"; backendUrl: string }
  | { type: "status" };

export type StartReply = { ok: true } | { ok: false; error: string };
export type BugReply = { ok: true; sessionId: string; link: string; apiLink: string } | { ok: false; error: string };
export interface StatusReply {
  recording: boolean;
  steps: number;
  consoleErrors: number;
  networkFailures: number;
}
