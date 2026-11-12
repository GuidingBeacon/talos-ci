import { db, decryptSecret, encryptSecret } from "./db.js";
import { HttpError } from "./errors.js";
import { aiProviders } from "../shared/ai.js";
import type { AIConfigurationStatus, AIProvider } from "../shared/ai.js";

interface AIRecord { provider: AIProvider; model: string; base_url: string; api_key_ciphertext: string | null; enabled: number; updated_at: string }
export interface AIConfiguration { provider: AIProvider; model: string; baseUrl: string; apiKey: string; enabled: boolean }

function record(owner: string): AIRecord | undefined {
  return db.prepare("SELECT provider, model, base_url, api_key_ciphertext, enabled, updated_at FROM ai_configuration WHERE owner=?").get(owner) as AIRecord | undefined;
}

export function aiConfigurationStatus(owner: string): AIConfigurationStatus {
  const saved = record(owner);
  return { configured: Boolean(saved), enabled: Boolean(saved?.enabled), provider: saved?.provider ?? null, model: saved?.model ?? "", baseUrl: saved?.base_url ?? "", apiKeyConfigured: Boolean(saved?.api_key_ciphertext), updatedAt: saved?.updated_at ?? null };
}

export function aiConfiguration(owner: string): AIConfiguration | undefined {
  const saved = record(owner);
  return saved ? { provider: saved.provider, model: saved.model, baseUrl: saved.base_url, apiKey: saved.api_key_ciphertext ? decryptSecret(saved.api_key_ciphertext) : "", enabled: Boolean(saved.enabled) } : undefined;
}

