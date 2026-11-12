import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { AlertCircle, ArrowLeft, CheckCircle2, GitBranch, RefreshCw, Sparkles, Workflow } from "lucide-react";
import { api } from "./api.js";
import { TalosMark } from "./TalosMark.js";

const duration = 3000;
const stars = Array.from({ length: 64 }, (_, index) => ({ left: `${(index * 73 + 7) % 100}%`, top: `${(index * index * 17 + index * 11 + 3) % 100}%`, size: `${index % 9 === 0 ? 3 : index % 3 === 0 ? 2 : 1}px`, delay: `${-(index % 17) * 0.29}s`, duration: `${2.8 + (index % 5) * 0.6}s` }));

export function LogoutScreen({ onConfirmed, onComplete }: { onConfirmed: () => void; onComplete: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [elapsed, setElapsed] = useState(false);
  const main = useRef<HTMLElement>(null);
  const run = useRef<{ attempt: number; started: number; request: Promise<void> } | null>(null);

  useEffect(() => {
    let active = true;
    setError(""); setConfirmed(false); setElapsed(false);
    main.current?.focus();
    // Keep the mutation single even when development Strict Mode replays effects.
    if (!run.current || run.current.attempt !== attempt) run.current = { attempt, started: Date.now(), request: api<void>("/auth/logout", { method: "POST" }) };
    const current = run.current;
    let finishDelay!: () => void;
    const minimumDelay = new Promise<void>((resolve) => { finishDelay = resolve; });
    const timer = setTimeout(() => { if (active) setElapsed(true); finishDelay(); }, Math.max(0, current.started + duration - Date.now()));
    const request = current.request.then(() => { if (active) { onConfirmed(); setConfirmed(true); } });
    void Promise.all([request, minimumDelay]).then(() => { if (active) onComplete(); }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "Sign-out could not be confirmed. Please try again.");
    });
    return () => { active = false; clearTimeout(timer); finishDelay(); };
  }, [attempt, onConfirmed, onComplete]);

  return <main className={`logout-screen ${error ? "logout-has-error" : ""}`} ref={main} tabIndex={-1} aria-labelledby="logout-title" aria-busy={!error} style={{ "--logout-duration": `${duration}ms` } as CSSProperties}>
    <div className="logout-sky" aria-hidden="true"><div className="logout-grid" /><div className="logout-glow" />{stars.map((star, index) => <i key={index} className={index % 13 === 0 ? "logout-star bright" : "logout-star"} style={{ left: star.left, top: star.top, "--star-size": star.size, "--star-delay": star.delay, "--star-duration": star.duration } as CSSProperties} />)}</div>
    <header className="logout-brand"><TalosMark /><span>Talos</span></header>
    <section className="logout-stage">
      <div key={attempt} className="logout-art" aria-hidden="true">
        <div className="logout-orbit outer" /><div className="logout-orbit inner" />
        <svg className="logout-links" viewBox="0 0 480 300" fill="none"><g className="logout-connections"><path d="M118 92C177 92 171 150 240 150S312 86 369 86" /><path d="M106 222C170 222 174 150 240 150S317 214 379 214" /><path d="M118 92C105 139 97 179 106 222M369 86C389 126 396 175 379 214" /></g><g className="logout-signals"><path d="M118 92C177 92 171 150 240 150S312 86 369 86" /><path d="M106 222C170 222 174 150 240 150S317 214 379 214" /></g><circle cx="186" cy="118" r="2" /><circle cx="309" cy="190" r="2" /><circle cx="269" cy="61" r="1.5" /><circle cx="206" cy="249" r="1.5" /></svg>
        <span className="logout-node branch"><GitBranch size={19} /></span><span className="logout-node workflow"><Workflow size={19} /></span><span className="logout-node check"><CheckCircle2 size={19} /></span><span className="logout-node spark"><Sparkles size={19} /></span>
        <div className="logout-core"><TalosMark /><span className="logout-core-dot" /></div>
      </div>
      <div className="logout-copy" role="status"><div className="eyebrow">UNTIL THE NEXT RUN</div><h1 id="logout-title">{error ? "Sign-out needs another try" : "Signing you out"}<span aria-hidden="true">{!error && <span className="logout-ellipsis">…</span>}</span></h1><p>{error ? "We couldn’t confirm sign-out. Please try again before leaving." : "A clear pause. We’ll see you on the next run."}</p></div>
      {error ? <div className="logout-recovery"><div className="error-notice" role="alert"><AlertCircle size={16} /><span>{error}</span></div><div><button className="button primary" onClick={() => setAttempt((value) => value + 1)}><RefreshCw size={15} /> Try again</button><a className="button secondary" href="/"><ArrowLeft size={15} /> Back to Talos</a></div></div> : <div key={`progress-${attempt}`} className="logout-return"><div className="logout-progress" aria-hidden="true"><span /></div><p>{confirmed ? "Session closed. Returning to login…" : elapsed ? "Waiting for the server to confirm sign-out…" : "Closing your session…"}</p></div>}
      <div className="logout-insight"><Workflow size={17} /><div><span>WHILE YOU’RE AWAY</span><p>Your workflows keep running in GitHub.</p></div></div>
    </section>
    <footer className="logout-footer">Less noise. More clarity. <span>That’s Talos.</span></footer>
  </main>;
}
