import { AlertCircle, LoaderCircle, RefreshCw } from "lucide-react";
import { TalosMark } from "./TalosMark.js";

export function StartupRecovery({ error, retryable, busy, onRetry }: { error: string; retryable: boolean; busy: boolean; onRetry: () => void }) {
  return <main className="application-update-screen startup-recovery-screen" aria-labelledby="startup-recovery-title">
    <section className="application-update-card">
      <TalosMark loading={busy} />
      <div className="eyebrow">CONNECTING TO TALOS</div>
      <h1 id="startup-recovery-title">{retryable ? "Waiting for Talos to reconnect" : "Your workspace couldn’t be opened"}</h1>
      <div className="error-notice startup-recovery-error" role="alert"><AlertCircle size={17} /><span>{error}</span></div>
      <p>{retryable ? "We’re checking again automatically. Your account and repository connections are kept." : "Try loading the page again. If the problem continues, your Talos administrator can check the server logs."}</p>
      <button className="button primary" disabled={busy} aria-busy={busy} onClick={onRetry}>{busy ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />} {busy ? "Connecting…" : "Try again"}</button>
      <a className="text-link startup-diagnostics-link" href="/debug">Open diagnostics</a>
    </section>
  </main>;
}
