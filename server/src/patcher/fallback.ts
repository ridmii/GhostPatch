import type { LlmClient } from "./llm.js";

/**
 * Demo-insurance fallback diff used ONLY when no OPENAI_API_KEY / LLM_API_KEY is configured.
 * Surfaced honestly via `model: "deterministic-fallback (no OPENAI_API_KEY set)"`.
 */
export const DEMO_FALLBACK_DIFF = [
  "--- a/demo-app/public/app.js",
  "+++ b/demo-app/public/app.js",
  "@@ -55,6 +55,7 @@",
  "     if (!res.ok) throw new Error(res.data.error);",
  "     const order = res.data;",
  "     const confirmation = $(\"#confirmation\");",
  "-    confirmation.textContent = `Order ${order.orderId} placed. Total: ${money(order.summary.total)}`;",
  "+    const totalText = order.summary ? ` Total: ${money(order.summary.total)}` : \"\";",
  "+    confirmation.textContent = `Order ${order.orderId} placed.${totalText}`;",
  "     confirmation.classList.remove(\"hidden\");",
  "     renderCart({ lines: [], count: 0 });",
  "",
].join("\n");

export function createFallbackLlm(): LlmClient {
  return {
    model: "deterministic-fallback (no OPENAI_API_KEY set)",
    async proposeDiff() {
      return DEMO_FALLBACK_DIFF;
    },
  };
}
