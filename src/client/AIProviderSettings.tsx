import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Bot, CheckCircle2, LoaderCircle, LockKeyhole, Save, Trash2, Zap } from "lucide-react";
import { aiProviders } from "../shared/ai.js";
import type { AIConfigurationStatus, AIProvider } from "../shared/ai.js";
import { api } from "./api.js";

export function AIProviderSettings({ demo, onChanged }: { demo: boolean; onChanged: (status: AIConfigurationStatus) => void }) {
  const [status, setStatus] = useState<AIConfigurationStatus | null>(null);
  const [provider, setProvider] = useState<AIProvider>("openai");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState<"save" | "test" | "remove" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const apply = (next: AIConfigurationStatus) => {
    setStatus(next); setProvider(next.provider ?? "openai"); setModel(next.model); setBaseUrl(next.baseUrl); setEnabled(next.configured ? next.enabled : true); setApiKey("");
  };
  const load = useCallback(async () => {
    setError("");
    try { apply(await api<AIConfigurationStatus>("/api/settings/ai")); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load AI provider settings."); }
  }, []);
  useEffect(() => { if (!demo) void load(); }, [demo, load]);

  const effectiveBaseUrl = provider === "openai-compatible" ? baseUrl.trim().replace(/\/+$/, "") : aiProviders.find((item) => item.id === provider)!.baseUrl;
  const savedKey = Boolean(status?.apiKeyConfigured && status.provider === provider && status.baseUrl === effectiveBaseUrl);
  const canSubmit = Boolean(model.trim() && (provider !== "openai-compatible" || effectiveBaseUrl) && (provider === "openai-compatible" || apiKey.trim() || savedKey));
  const submit = async (action: "save" | "test" | "remove") => {
    setBusy(action); setError(""); setNotice("");
    try {
      const body = JSON.stringify({ provider, model, baseUrl: effectiveBaseUrl, apiKey, enabled });
      if (action === "test") {
        const result = await api<{ message: string }>("/api/settings/ai/test", { method: "POST", body });
        setNotice(result.message);
      } else {
        const next = await api<AIConfigurationStatus>("/api/settings/ai", action === "remove" ? { method: "DELETE" } : { method: "PUT", body });
        apply(next); onChanged(next);
        setNotice(action === "remove" ? "AI provider removed. The assistant will show observed GitHub facts." : next.enabled ? "AI provider saved. The workspace assistant will use this provider." : "AI provider saved and disabled. The assistant will show observed GitHub facts.");
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update AI provider settings."); }
    finally { setBusy(null); }
  };

  return <section className="panel ai-provider-settings" id="ai-provider-settings" aria-labelledby="ai-provider-title">
    <div className="panel-heading"><div><div className="eyebrow">WORKSPACE ASSISTANT</div><h3 id="ai-provider-title"><Bot size={18} /> AI provider</h3></div><span className={`ai-provider-badge ${status?.enabled ? "enabled" : ""}`}>{demo ? "Demo" : status?.configured ? status.enabled ? "Enabled" : "Disabled" : "Not configured"}</span></div>
    <p className="settings-description">Connect your own AI provider to answer questions about workflows, runs, and pull requests. These settings belong to your account and apply across your workspaces.</p>
    {demo ? <p className="ai-provider-note">Sign in with your own GitHub account to configure a provider. Demo mode does not send requests to AI services.</p> : !status ? <div className="ai-provider-loading">{error ? <><div className="error-notice" role="alert"><AlertCircle size={16} /><span>{error}</span></div><button className="button secondary" onClick={() => void load()}>Try again</button></> : <><LoaderCircle size={16} className="spin" /> Loading provider settings…</>}</div> : <form onSubmit={(event) => { event.preventDefault(); void submit("save"); }}>
      <div className="ai-provider-fields">
        <label><span className="form-label" id="ai-provider-label">Provider</span><select aria-labelledby="ai-provider-label" className="text-input" value={provider} disabled={Boolean(busy)} onChange={(event) => { setProvider(event.target.value as AIProvider); setModel(""); setBaseUrl(""); setApiKey(""); setNotice(""); setError(""); }}>{aiProviders.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
        <label><span className="form-label" id="ai-model-label">Model ID</span><input aria-labelledby="ai-model-label" aria-describedby="ai-model-note" className="text-input" value={model} disabled={Boolean(busy)} maxLength={200} placeholder="Model ID from your provider" onChange={(event) => { setModel(event.target.value); setNotice(""); }} required /><span className="field-note" id="ai-model-note">Use a model available to your provider account.</span></label>
        {provider === "openai-compatible" && <label className="ai-provider-wide"><span className="form-label" id="ai-url-label">API base URL</span><input aria-labelledby="ai-url-label" aria-describedby="ai-url-note" className="text-input" type="url" value={baseUrl} disabled={Boolean(busy)} maxLength={2048} placeholder="http://localhost:11434/v1" onChange={(event) => { setBaseUrl(event.target.value); setApiKey(""); setNotice(""); }} required /><span className="field-note" id="ai-url-note">For local Ollama: http://localhost:11434/v1. The address is reached from the Talos server.</span></label>}
        <label className="ai-provider-wide"><span className="form-label" id="ai-key-label">API key{provider === "openai-compatible" ? " (optional)" : ""}</span><input aria-labelledby="ai-key-label" aria-describedby="ai-key-note" className="text-input" type="password" autoComplete="new-password" spellCheck={false} autoCapitalize="off" value={apiKey} disabled={Boolean(busy)} maxLength={8192} onChange={(event) => { setApiKey(event.target.value); setNotice(""); }} placeholder={savedKey ? "Saved securely · leave blank to keep" : provider === "openai-compatible" ? "Optional for providers without authentication" : "Enter your provider API key"} required={provider !== "openai-compatible" && !savedKey} /><span className="field-note" id="ai-key-note"><LockKeyhole size={12} /> Keys are encrypted on the server and are never returned to the browser.</span></label>
      </div>
      <label className="ai-provider-enable"><input type="checkbox" aria-labelledby="ai-enable-label" aria-describedby="ai-enable-note" checked={enabled} disabled={Boolean(busy)} onChange={(event) => { setEnabled(event.target.checked); setNotice(""); }} /><span><strong id="ai-enable-label">Enable AI assistant</strong><small id="ai-enable-note">Questions and summaries of your selected repositories, workflows, runs, and PRs are sent to this provider. No requests are sent in demo mode.</small></span></label>
      {error && <div className="error-notice" role="alert"><AlertCircle size={16} /><span>{error}</span></div>}
      {notice && <div className="success-notice" role="status"><CheckCircle2 size={16} /><span>{notice}</span></div>}
      <div className="ai-provider-actions"><button className="button primary" type="submit" disabled={Boolean(busy) || !canSubmit}>{busy === "save" ? <LoaderCircle size={14} className="spin" /> : <Save size={14} />} Save provider</button><button className="button secondary" type="button" disabled={Boolean(busy) || !canSubmit} onClick={() => void submit("test")}>{busy === "test" ? <LoaderCircle size={14} className="spin" /> : <Zap size={14} />} Test connection</button>{status.configured && <button className="button quiet ai-provider-remove" type="button" disabled={Boolean(busy)} onClick={() => void submit("remove")}>{busy === "remove" ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />} Remove provider</button>}</div>
      <p className="ai-provider-note">Test connection sends a short request using the form’s current values. Save provider to apply your changes.</p>
    </form>}
  </section>;
}
