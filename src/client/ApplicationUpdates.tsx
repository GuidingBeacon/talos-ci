import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AlertCircle, ArrowRight, Check, CheckCircle2, LoaderCircle, RefreshCw, X } from "lucide-react";
import { applicationBuildId, isApplicationVersion } from "../shared/application.js";
import type { ApplicationVersion } from "../shared/application.js";
import { TalosMark } from "./TalosMark.js";

type Phase = "idle" | "updating" | "restoring" | "reload-failed";
function updateTarget(): string | null {
  const value = new URL(window.location.href).searchParams.get("updated");
  return value && value.length <= 200 ? value : null;
}

export function ApplicationUpdates({ children }: { children: (onReady: () => void, onLeaving: (active: boolean) => void) => ReactNode }) {
  const [restoredBuild] = useState(updateTarget);
  const [phase, setPhase] = useState<Phase>(restoredBuild ? "restoring" : "idle");
  const [unavailable, setUnavailable] = useState(false);
  const [slow, setSlow] = useState(false);
  const [pageReady, setPageReady] = useState(false);
  const [serverReady, setServerReady] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const leavingPage = useRef(false);
  const onLeaving = useCallback((active: boolean) => { leavingPage.current = active; setLeaving(active); }, []);
  const retry = useRef(() => {});
  const latestVersion = useRef<ApplicationVersion | null>(null);
  const onReady = useCallback(() => setPageReady(true), []);
  const reloadHome = (buildId: string) => window.location.replace(`/?updated=${encodeURIComponent(buildId)}`);

  useEffect(() => {
    let disposed = false, checking = false, updating = false, navigating = false;
    let baseline: ApplicationVersion | undefined;
    let candidate = "", confirmations = 0, changedAt = 0;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    const schedule = (delay: number) => { clearTimeout(timer); if (!disposed) timer = setTimeout(() => void check(), delay); };
    const begin = () => {
      if (disposed || navigating || leavingPage.current) return;
      updating = true; changedAt = Date.now(); confirmations = 0; candidate = "";
      setPhase("updating"); setCompleted(false); setSlow(false);
      schedule(750);
    };
    const check = async () => {
      if (disposed || checking || navigating || leavingPage.current) return;
      checking = true;
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), 5000);
      try {
        const response = await fetch("/hello", { cache: "no-store", signal: controller.signal });
        if (disposed || leavingPage.current) return;
        // An older server may not have this endpoint yet. Keep the current app usable.
        if (response.status === 404 && !restoredBuild && !updating) { setUnavailable(false); return; }
        if (!response.ok) throw new Error("Server unavailable");
        const version: unknown = await response.json();
        if (!isApplicationVersion(version)) throw new Error("Version unavailable");
        if (disposed || leavingPage.current) return;
        latestVersion.current = version;
        setUnavailable(false);
        // A stale HTML/JS response must not cause an automatic reload loop.
        if (!baseline && restoredBuild && restoredBuild !== applicationBuildId && version.buildId !== applicationBuildId) { setPhase("reload-failed"); navigating = true; return; }
        const changed = applicationBuildId === "development"
          ? Boolean(baseline && baseline.instanceId !== version.instanceId)
          : version.buildId !== applicationBuildId;
        if (changed && !updating) begin();
        if (!updating) { baseline = version; setServerReady(true); return; }
        const key = `${version.buildId}:${version.instanceId}`;
        confirmations = candidate === key ? confirmations + 1 : 1;
        candidate = key;
        if (confirmations >= 2 && Date.now() - changedAt >= 1500) {
          navigating = true;
          reloadHome(version.buildId);
        }
      } catch {
        if (!disposed) { setUnavailable(true); confirmations = 0; }
      } finally {
        clearTimeout(timeout); checking = false;
        if (!disposed && !navigating) {
          if (updating && Date.now() - changedAt > 30_000) setSlow(true);
          schedule(updating ? 1000 : 10_000);
        }
      }
    };
    retry.current = () => void check();
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    const beforeFullReload = () => {
      if (leavingPage.current) return;
      // Vite reloads immediately for configuration changes. Carry the update
      // state into the new page and ensure that page is Overview.
      begin();
      window.history.replaceState(null, "", `/?updated=${encodeURIComponent(applicationBuildId)}`);
    };
    if (import.meta.hot) {
      import.meta.hot.on("talos:updating", begin);
      import.meta.hot.on("vite:beforeFullReload", beforeFullReload);
    }
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    void check();
    return () => {
      disposed = true; clearTimeout(timer); controller?.abort();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      if (import.meta.hot) {
        import.meta.hot.off("talos:updating", begin);
        import.meta.hot.off("vite:beforeFullReload", beforeFullReload);
      }
    };
  }, [restoredBuild]);

  useEffect(() => {
    if (phase !== "restoring" || !pageReady || !serverReady) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("updated");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    setPhase("idle"); setCompleted(true);
  }, [phase, pageReady, serverReady]);

  const blocked = !leaving && (phase === "updating" || phase === "reload-failed");
  return <>
    {!blocked && <div className="application-content" inert={!leaving && phase === "restoring"} aria-hidden={!leaving && phase === "restoring" || undefined}>{children(onReady, onLeaving)}</div>}
    {!leaving && phase !== "idle" && <main className="application-update-screen" aria-labelledby="application-update-title" aria-busy={phase !== "reload-failed"}>
      <section className="application-update-card">
        <TalosMark loading={phase !== "reload-failed"} />
        <div className="eyebrow">APPLICATION UPDATE</div>
        <h1 id="application-update-title">{phase === "reload-failed" ? "The update needs another reload" : phase === "restoring" ? "Opening the updated Overview" : "Talos is updating"}</h1>
        <p role="status">{phase === "reload-failed" ? "The browser received an older copy of the app. Reload Overview to get the current version." : unavailable ? "Waiting for Talos to reconnect. You’ll return to Overview when it’s ready." : phase === "restoring" ? "We’re loading Overview first. The rest of your workspace will be available when it’s ready." : "We’ll return you to Overview as soon as the update is ready."}</p>
        <ol className="application-update-steps" aria-label="Update progress">
          <li className={phase === "restoring" ? "done" : "active"}>{phase === "restoring" ? <Check size={15} /> : phase === "reload-failed" ? <AlertCircle size={15} /> : <LoaderCircle size={15} className="spin" />}<span>Update application</span></li>
          <li className={phase === "restoring" ? "active" : ""}>{phase === "restoring" ? <LoaderCircle size={15} className="spin" /> : <span className="application-step-dot" />}<span>Load Overview</span></li>
          <li><span className="application-step-dot" /><span>Open workspace navigation</span></li>
        </ol>
        {phase === "reload-failed" ? <button className="button primary" onClick={() => reloadHome(latestVersion.current?.buildId ?? applicationBuildId)}>Reload Overview <ArrowRight size={15} /></button> : (unavailable || slow) && <div className="application-update-retry"><p>{slow ? "This is taking longer than usual. We’re still checking for the update." : "Your account and repository connections are kept."}</p><button className="button secondary" onClick={() => retry.current()}><RefreshCw size={14} /> Check again</button></div>}
      </section>
    </main>}
    {!leaving && phase === "idle" && (unavailable || completed) && <div className={`application-update-notice ${unavailable ? "reconnecting" : ""}`} role="status">
      {unavailable ? <AlertCircle size={18} /> : <CheckCircle2 size={18} />}
      <div><strong>{unavailable ? "Connection interrupted" : "Talos is up to date"}</strong><p>{unavailable ? "Reconnecting to Talos. Your current page is still available." : "The application has been updated. You’re back on the home page."}</p></div>
      {unavailable ? <button className="icon-button" aria-label="Retry connection" onClick={() => retry.current()}><RefreshCw size={16} /></button> : <button className="icon-button" aria-label="Dismiss update notification" onClick={() => setCompleted(false)}><X size={16} /></button>}
    </div>}
  </>;
}
