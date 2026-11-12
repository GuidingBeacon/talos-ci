import { AlertCircle, ArrowRight, CheckCircle2, CircleDashed, ExternalLink, Github, LoaderCircle, RefreshCw, Workflow } from "lucide-react";

export interface DataStatusProject {
  id: string;
  fullName: string;
  defaultBranch: string;
  syncedAt: string | null;
  sync?: { status: string; message?: string | null; updatedAt?: string };
}

export interface WorkspaceDataLoad {
  key: string;
  status: "loading" | "ready" | "error";
  loadedAt: string | null;
  message: string;
}

interface WorkspaceDataStatusProps {
  view: "overview" | "executions" | "workflows" | "pulls" | "activity";
  projects: DataStatusProject[];
  loading: boolean;
  loaded: boolean;
  error: string;
  counts: { workflows: number; runs: number; pulls: number; activity: number };
  onSync: () => void;
  onWorkflows: () => void;
  onAccess: () => void;
}

function syncTime(value: string): string {
  return new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function WorkspaceDataStatus({ view, projects, loading, loaded, error, counts, onSync, onWorkflows, onAccess }: WorkspaceDataStatusProps) {
  const failed = projects.filter((project) => project.sync?.status === "error");
  const pending = loading || projects.some((project) => project.sync?.status === "syncing");
  const issue = error || failed.map((project) => `${project.fullName}: ${project.sync?.message || "Synchronization failed."}`).join(" ");
  const timestamps = projects.map((project) => project.syncedAt).filter((value): value is string => Boolean(value && Number.isFinite(Date.parse(value))));
  const lastSync = timestamps.length ? timestamps.sort((a, b) => Date.parse(a) - Date.parse(b))[0]! : null;
  const waiting = !loaded || timestamps.length < projects.length;
  const hasViewData = view === "overview" || view === "executions" ? counts.runs > 0 : view === "workflows" ? counts.workflows > 0 : view === "pulls" ? counts.pulls > 0 : counts.activity > 0;
  const expanded = Boolean(issue || waiting || !hasViewData);
  let title = "Repository data is available";
  let description = "";
  if (issue) {
    title = "Repository data needs attention";
    description = issue;
  } else if (pending) {
    title = loaded ? "Refreshing repository data" : "Loading repository data";
    description = loaded ? "Keeping your current data visible while Talos checks GitHub for updates." : "Fetching workflows, executions, and pull requests from your connected repositories.";
  } else if (waiting) {
    title = "Waiting for the first synchronization";
    description = "Your repository is connected. Synchronize it to discover workflows and recent activity.";
  } else if (!hasViewData) {
    if (view === "pulls") {
      title = "No open pull requests";
      description = "The latest synchronization found no open pull requests. New pull requests and their checks will appear here.";
    } else if (view === "activity") {
      title = "No activity recorded yet";
      description = "GitHub events and actions you take in Talos will appear here as they are recorded.";
    } else if (view === "workflows" || !counts.workflows) {
      title = "No workflows discovered yet";
      description = "Add a workflow in .github/workflows on your repository’s default branch, then synchronize to discover it.";
    } else {
      title = "Your workflows are ready for a first run";
      description = `${counts.workflows} workflow${counts.workflows === 1 ? " is" : "s are"} available, but no executions have been synchronized. Open Workflows to start a run, or synchronize existing runs from GitHub.`;
    }
  }
  const Icon = issue ? AlertCircle : pending ? LoaderCircle : waiting || !hasViewData ? CircleDashed : CheckCircle2;
  const repository = projects.length === 1 ? projects[0] : null;
  const githubPath = view === "pulls" ? "pulls" : !counts.workflows && !waiting && !issue ? "actions/new" : "actions";
  return <section className={`workspace-data-status panel ${expanded ? "expanded" : "compact"} ${issue ? "has-error" : ""}`} aria-label="Repository data status" aria-busy={pending}>
    <div className="data-status-main">
      <span className="data-status-icon"><Icon size={20} className={pending && !issue ? "spin" : undefined} aria-hidden="true" /></span>
      <div className="data-status-copy"><h2 role="status" aria-live="polite">{title}</h2>{description && <p>{description}</p>}
        {issue && loaded && <p>Showing the last loaded data. Some information may be out of date.</p>}
        <ul className="data-status-summary" aria-label="Repository data summary">
          <li><strong>{projects.length}</strong> repositor{projects.length === 1 ? "y" : "ies"} connected</li>
          {loaded && <><li><strong>{counts.workflows}</strong> workflow{counts.workflows === 1 ? "" : "s"}</li><li><strong>{counts.runs}</strong> execution{counts.runs === 1 ? "" : "s"}</li><li><strong>{counts.pulls}</strong> open PR{counts.pulls === 1 ? "" : "s"}</li></>}
        </ul>
        <p className="data-status-last-sync"><span>Auto-sync every minute</span><span aria-hidden="true"> · </span>{lastSync ? <>Last successful sync: <time dateTime={lastSync}>{syncTime(lastSync)}</time></> : "No successful synchronization yet"}</p>
      </div>
      <div className="data-status-actions">
        {!issue && !waiting && !pending && !hasViewData && counts.workflows > 0 && (view === "overview" || view === "executions") && <button className="button primary" type="button" onClick={onWorkflows}><Workflow size={14} /> View workflows <ArrowRight size={13} /></button>}
        <button className={`button ${issue ? "primary" : "secondary"}`} type="button" disabled={pending} onClick={onSync}><RefreshCw size={14} className={pending ? "spin" : undefined} /> {pending ? "Synchronizing…" : issue ? "Retry synchronization" : "Synchronize now"}</button>
        {issue && <button className="button secondary" type="button" onClick={onAccess}>Review repository access <ArrowRight size={13} /></button>}
        {expanded && repository && !pending && <a className="text-link" href={`https://github.com/${repository.fullName}/${githubPath}`} target="_blank" rel="noreferrer"><Github size={14} /> {githubPath === "actions/new" ? "Add a workflow on GitHub" : view === "pulls" ? "View pull requests on GitHub" : "View GitHub Actions"} <ExternalLink size={12} /></a>}
      </div>
    </div>
    <details className="data-status-details"><summary>Repository synchronization details</summary><ul>{projects.map((project) => <li key={project.id}><div><strong>{project.fullName}</strong><span>{project.defaultBranch} · {project.sync?.status === "error" ? "Needs attention" : project.sync?.status === "syncing" ? "Synchronizing" : project.syncedAt ? "Synchronized" : "Awaiting synchronization"}</span></div><span>{project.syncedAt && <time dateTime={project.syncedAt}>{syncTime(project.syncedAt)}</time>}{project.sync?.message && <span className="data-status-project-error">{project.sync.message}</span>}</span></li>)}</ul></details>
  </section>;
}
