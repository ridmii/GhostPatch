/** Selector picking. Pure: duck-typed DOM only, no `instanceof Element`, no chrome.* APIs. */

const q = (s: string) => JSON.stringify(s);
const ROLE_CANDIDATES = 'button, a[href], [role], input[type="button"], input[type="submit"], input[type="reset"]';

const isUnique = (doc: Document, selector: string): boolean => {
  try {
    return doc.querySelectorAll(selector).length === 1;
  } catch {
    return false;
  }
};

export function roleOf(el: Element): string | null {
  const explicit = el.getAttribute("role");
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === "button") return "button";
  if (tag === "a" && el.hasAttribute("href")) return "link";
  if (tag === "input") {
    const type = (el.getAttribute("type") ?? "").toLowerCase();
    if (type === "button" || type === "submit" || type === "reset") return "button";
  }
  return null;
}

export function accessibleNameOf(el: Element): string {
  const aria = el.getAttribute("aria-label");
  if (aria) return aria.trim();
  if (el.tagName.toLowerCase() === "input") return (el.getAttribute("value") ?? "").trim();
  return (el.textContent ?? "").replace(/\s+/g, " ").trim();
}

export function cssPath(el: Element): string {
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node.parentElement && node.tagName.toLowerCase() !== "body") {
    const current: Element = node;
    const siblings = Array.from(current.parentElement!.children).filter((c) => c.tagName === current.tagName);
    parts.unshift(`${current.tagName.toLowerCase()}:nth-of-type(${siblings.indexOf(current) + 1})`);
    node = current.parentElement;
  }
  return ["body", ...parts].join(" > ");
}

/** Priority: data-testid, id, name, role + accessible name, CSS path. A candidate is used only if it is unique in the document. */
export function pickSelector(el: Element): string {
  const doc = el.ownerDocument;

  const testId = el.getAttribute("data-testid");
  if (testId) {
    const sel = `[data-testid=${q(testId)}]`;
    if (isUnique(doc, sel)) return sel;
  }

  const id = el.getAttribute("id");
  if (id) {
    const sel = /^[A-Za-z_][\w-]*$/.test(id) ? `#${id}` : `[id=${q(id)}]`;
    if (isUnique(doc, sel)) return sel;
  }

  const name = el.getAttribute("name");
  if (name) {
    const sel = `[name=${q(name)}]`;
    if (isUnique(doc, sel)) return sel;
  }

  const role = roleOf(el);
  const accName = accessibleNameOf(el);
  if (role && accName) {
    const twins = Array.from(doc.querySelectorAll(ROLE_CANDIDATES)).filter(
      (c) => roleOf(c) === role && accessibleNameOf(c) === accName,
    );
    if (twins.length === 1) return `role=${role}[name=${q(accName)}]`;
  }

  return cssPath(el);
}
