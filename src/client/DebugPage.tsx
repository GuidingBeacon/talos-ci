import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AlertCircle, ArrowLeft, ChevronRight, Download, LockKeyhole, Pause, Play, RefreshCw, Search, ShieldCheck } from "lucide-react";
import { browserLog, browserLogSnapshot, subscribeBrowserLogs } from "./browser-logging.js";
import { logLevels, redactLogDetails, redactLogText, registerLogSecret } from "../shared/debug.js";
import type { LogEntry, LogSnapshot } from "../shared/debug.js";
import { applicationVersion } from "../shared/application.js";
import { TalosMark } from "./TalosMark.js";
import { ThemeSwitcher, useTheme } from "./theme.js";

function mergeEntries(current: LogEntry[], next: LogEntry[]): LogEntry[] {
  const merged = new Map(current.map((entry) => [entry.id, entry]));
  for (const entry of next) merged.set(entry.id, entry);
  return [...merged.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id)).slice(-5000);
}

export function DebugPage() {
  const theme = useTheme();
  const [access, setAccess] = useState<"checking" | "locked" | "open">("checking");
  const [token, setToken] = useState("");
  const [draft, setDraft] = useState("");
  const [serverEntries, setServerEntries] = useState<LogEntry[]>([]);
  const liveBrowser = useSyncExternalStore(subscribeBrowserLogs, browserLogSnapshot);
  const [browserEntries, setBrowserEntries] = useState(liveBrowser);
  const [paused, setPaused] = useState(false);
  const [follow, setFollow] = useState(true);
  const [level, setLevel] = useState("all"), [source, setSource] = useState("all"), [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [lastRead, setLastRead] = useState<string | null>(null);
  const [version, setVersion] = useState("");
  const [available, setAvailable] = useState(0);
  const [storage, setStorage] = useState({ persistent: true, error: false });
  const [limit, setLimit] = useState(1000), [refresh, setRefresh] = useState(0);
  const cursor = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = "Application logs · Talos";
    const controller = new AbortController();
    let ready = false, checking = false;
    const checkAccess = async () => {
      if (ready || checking || controller.signal.aborted || document.visibilityState !== "visible") return;
      checking = true;
      try {
        const response = await fetch("/api/debug/access", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Could not check debug access. Retrying automatically; this tab’s browser logs are still available.");
        const status = await response.json() as { localAccess: boolean };
        if (!controller.signal.aborted) { ready = true; setAccess((current) => current === "open" ? current : status.localAccess ? "open" : "locked"); setError(""); }
      } catch (reason) { if (!controller.signal.aborted) { setAccess("locked"); setError(reason instanceof Error ? reason.message : "Could not check debug access."); } }
      finally { checking = false; }
    };
    void checkAccess();
    const timer = setInterval(() => void checkAccess(), 3000);
    const onUpdate = () => browserLog("info", "client-update", "Application update detected; debug remains open to follow the logs. Refresh this page to load the updated debug interface.");
    if (import.meta.hot) import.meta.hot.on("talos:updating", onUpdate);
    return () => { controller.abort(); clearInterval(timer); if (import.meta.hot) import.meta.hot.off("talos:updating", onUpdate); };
  }, []);

  useEffect(() => { if (!paused) setBrowserEntries(liveBrowser); }, [liveBrowser, paused]);
  useEffect(() => {
    if (access !== "open" || paused) return;
    const controller = new AbortController();
    let pending = false, reported = false;
    const load = async () => {
      if (pending || document.visibilityState !== "visible") return;
      pending = true; setBusy(true);
      try {
        const query = new URLSearchParams({ limit: String(limit), ...(cursor.current ? { after: cursor.current } : {}) });
        const response = await fetch(`/api/debug/logs?${query}`, { cache: "no-store", signal: controller.signal, headers: token ? { "X-Talos-Setup-Token": token } : {} });
        if (response.status === 403) {
          if (!controller.signal.aborted) { setAccess("locked"); setToken(""); setServerEntries([]); cursor.current = null; }
          throw new Error("Enter the server’s administrator setup token to view application logs.");
        }
        if (!response.ok) throw new Error(`Could not load server logs (HTTP ${response.status}). Retrying automatically.`);
        const snapshot = await response.json() as LogSnapshot;
        if (!Array.isArray(snapshot.entries)) throw new Error("The server returned an unexpected log response.");
        if (controller.signal.aborted) return;
        setServerEntries((current) => mergeEntries(snapshot.reset ? [] : current, snapshot.entries));
        cursor.current = snapshot.cursor;
        setAvailable(snapshot.available); setStorage({ persistent: snapshot.persistent, error: snapshot.storageError });
        setVersion(snapshot.version ?? "");
        setLastRead(new Date().toISOString()); setError(""); reported = false;
      } catch (reason) {
        if (!controller.signal.aborted) {
          const message = reason instanceof Error ? reason.message : "Server logs are unavailable. Retrying automatically.";
          setError(message);
          if (!reported) { browserLog("warn", "debug", "Server logs are temporarily unavailable", { message }); reported = true; }
        }
      } finally { if (!controller.signal.aborted) setBusy(false); pending = false; }
    };
    void load();
    const timer = setInterval(() => void load(), 3000);
    const visible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", visible);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", visible); window.removeEventListener("online", visible); };
  }, [access, paused, token, limit, refresh]);

  const all = useMemo(() => mergeEntries(serverEntries, browserEntries), [serverEntries, browserEntries]);
  const sources = useMemo(() => [...new Set(all.map((entry) => entry.source))].sort(), [all]);
  const filtered = useMemo(() => all.filter((entry) => (level === "all" || entry.level === level) && (source === "all" || entry.source === source) && `${entry.message} ${entry.details ?? ""} ${entry.source}`.toLowerCase().includes(search.toLowerCase())), [all, level, source, search]);
  useEffect(() => { if (follow && !paused && list.current) list.current.scrollTop = list.current.scrollHeight; }, [filtered, follow, paused]);
  const reload = () => { cursor.current = null; setRefresh((value) => value + 1); };
  const download = () => {
    const blob = new Blob([filtered.map((entry) => JSON.stringify({ ...entry, message: redactLogText(entry.message), ...(entry.details ? { details: redactLogDetails(entry.details) } : {}) })).join("\n") + "\n"], { type: "application/x-ndjson" });
    const url = URL.createObjectURL(blob), anchor = document.createElement("a");
    anchor.href = url; anchor.download = `talos-logs-${new Date().toISOString().slice(0, 10)}.ndjson`; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return <div className="debug-page">
    <header className="debug-header"><a className="debug-brand" href="/" aria-label="Talos overview"><TalosMark /><strong>Talos</strong></a><span className="debug-header-label">Diagnostics</span><div><ThemeSwitcher theme={theme} /><a className="button secondary" href="/"><ArrowLeft size={15} /> Overview</a></div></header>
    <main className="debug-main">
      <div className="debug-heading"><div><div className="eyebrow">APPLICATION DIAGNOSTICS</div><h1>Application logs</h1><p>Server, requests, synchronization, web proxy, and this tab’s browser activity.</p></div><span className={`debug-live ${paused || access !== "open" || error ? "inactive" : ""}`}><i />{paused ? "Paused" : access === "open" ? error ? "Reconnecting" : "Live · every 3s" : "Browser logs"}</span></div>
      {access !== "open" && <section className="panel debug-access" aria-labelledby="debug-access-title"><LockKeyhole size={21} /><div><h2 id="debug-access-title">{access === "checking" ? "Checking server log access…" : "Administrator access"}</h2><p>Local development access is automatic. Hosted and network access requires this server’s administrator setup token. The token stays in memory for this page.</p>{access === "locked" && <form onSubmit={(event) => { event.preventDefault(); registerLogSecret(draft); setToken(draft); setDraft(""); setError(""); setAccess("open"); }}><label className="sr-only" htmlFor="debug-admin-token">Administrator setup token</label><input id="debug-admin-token" type="password" className="text-input" autoComplete="off" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Administrator setup token" required /><button className="button primary" type="submit">Unlock server logs</button></form>}</div></section>}
      {error && <div className="error-notice" role="alert"><AlertCircle size={17} /><span>{error}</span><button className="text-link" onClick={() => { if (access === "locked") window.location.reload(); else reload(); }}>Retry</button></div>}
      <section className="panel debug-console" aria-label="Application log viewer">
        <div className="debug-toolbar"><label className="debug-search"><Search size={16} /><span className="sr-only">Search logs</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search messages, details, or request IDs…" /></label><label><span className="sr-only">Log level</span><select aria-label="Log level" className="text-input" value={level} onChange={(event) => setLevel(event.target.value)}><option value="all">All levels</option>{logLevels.map((item) => <option key={item} value={item}>{item.toUpperCase()}</option>)}</select></label><label><span className="sr-only">Log source</span><select aria-label="Log source" className="text-input" value={source} onChange={(event) => setSource(event.target.value)}><option value="all">All sources</option>{sources.map((item) => <option key={item} value={item}>{item}</option>)}</select></label></div>
        <div className="debug-controls"><span>{filtered.length.toLocaleString()} of {all.length.toLocaleString()} loaded entries · <b>{all.filter((entry) => entry.level === "error").length} errors</b></span><div><label className="debug-follow"><input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} /> Follow latest</label><button className="button secondary" onClick={() => setPaused(!paused)}>{paused ? <Play size={14} /> : <Pause size={14} />}{paused ? "Resume" : "Pause"}</button><button className="button secondary" disabled={access !== "open" || paused || busy} onClick={reload}><RefreshCw size={14} className={busy ? "spin" : undefined} /> Refresh</button><button className="button secondary" disabled={!filtered.length} onClick={download}><Download size={14} /> Download</button></div></div>
        <div className="debug-column-head" aria-hidden="true"><span>Time · UTC</span><span>Level</span><span>Source</span><span>Message · expand for details</span></div>
        <div className="debug-log-list" ref={list} role="log" aria-label="Log entries" aria-live="off">
          {filtered.length ? filtered.map((entry) => <details key={entry.id} className={`debug-entry level-${entry.level}`}><summary><time dateTime={entry.timestamp} title={entry.timestamp}>{entry.timestamp.slice(11, 23)}</time><span className="debug-level">{entry.level}</span><span className="debug-source">{entry.source}</span><span className="debug-message"><ChevronRight size={12} /><span>{entry.message}</span></span></summary><pre>{entry.message}{entry.details ? `\n\n${entry.details}` : ""}</pre></details>) : <div className="debug-empty"><Search size={23} /><strong>{all.length ? "No matching logs" : "Waiting for application activity"}</strong><p>{all.length ? "Try a different search, source, or level." : "New log messages will appear here automatically."}</p></div>}
        </div>
        <div className="debug-footer"><span title={`Browser version ${applicationVersion} PST`}>{lastRead ? <>Server last checked: <time dateTime={lastRead}>{new Date(lastRead).toLocaleTimeString()}</time></> : "Server logs have not loaded yet"}{version && <> · Version {version} PST</>}</span><div>{access === "open" && available > serverEntries.length && limit < 5000 && <button className="text-link" disabled={busy || paused} onClick={() => { cursor.current = null; setLimit(Math.min(5000, limit + 1000)); }}>Load more history</button>}{token && <button className="text-link" onClick={() => { setToken(""); setAccess("locked"); setServerEntries([]); cursor.current = null; }}>Lock server logs</button>}</div></div>
      </section>
      <p className="debug-retention"><ShieldCheck size={15} /><span>Credentials are redacted. Recent server and web logs are retained across restarts with automatic rotation; the viewer loads up to 5,000 entries. Recent browser history stays with this tab across reloads and clears on sign-out. {storage.error ? "File logging is unavailable; current process logs are still shown." : !storage.persistent && access === "open" ? "This server is using in-memory log storage." : ""}</span></p>
    </main>
  </div>;
}
