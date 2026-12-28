export interface LlmClient {
  readonly model: string;
  proposeDiff(prompt: string): Promise<string>;
}

export interface OpenAICompatibleOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  fetchFn?: typeof fetch;
}

export class MissingLlmKeyError extends Error {
  constructor() {
    super(
      "No LLM API key configured. Set OPENAI_API_KEY (or LLM_API_KEY) in the environment " +
        "(optionally OPENAI_BASE_URL and OPENAI_MODEL).",
    );
    this.name = "MissingLlmKeyError";
  }
}

const SYSTEM_PROMPT =
  "You are a precise code-patching assistant. Return ONLY a valid unified diff. " +
  "Do not include markdown code fences, prose, or explanations.";

export function createOpenAICompatibleLlm(opts: OpenAICompatibleOptions = {}): LlmClient {
  const apiKey = opts.apiKey ?? process.env.OPENAI_API_KEY ?? process.env.LLM_API_KEY;
  const baseUrl = (opts.baseUrl ?? process.env.OPENAI_BASE_URL ?? process.env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(
    /\/+$/,
    "",
  );
  const model = opts.model ?? process.env.OPENAI_MODEL ?? process.env.LLM_MODEL ?? "gpt-4o-mini";
  const fetchFn = opts.fetchFn ?? fetch;

  return {
    model,
    async proposeDiff(prompt: string): Promise<string> {
      if (!apiKey) throw new MissingLlmKeyError();
      const res = await fetchFn(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: prompt },
          ],
        }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`LLM request failed (HTTP ${res.status}): ${body.slice(0, 500)}`);
      }
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        throw new Error("LLM returned an empty response");
      }
      return content;
    },
  };
}
