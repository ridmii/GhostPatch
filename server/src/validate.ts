import type { Session, StepType } from "./types.js";

const STEP_TYPES: StepType[] = ["navigate", "click", "type", "keypress"];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** Returns a list of problems; empty means the upload is a valid session plus aligned snapshots. */
export function validateUpload(body: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(body)) return ["body must be a JSON object { session, snapshots }"];
  const { session, snapshots } = body;
  if (!isObj(session)) return ["session must be an object"];

  for (const key of ["id", "createdAt", "appUrl"]) if (!isStr(session[key])) errors.push(`session.${key} must be a non-empty string`);
  const steps = session.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    errors.push("session.steps must be a non-empty array");
  } else {
    steps.forEach((s, i) => {
      if (!isObj(s) || !isStr(s.id) || !STEP_TYPES.includes(s.type as StepType)) {
        errors.push(`steps[${i}] needs an id and a type of ${STEP_TYPES.join("|")}`);
        return;
      }
      if (s.type === "navigate" && !isStr(s.url)) errors.push(`steps[${i}] (navigate) needs url`);
      if (s.type !== "navigate" && !isStr(s.selector) && !(s.type === "keypress")) errors.push(`steps[${i}] (${s.type}) needs selector`);
      if ((s.type === "type" || s.type === "keypress") && typeof s.text !== "string") errors.push(`steps[${i}] (${s.type}) needs text`);
    });
    const marker = session.failureMarkerStep;
    if (!Number.isInteger(marker) || (marker as number) < 0 || (marker as number) >= steps.length) {
      errors.push("session.failureMarkerStep must be a valid step index");
    }
  }

  const sig = session.failureSignature;
  if (!isObj(sig)) {
    errors.push("session.failureSignature must be an object");
  } else if (!(Array.isArray(sig.consoleErrorMatches) && sig.consoleErrorMatches.length) && !isStr(sig.urlEquals) && !isStr(sig.selectorPresent) && !isStr(sig.selectorAbsent)) {
    errors.push("session.failureSignature must contain at least one condition");
  }
  if (!Array.isArray(session.consoleErrors)) errors.push("session.consoleErrors must be an array");
  if (!Array.isArray(session.networkFailures)) errors.push("session.networkFailures must be an array");

  if (!Array.isArray(snapshots) || !snapshots.every((s) => typeof s === "string")) {
    errors.push("snapshots must be an array of strings");
  } else if (Array.isArray(steps) && snapshots.length !== steps.length) {
    errors.push(`snapshots has ${snapshots.length} entries but session has ${steps.length} steps`);
  }
  return errors;
}

export const asSession = (body: unknown): Session => (body as { session: Session }).session;