export function validateAIConfiguration(owner: string, input: unknown): AIConfiguration {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "Provide AI provider settings.");
  const fields = input as Record<string, unknown>;
  const provider = aiProviders.find((item) => item.id === fields.provider);
  if (!provider) throw new HttpError(400, "Choose a supported AI provider.");
  if (typeof fields.model !== "string" || !fields.model.trim() || fields.model.trim().length > 200 || /[\x00-\x1f\x7f]/.test(fields.model)) throw new HttpError(400, "Enter a model ID between 1 and 200 characters.");
  if (typeof fields.enabled !== "boolean") throw new HttpError(400, "Choose whether the AI assistant is enabled.");
  let baseUrl = provider.baseUrl;
  if (provider.id === "openai-compatible") {
    if (typeof fields.baseUrl !== "string" || fields.baseUrl.length > 2048) throw new HttpError(400, "Enter the provider’s API base URL, including /v1 when required.");
    try {
      const parsed = new URL(fields.baseUrl);
      const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
      if ((parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error("Invalid provider URL");
      baseUrl = parsed.toString().replace(/\/+$/, "");
    } catch { throw new HttpError(400, "Use an HTTPS API base URL, or HTTP for a local provider on localhost or 127.0.0.1. Do not include credentials, a query, or a fragment."); }
  }
  if (fields.apiKey !== undefined && (typeof fields.apiKey !== "string" || fields.apiKey.length > 8192 || /[\x00-\x1f\x7f]/.test(fields.apiKey))) throw new HttpError(400, "The API key is invalid.");
  const saved = aiConfiguration(owner);
  const sameProvider = saved?.provider === provider.id && saved.baseUrl === baseUrl;
  const apiKey = typeof fields.apiKey === "string" && fields.apiKey.trim() ? fields.apiKey.trim() : sameProvider ? saved.apiKey : "";
  if (provider.id !== "openai-compatible" && !apiKey) throw new HttpError(400, "Enter an API key for this provider. A saved key is preserved only for the same provider and endpoint.");
  return { provider: provider.id, model: fields.model.trim(), baseUrl, apiKey, enabled: fields.enabled };
}

export function saveAIConfiguration(owner: string, settings: AIConfiguration): AIConfigurationStatus {
  db.prepare("INSERT INTO ai_configuration(owner, provider, model, base_url, api_key_ciphertext, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner) DO UPDATE SET provider=excluded.provider, model=excluded.model, base_url=excluded.base_url, api_key_ciphertext=excluded.api_key_ciphertext, enabled=excluded.enabled, updated_at=excluded.updated_at")
    .run(owner, settings.provider, settings.model, settings.baseUrl, settings.apiKey ? encryptSecret(settings.apiKey) : null, settings.enabled ? 1 : 0, new Date().toISOString());
  return aiConfigurationStatus(owner);
}

export async function generateAI(settings: AIConfiguration, instructions: string, prompt: string, test = false): Promise<string> {
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;
  let path: string;
  let body: Record<string, unknown>;
  const outputLimit = test ? 256 : 2048;
  if (settings.provider === "openai") {
    path = "/responses";
    body = { model: settings.model, instructions, input: prompt, max_output_tokens: outputLimit, store: false };
  } else if (settings.provider === "anthropic") {
    path = "/messages";
    headers["anthropic-version"] = "2026-10-21";
    body = { model: settings.model, system: instructions, messages: [{ role: "user", content: prompt }], max_tokens: outputLimit };
  } else {
    path = "/chat/completions";
    body = { model: settings.model, messages: [{ role: "system", content: instructions }, { role: "user", content: prompt }], max_tokens: outputLimit, stream: false };
  }
  let response: Response;
  try {
    response = await fetch(settings.baseUrl + path, { method: "POST", headers, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(test ? 15_000 : 45_000) });
  } catch { throw new HttpError(502, "Could not reach the AI provider, or the request timed out. Check its API base URL and try again.", "AI_PROVIDER_UNAVAILABLE"); }
  // Provider error bodies may echo submitted credentials. Return actionable errors
  // without forwarding or logging the provider's raw response.
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new HttpError(400, "The AI provider rejected access. Check the API key and model permissions.", "AI_PROVIDER_AUTH_FAILED");
    if (response.status === 429) throw new HttpError(429, "The AI provider’s rate limit or quota was reached. Check your provider account or try again later.", "AI_PROVIDER_RATE_LIMIT");
    throw new HttpError(502, `The AI provider rejected the request (HTTP ${response.status}). Check the model ID and provider settings.`, "AI_PROVIDER_REQUEST_FAILED");
  }
  const value: unknown = await response.json().catch(() => null);
  const payload = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const schemaValid = !payload.error && payload.status !== "failed" && (settings.provider === "openai"
    ? Array.isArray(payload.output) && ["completed", "incomplete"].includes(String(payload.status))
    : settings.provider === "anthropic" ? Array.isArray(payload.content) && payload.type === "message"
    : Array.isArray(payload.choices) && payload.choices.length > 0);
  if (!schemaValid) throw new HttpError(502, "The provider returned an unexpected response. Check the API base URL and model compatibility.", "AI_PROVIDER_INVALID_RESPONSE");
  if (test) return "Connection successful.";
  let answer = "";
  if (settings.provider === "openai") {
    const output = payload.output as { type?: string; content?: { type?: string; text?: string }[] }[];
    answer = output.filter((item) => item?.type === "message" && Array.isArray(item.content)).flatMap((item) => item.content ?? []).filter((item) => item?.type === "output_text" && typeof item.text === "string").map((item) => item.text).join("\n");
  } else if (settings.provider === "anthropic") {
    answer = (payload.content as { type?: string; text?: string }[]).filter((item) => item?.type === "text" && typeof item.text === "string").map((item) => item.text).join("\n");
  } else {
    const choices = payload.choices as { message?: { content?: unknown } }[] | undefined;
    const content = choices?.[0]?.message?.content;
    answer = typeof content === "string" ? content : "";
  }
  if (!answer.trim()) throw new HttpError(502, "The provider returned no answer. Check that this model supports text responses and try again.", "AI_PROVIDER_EMPTY_RESPONSE");
  return (settings.apiKey ? answer.replaceAll(settings.apiKey, "[redacted]") : answer).slice(0, 16000);
}
