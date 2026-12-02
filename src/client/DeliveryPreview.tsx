import { ArrowRight, Check, CheckCircle2, CircleDashed, Clock3, GitBranch, GitPullRequest, LoaderCircle, Target, TerminalSquare, Workflow, X, XCircle } from "lucide-react";

interface PreviewRun {
  id: number;
  run_number: number;
  name?: string;
  status?: string;
  conclusion?: string | null;
  head_branch?: string;
  head_sha?: string;
  created_at?: string;
  updated_at?: string;
  run_started_at?: string;
}

interface DeliveryPreviewProps {
  runs: PreviewRun[];
  pullCount: number;
  workflowCount: number;
  onExploreFailure: (runId: number) => void;
}

type RunTone = "passed" | "failed" | "running" | "queued" | "neutral";
function runState(run: PreviewRun): { tone: RunTone; label: string } {
  if (run.status === "in_progress") return { tone: "running", label: "Running" };
  if (run.status === "queued" || run.status === "waiting") return { tone: "queued", label: "Queued" };
  if (run.conclusion === "success") return { tone: "passed", label: "Successful" };
  if (run.conclusion === "failure") return { tone: "failed", label: "Failed" };
  return { tone: "neutral", label: run.conclusion === "cancelled" ? "Canceled" : "Pending" };
}
function runTime(value?: string): number { return value ? new Date(value).getTime() || 0 : 0; }
function elapsed(value?: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - runTime(value)) / 60_000));
  if (!value || minutes < 1) return "just now";
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}
function duration(run: PreviewRun): string {
  const start = runTime(run.run_started_at ?? run.created_at);
  const end = run.status === "completed" ? runTime(run.updated_at) : Date.now();
  if (!start || !end) return "—";
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
function StateIcon({ tone, size = 12 }: { tone: RunTone; size?: number }) {
  const Icon = tone === "running" ? LoaderCircle : tone === "passed" ? CheckCircle2 : tone === "failed" ? XCircle : tone === "queued" ? Clock3 : CircleDashed;
  return <Icon size={size} className={tone === "running" ? "delivery-preview-spinner" : undefined} aria-hidden="true" />;
}

/** A sample dashboard preview with a path into the read-only demo. */
export function DeliveryPreview({ runs, pullCount, workflowCount, onExploreFailure }: DeliveryPreviewProps) {
  const completed = runs.filter((run) => run.status === "completed" && (run.conclusion === "success" || run.conclusion === "failure"));
  const passed = completed.filter((run) => run.conclusion === "success").length;
  const active = runs.filter((run) => run.status === "in_progress" || run.status === "queued" || run.status === "waiting").length;
  const passRate = completed.length ? Math.round(passed / completed.length * 100) : null;
  const history = [...runs].sort((a, b) => runTime(a.created_at) - runTime(b.created_at)).slice(-4);
  const priority: Record<RunTone, number> = { failed: 0, running: 1, queued: 1, passed: 2, neutral: 3 };
  const executions = [...runs].sort((a, b) => priority[runState(a).tone] - priority[runState(b).tone] || runTime(b.created_at) - runTime(a.created_at)).slice(0, 4);

  return <figure className="delivery-preview" aria-label="CI platform example with sample data">
    <div className="delivery-preview-window">
      <div className="delivery-preview-top"><span className="delivery-preview-lights" aria-hidden="true"><i /><i /><i /></span><span>acme / api</span><span className="delivery-preview-sample"><i /> SAMPLE DATA</span></div>
      <div className="delivery-preview-body">
        <section className="delivery-preview-health" aria-labelledby="preview-health-title">
          <div className="delivery-preview-heading"><h2 id="preview-health-title"><Target size={18} /> Delivery health</h2><span className="delivery-preview-live"><i /> {active} active</span></div>
          <div className="delivery-preview-score"><strong>{passRate === null ? "—" : `${passRate}%`}</strong><span>pass rate<small>Across {completed.length} successful or failed runs</small></span><span className="delivery-preview-passed"><CheckCircle2 size={12} /> {passed} successful</span></div>
          <div className="delivery-preview-progress" role="progressbar" aria-label="Example workflow pass rate" aria-valuenow={passRate ?? 0} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${passRate ?? 0}%` }} /></div>
          <ol className="delivery-preview-history" style={{ gridTemplateColumns: `repeat(${Math.max(history.length, 1)}, minmax(0, 1fr))` }} aria-label="Recent workflow runs, oldest to newest">
            {history.map((run) => {
              const state = runState(run);
              return <li key={run.id} className={`delivery-preview-milestone ${state.tone}`}><span className="delivery-preview-history-node" aria-hidden="true">{state.tone === "passed" ? <Check size={12} /> : state.tone === "failed" ? <X size={12} /> : state.tone === "running" ? <i /> : <Clock3 size={12} />}</span><strong>{run.name ?? "Workflow"} <small>#{run.run_number}</small></strong><span className="delivery-preview-history-status">{state.label}</span></li>;
            })}
          </ol>
          <div className="delivery-preview-history-caption"><span>Recent workflow runs</span><span>Oldest to newest <ArrowRight size={10} /></span></div>
        </section>

        <section className="delivery-preview-executions" aria-labelledby="preview-executions-title">
          <div className="delivery-preview-heading"><h2 id="preview-executions-title"><TerminalSquare size={17} /> Recent executions</h2><span className="delivery-preview-execution-summary">{active} active · {passed} successful</span></div>
          <ul className="delivery-preview-runs" aria-label="Example recent executions">
            {executions.map((run) => {
              const state = runState(run);
              return <li key={run.id} className={`delivery-preview-run ${state.tone}`}>
                <span className="delivery-preview-run-icon"><StateIcon tone={state.tone} size={14} /></span>
                <span className="delivery-preview-run-copy"><strong>{run.name ?? "Workflow"} <small>#{run.run_number}</small></strong><span><GitBranch size={10} aria-hidden="true" /> {run.head_branch ?? "main"} · {run.head_sha?.slice(0, 7) ?? "—"}</span>{state.tone === "failed" && <button className="delivery-preview-run-action" onClick={() => onExploreFailure(run.id)}>Explore this failure <ArrowRight size={11} aria-hidden="true" /></button>}</span>
                <span className="delivery-preview-run-time"><span>{elapsed(run.created_at)}</span><small>{duration(run)}</small></span>
                <span className={`delivery-preview-run-state ${state.tone}`}><StateIcon tone={state.tone} /> {state.label}</span>
              </li>;
            })}
          </ul>
          <div className="delivery-preview-facts"><span><Workflow size={12} /> {workflowCount} discovered workflows</span><span><GitPullRequest size={12} /> {pullCount} open pull requests</span></div>
        </section>
      </div>
    </div>
  </figure>;
}
