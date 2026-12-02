import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity, AlertCircle, ArrowDownToLine, ArrowRight, ArrowUpRight, Bot, ChartNoAxesCombined, Check, CheckCircle2,
  ChevronDown, ChevronRight, CircleDashed, Clock3, Code2, ExternalLink, Flag, GitBranch,
  GitCommitHorizontal, GitFork, GitPullRequest, Github, History, ListFilter, LoaderCircle,
  LockKeyhole, Menu, MoreHorizontal, Play, Plus, Quote, RefreshCw, Search, Settings2, ShieldCheck,
  Sparkles, Target, TerminalSquare, Timer, Workflow as WorkflowIcon, X, XCircle, Zap,
} from "lucide-react";
import type { WorkflowDefinition } from "../shared/workflow.js";
import type { Workspace } from "../shared/accounts.js";
import { applicationVersion } from "../shared/application.js";
import { aiProviders } from "../shared/ai.js";
import type { AIAssistantAnswer, AIConfigurationStatus } from "../shared/ai.js";
import { APP_NAME, APP_TAGLINE } from "../shared/branding.js";
import { AccountSettings, GitHubAdminSetup, GitHubSetupDialog, RepositoryPicker, WorkspaceDialog, WorkspaceSwitcher } from "./AccountSetup.js";
import { AccountSetupGate, workspaceIsReady } from "./AccountSetupGate.js";
import { AIProviderSettings } from "./AIProviderSettings.js";
import { ApplicationUpdates } from "./ApplicationUpdates.js";
import { StartupRecovery } from "./StartupRecovery.js";
import { LogoutScreen } from "./LogoutScreen.js";
import { clearBrowserLogs, installBrowserLogging } from "./browser-logging.js";
import { WorkspaceDataStatus } from "./WorkspaceDataStatus.js";
import type { WorkspaceDataLoad } from "./WorkspaceDataStatus.js";
import { api, ApiError, getWorkspaceScope, setAuthRedirectEnabled, setWorkspaceScope } from "./api.js";
import { createRefreshQueue } from "./refresh-queue.js";
import { TalosMark } from "./TalosMark.js";
import { Welcome } from "./Welcome.js";
import { DeliveryPreview } from "./DeliveryPreview.js";
import { useDialog } from "./useDialog.js";
import { AppearanceSettings, ThemeSwitcher, useTheme } from "./theme.js";
import type { ThemeControls } from "./theme.js";
import "./styles.css";
import "./ai-provider.css";
import "./application-updates.css";
import "./logout.css";
import "./repository-access.css";
import "./workspace-data-status.css";
import "./welcome.css";
import "./delivery-preview.css";

if (!__TALOS_STATIC_DEMO__) installBrowserLogging();

type View = "overview" | "executions" | "workflows" | "pulls" | "activity" | "settings";
type JsonRecord = Record<string, unknown>;
interface Project {
  id: string;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  permissions: JsonRecord;
  syncedAt: string | null;
  sync?: { status: string; message?: string | null; updatedAt?: string };
}
interface AuthStatus { connected: boolean; login: string | null; oauthConfigured: boolean; appConfigured: boolean; installUrl: string | null; canConfigureLocally: boolean }
interface Bootstrap { user: string; workspaces: Workspace[]; workspace: Workspace | null; projects: Project[] }
interface Run extends JsonRecord {
  id: number;
  run_number: number;
  projectId?: string;
  projectName?: string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  head_branch?: string;
  head_sha?: string;
  event?: string;
  html_url?: string;
  created_at?: string;
  updated_at?: string;
  run_started_at?: string;
  actor?: JsonRecord;
  workflow_id?: number;
}
interface Pull extends JsonRecord {
  number: number;
  projectId?: string;
  projectName?: string;
  title: string;
  html_url: string;
  state: string;
  draft?: boolean;
  mergeable?: boolean | null;
  user?: JsonRecord;
  head?: JsonRecord;
  base?: JsonRecord;
  labels?: JsonRecord[];
  requested_reviewers?: JsonRecord[];
  checks?: JsonRecord[];
}
interface ActivityItem { actor?: string; action?: string; target?: string; createdAt?: string; source?: string; url?: string; projectName?: string }
type Dataset = { workflows: WorkflowDefinition[]; runs: Run[]; pulls: Pull[]; activity: ActivityItem[] };

const emptyData: Dataset = { workflows: [], runs: [], pulls: [], activity: [] };
const demoProject: Project = {
  id: "demo/acme-api", owner: "acme", name: "api", fullName: "acme/api", defaultBranch: "main",
  private: false, permissions: { actions: "read", checks: "read", contents: "read", metadata: "read", pull_requests: "read" },
  syncedAt: new Date(Date.now() - 3 * 60_000).toISOString(), sync: { status: "connected" },
};
const demoWorkflows: WorkflowDefinition[] = [
  {
    id: "101", path: ".github/workflows/ci.yml", name: "CI", description: "Build and test on every pull request.",
    triggers: ["push", "pull_request", "workflow_dispatch"], dispatchable: true,
    inputs: [{ name: "environment", description: "Target environment", required: true, type: "choice", default: "staging", options: ["staging", "production"] }], reusableInputs: [],
    jobs: [
      { id: "lint", name: "Lint", needs: [], runsOn: "ubuntu-latest", steps: [{ name: "Checkout", uses: "actions/checkout@v4" }, { name: "ESLint", run: "npm run lint" }] },
      { id: "test", name: "Unit tests", needs: [], runsOn: "ubuntu-latest", steps: [{ name: "Install dependencies", run: "npm ci" }, { name: "Run tests", run: "npm test" }] },
      { id: "build", name: "Build", needs: ["lint", "test"], runsOn: "ubuntu-latest", steps: [{ name: "Build application", run: "npm run build" }] },
    ],
    environments: [], permissions: { contents: "read" },
  },
  {
    id: "102", path: ".github/workflows/release.yml", name: "Release",
    description: "Publish a tagged release after a reviewed change.",
    triggers: ["release", "workflow_call"], dispatchable: false, inputs: [], reusableInputs: [],
    jobs: [{ id: "publish", name: "Publish package", needs: [], runsOn: "ubuntu-latest", steps: [{ name: "Publish to registry", uses: "acme/actions/publish@v2" }] }],
    environments: ["production"], permissions: { contents: "write", packages: "write" },
  },
];
const demoRuns: Run[] = [
  { id: 8801, run_number: 284, name: "CI", status: "completed", conclusion: "failure", head_branch: "feature/billing-retry", head_sha: "91c8d42", event: "pull_request", created_at: new Date(Date.now() - 8 * 60_000).toISOString(), updated_at: new Date(Date.now() - 4 * 60_000).toISOString(), run_started_at: new Date(Date.now() - 7 * 60_000).toISOString(), actor: { login: "morgan" }, html_url: "https://github.com/acme/api/actions/runs/8801", workflow_id: 101 },
  { id: 8800, run_number: 283, name: "CI", status: "completed", conclusion: "success", head_branch: "main", head_sha: "322bbf1", event: "push", created_at: new Date(Date.now() - 38 * 60_000).toISOString(), updated_at: new Date(Date.now() - 34 * 60_000).toISOString(), actor: { login: "jules" }, html_url: "https://github.com/acme/api/actions/runs/8800", workflow_id: 101 },
  { id: 8798, run_number: 282, name: "CI", status: "in_progress", conclusion: null, head_branch: "feature/cache-key", head_sha: "a44fb77", event: "pull_request", created_at: new Date(Date.now() - 5 * 60_000).toISOString(), run_started_at: new Date(Date.now() - 4 * 60_000).toISOString(), actor: { login: "sam" }, html_url: "https://github.com/acme/api/actions/runs/8798", workflow_id: 101 },
  { id: 8791, run_number: 281, name: "Release", status: "completed", conclusion: "success", head_branch: "main", head_sha: "7642dc0", event: "release", created_at: new Date(Date.now() - 4 * 60 * 60_000).toISOString(), updated_at: new Date(Date.now() - 4 * 60 * 60_000).toISOString(), actor: { login: "morgan" }, html_url: "https://github.com/acme/api/actions/runs/8791", workflow_id: 102 },
];
const demoPulls: Pull[] = [
  { number: 128, title: "Retry failed invoice webhooks with bounded backoff", html_url: "https://github.com/acme/api/pull/128", state: "open", draft: false, mergeable: false, user: { login: "morgan" }, head: { ref: "feature/billing-retry", sha: "91c8d42" }, base: { ref: "main" }, labels: [{ name: "payments" }, { name: "needs-review" }], requested_reviewers: [{ login: "jules" }], checks: [{ name: "CI / Unit tests", conclusion: "failure" }, { name: "CI / Lint", conclusion: "success" }] },
  { number: 126, title: "Use stable cache keys for the build job", html_url: "https://github.com/acme/api/pull/126", state: "open", draft: true, mergeable: null, user: { login: "sam" }, head: { ref: "feature/cache-key", sha: "a44fb77" }, base: { ref: "main" }, labels: [{ name: "build" }], requested_reviewers: [], checks: [{ name: "CI / Unit tests", status: "in_progress" }] },
];

function asText(value: unknown, fallback = ""): string { return typeof value === "string" ? value : fallback; }
function isRecord(value: unknown): value is JsonRecord { return value !== null && typeof value === "object" && !Array.isArray(value); }
function shortSha(value: unknown): string { return asText(value, "—").slice(0, 7); }
function relativeTime(value?: string): string {
  if (!value) return "—";
  if (!Number.isFinite(new Date(value).getTime())) return "—";
  const minutes = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}
function formattedTime(value?: string): string {
  if (!value || !Number.isFinite(new Date(value).getTime())) return "—";
  return new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
function duration(start?: string, end?: string): string {
  if (!start) return "—";
  const seconds = Math.max(0, Math.round(((end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime()) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
function runDuration(run: Run): string {
  if (run.status === "queued" || run.status === "waiting") return "—";
  if (run.status === "completed" && !run.updated_at) return "—";
  return duration(run.run_started_at ?? run.created_at, run.status === "completed" ? run.updated_at : undefined);
}
function statusLabel(run: Run): string {
  if (run.status === "queued") return "Queued";
  if (run.status === "waiting") return "Waiting";
  if (run.status === "in_progress") return "Running";
  const conclusions: Record<string, string> = { success: "Successful", failure: "Failed", cancelled: "Canceled", skipped: "Skipped", timed_out: "Timed out", action_required: "Action required", neutral: "Neutral" };
  return conclusions[asText(run.conclusion)] ?? (run.status ? asText(run.status).replaceAll("_", " ") : "Unknown");
}
function statusClass(status: string): string {
  const normalized = status.toLowerCase();
  if (["success", "successful", "passed"].includes(normalized)) return "success";
  if (["failure", "failed", "timed out", "action required"].includes(normalized)) return "failure";
  if (["running", "in_progress", "in progress"].includes(normalized)) return "running";
  if (["queued", "waiting", "pending"].includes(normalized)) return "pending";
  if (["cancelled", "canceled", "skipped"].includes(normalized)) return "neutral";
  return "unknown";
}
function StatusMark({ status }: { status: string }) {
  const className = statusClass(status);
  const Icon = className === "success" ? CheckCircle2 : className === "failure" ? XCircle : className === "running" ? LoaderCircle : className === "pending" ? Clock3 : CircleDashed;
  return <span className={`status-mark ${className}`}><Icon size={15} aria-hidden="true" /><span>{status}</span></span>;
}
function Initials({ name }: { name: string }) {
  return <span className="avatar" aria-hidden="true">{name.split(/[-_\s]/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "GH"}</span>;
}
function Panel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <section className={`panel ${className}`}>{children}</section>;
}
function Button({ children, variant = "secondary", disabled, onClick, className = "", title, type = "button" }: {
  children: React.ReactNode; variant?: "primary" | "secondary" | "quiet" | "danger"; disabled?: boolean;
  onClick?: () => void; className?: string; title?: string; type?: "button" | "submit";
}) {
  return <button type={type} className={`button ${variant} ${className}`} disabled={disabled} onClick={onClick} title={title}>{children}</button>;
}
function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" className="icon-button" aria-label={label} title={label} onClick={onClick}>{children}</button>;
}
function ErrorNotice({ text, onDismiss }: { text: string; onDismiss?: () => void }) {
  return <div className="error-notice" role="alert"><AlertCircle size={17} /><span>{text}</span>{onDismiss && <button aria-label="Dismiss error" onClick={onDismiss}><X size={16} /></button>}</div>;
}

function App({ onReady, onLeaving }: { onReady: () => void; onLeaving: (active: boolean) => void }) {
  const adminSetup = !__TALOS_STATIC_DEMO__ && window.location.pathname === "/setup/github";
  const setupRequired = useRef(new URL(window.location.href).searchParams.get("setup") === "required");
  const resumeRepositorySetup = useRef(new URL(window.location.href).searchParams.get("installation") === "updated");
  const theme = useTheme();
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [switchingWorkspace, setSwitchingWorkspace] = useState(false);
  const accountLogin = useRef("");
  const dataRequest = useRef(0);
  const [selectedId, setSelectedId] = useState("all");
  const [view, setView] = useState<View>("overview");
  const [demo, setDemo] = useState(false);
  const [dataset, setDataset] = useState<Dataset>(emptyData);
  const [dataLoad, setDataLoad] = useState<WorkspaceDataLoad>({ key: "", status: "loading", loadedAt: null, message: "" });
  const [allOverview, setAllOverview] = useState<{ runs: Run[]; pulls: Pull[] }>({ runs: [], pulls: [] });
  const [loading, setLoading] = useState(!__TALOS_STATIC_DEMO__);
  const [signingOut, setSigningOut] = useState(false);
  const logoutStarted = useRef(false);
  const [startupError, setStartupError] = useState("");
  const [startupRetryable, setStartupRetryable] = useState(false);
  const [startupRetrying, setStartupRetrying] = useState(false);
  const initialized = useRef(false);
  const authRequest = useRef<Promise<void> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<{ message: string; url?: string } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [drawer, setDrawer] = useState<"assistant" | "mobile" | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [timeRange, setTimeRange] = useState("30d");
  const [commandOpen, setCommandOpen] = useState(false);
  const [selectedRun, setSelectedRun] = useState<Run | null>(null);
  const [runDetails, setRunDetails] = useState<{ run: JsonRecord; jobs: JsonRecord[]; attempts?: { attempt: number; status?: unknown; conclusion?: unknown }[]; attemptsTruncated?: boolean } | null>(null);
  const [runLoading, setRunLoading] = useState(false);
  const [dispatchWorkflow, setDispatchWorkflow] = useState<WorkflowDefinition | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [environments, setEnvironments] = useState<string[]>([]);
  const [branchLoading, setBranchLoading] = useState(false);
  const [assistantQuestion, setAssistantQuestion] = useState("");
  const [assistantAnswer, setAssistantAnswer] = useState("");
  const [aiStatus, setAIStatus] = useState<AIConfigurationStatus | null>(null);
  const [aiAnswer, setAIAnswer] = useState<AIAssistantAnswer | null>(null);
  const [assistantBusy, setAssistantBusy] = useState(false);
  const [assistantError, setAssistantError] = useState("");
  const assistantRequest = useRef(0);
  const workspaceReady = workspaceIsReady({ demo, workspace, projectCount: projects.length, appConfigured: auth?.appConfigured ?? false });
  const assistantRef = useDialog<HTMLElement>(() => setDrawer(null), workspaceReady && drawer === "assistant");
  const mobileRef = useDialog<HTMLElement>(() => setDrawer(null), workspaceReady && drawer === "mobile");
  const activeProject = useMemo(() => demo && selectedId === demoProject.id ? demoProject : projects.find((project) => project.id === selectedId) ?? null, [demo, projects, selectedId]);
  const selectedRunProject = useMemo(() => projects.find((project) => project.id === selectedRun?.projectId) ?? activeProject, [activeProject, projects, selectedRun?.projectId]);
  const projectIdsKey = projects.map((project) => project.id).join(",");
  const projectNamesKey = JSON.stringify(projects.map((project) => [project.id, project.fullName]));
  const projectNames = useMemo(() => new Map<string, string>(JSON.parse(projectNamesKey)), [projectNamesKey]);
  const projectIds = useMemo(() => selectedId === "all" ? (projectIdsKey ? projectIdsKey.split(",") : []) : [selectedId], [projectIdsKey, selectedId]);
  const dataKey = `${workspace?.id ?? ""}:${selectedId}`;
  const currentDataLoad: WorkspaceDataLoad = dataLoad.key === dataKey ? dataLoad : { key: dataKey, status: "loading", loadedAt: null, message: "" };
  const dataAvailable = demo || Boolean(currentDataLoad.loadedAt);
  const scopedProjects = selectedId === "all" ? projects : projects.filter((project) => project.id === selectedId);
  const dataHasError = Boolean(currentDataLoad.message) || currentDataLoad.status === "error" || scopedProjects.some((project) => project.sync?.status === "error");
  const selectedProjectName = activeProject?.fullName ?? (selectedId === "all" ? "All repositories" : "Choose a project");
  const displayRuns = demo ? demoRuns : dataAvailable ? dataset.runs : [];
  const displayPulls = demo ? demoPulls : dataAvailable ? dataset.pulls : [];
  const displayWorkflows = demo ? demoWorkflows : dataAvailable ? dataset.workflows : [];
  useEffect(() => {
    if (!loading && (adminSetup || !auth?.connected || !workspaceReady || demo || currentDataLoad.status !== "loading")) onReady();
  }, [loading, adminSetup, auth?.connected, workspaceReady, demo, currentDataLoad.status, onReady]);

  const applyBootstrap = useCallback((bootstrap: Bootstrap) => {
    const nextScope = bootstrap.workspace?.id ?? "";
    if (getWorkspaceScope() !== nextScope) {
      dataRequest.current++;
      setDataset(emptyData);
      setAllOverview({ runs: [], pulls: [] });
      setSelectedId("all");
      setSelectedRun(null);
    }
    setWorkspaceScope(nextScope);
    accountLogin.current = bootstrap.user;
    setWorkspaces(bootstrap.workspaces);
    setWorkspace(bootstrap.workspace);
    setProjects(bootstrap.projects);
    setSelectedId((current) => current === "all" || bootstrap.projects.some((project) => project.id === current) ? current : "all");
    try { localStorage.setItem(`relay-workspace:${bootstrap.user}`, nextScope); } catch { /* Storage can be disabled. */ }
  }, []);

  const fetchAuth = useCallback((): Promise<void> => {
    if (logoutStarted.current) return Promise.resolve();
    if (authRequest.current) return authRequest.current;
    setStartupRetrying(true);
    const pending = (async () => {
      try {
        const current = await api<AuthStatus>("/auth/status");
        if (logoutStarted.current) return;
        setAuth(current);
        if (current.connected) {
          let preferred = accountLogin.current === current.login ? getWorkspaceScope() : "";
          if (!preferred) { try { preferred = localStorage.getItem(`relay-workspace:${current.login}`) ?? ""; } catch { /* Storage can be disabled. */ } }
          const bootstrap = await api<Bootstrap>(`/api/bootstrap${preferred ? `?workspace=${encodeURIComponent(preferred)}` : ""}`);
          if (logoutStarted.current) return;
          applyBootstrap(bootstrap);
        } else {
          dataRequest.current++;
          accountLogin.current = "";
          setWorkspaceScope("");
          setWorkspaces([]); setWorkspace(null); setProjects([]); setDataset(emptyData); setAllOverview({ runs: [], pulls: [] });
        }
        initialized.current = true;
        setStartupError(""); setStartupRetryable(false);
      } catch (reason) {
        if (logoutStarted.current) return;
        const message = reason instanceof Error ? reason.message : "Could not read connection status.";
        if (!initialized.current) { setStartupError(message); setStartupRetryable(reason instanceof ApiError && reason.retryable); }
        else setError(message);
        throw reason;
      } finally {
        setLoading(false); setStartupRetrying(false); authRequest.current = null;
      }
    })();
    authRequest.current = pending;
    return pending;
  }, [applyBootstrap]);

  const readWorkspace = useCallback(async (forceSync = false) => {
    if (logoutStarted.current || demo || !auth?.connected || !workspaceReady) return;
    const requestId = ++dataRequest.current;
    const scope = getWorkspaceScope();
    const isCurrent = () => !logoutStarted.current && requestId === dataRequest.current && scope === getWorkspaceScope();
    if (!projectIds.length) {
      setDataset(emptyData);
      setAllOverview({ runs: [], pulls: [] });
      return;
    }
    setDataLoad((current) => ({ key: dataKey, status: "loading", loadedAt: current.key === dataKey ? current.loadedAt : null, message: current.key === dataKey ? current.message : "" }));
    try {
      let syncFailure: unknown;
      if (forceSync) {
        try { await Promise.all(projectIds.map((id) => api(`/api/projects/${encodeURIComponent(id)}/sync`, { method: "POST" }))); }
        catch (reason) { syncFailure = reason; }
        if (!isCurrent()) return;
      }
      const [dataResult, metadataResult] = await Promise.allSettled([Promise.all(projectIds.map(async (id) => {
        const base = `/api/projects/${encodeURIComponent(id)}`;
        const [workflows, runs, pulls, activity] = await Promise.all([
          api<WorkflowDefinition[]>(`${base}/workflows`),
          api<Run[]>(`${base}/runs`),
          api<Pull[]>(`${base}/pulls`),
          api<ActivityItem[]>(`${base}/activity`),
        ]);
        const projectName = projectNames.get(id);
        return {
          workflows: workflows.map((workflow) => ({ ...workflow, projectId: id, projectName })),
          runs: runs.map((run) => ({ ...run, projectId: id, projectName })),
          pulls: pulls.map((pull) => ({ ...pull, projectId: id, projectName })),
          activity: activity.map((item) => ({ ...item, projectName })),
        };
      })), api<Bootstrap>(`/api/bootstrap?workspace=${encodeURIComponent(scope)}`)]);
      if (!isCurrent()) return;
      if (metadataResult.status === "fulfilled") setProjects(metadataResult.value.projects);
      if (dataResult.status === "rejected") throw dataResult.reason;
      const responses = dataResult.value;
      if (selectedId === "all") {
        setAllOverview({
          runs: responses.flatMap((result) => result.runs),
          pulls: responses.flatMap((result) => result.pulls),
        });
        setDataset({ workflows: responses.flatMap((result) => result.workflows), runs: responses.flatMap((result) => result.runs), pulls: responses.flatMap((result) => result.pulls), activity: responses.flatMap((result) => result.activity) });
      } else {
        setDataset(responses[0] ?? emptyData);
        setAllOverview({ runs: responses[0]?.runs ?? [], pulls: responses[0]?.pulls ?? [] });
      }
      const failure = syncFailure ?? (metadataResult.status === "rejected" ? metadataResult.reason : undefined);
      setDataLoad({ key: dataKey, status: failure ? "error" : "ready", loadedAt: new Date().toISOString(), message: failure ? failure instanceof Error ? failure.message : "Could not synchronize repository data." : "" });
    } catch (reason) {
      if (isCurrent()) setDataLoad((current) => ({ key: dataKey, status: "error", loadedAt: current.key === dataKey ? current.loadedAt : null, message: reason instanceof Error ? reason.message : "Could not load repository data." }));
    }
  }, [auth?.connected, dataKey, demo, projectIds, projectNames, selectedId, workspaceReady]);
  const workspaceRefresh = useMemo(() => createRefreshQueue(readWorkspace), [readWorkspace]);
  const loadWorkspace = workspaceRefresh.request;

  useEffect(() => { if (!__TALOS_STATIC_DEMO__) void fetchAuth().catch(() => {}); }, [fetchAuth]);
  useEffect(() => {
    if (!startupError || !startupRetryable || demo) return;
    const retry = () => { if (document.visibilityState === "visible") void fetchAuth().catch(() => {}); };
    const timer = setInterval(retry, 5000);
    window.addEventListener("online", retry);
    window.addEventListener("focus", retry);
    document.addEventListener("visibilitychange", retry);
    return () => { clearInterval(timer); window.removeEventListener("online", retry); window.removeEventListener("focus", retry); document.removeEventListener("visibilitychange", retry); };
  }, [startupError, startupRetryable, demo, fetchAuth]);
  useEffect(() => {
    let current = true;
    setAIStatus(null);
    if (demo || !auth?.connected) return;
    void api<AIConfigurationStatus>("/api/settings/ai").then((status) => { if (current) setAIStatus(status); }).catch(() => {});
    return () => { current = false; };
  }, [auth?.connected, auth?.login, demo]);
  useEffect(() => {
    assistantRequest.current++;
    setAssistantAnswer(""); setAIAnswer(null); setAssistantError(""); setAssistantBusy(false);
  }, [workspace?.id, selectedId, selectedRun?.id, demo]);
  useEffect(() => {
    if (__TALOS_STATIC_DEMO__) return;
    const url = new URL(window.location.href);
    const setup = url.searchParams.get("setup");
    const connection = url.searchParams.get("connection");
    const installation = url.searchParams.get("installation");
    if (setup === "connected") setNotice({ message: "GitHub App configured. Account login is ready." });
    else if (setup === "failed") setError("GitHub App setup could not be completed. The server administrator can try again from GitHub administration.");
    if (connection === "cancelled") setError("GitHub sign-in was canceled. You can try again whenever you’re ready.");
    else if (connection === "expired") setError("Your sign-in link expired. Continue with GitHub to start again.");
    else if (connection === "failed") setError("GitHub sign-in could not be completed. Try again or check the GitHub App configuration.");
    else if (connection === "unavailable") setError("GitHub sign-in hasn’t been enabled on this server yet.");
    if (installation === "updated") setNotice({ message: "GitHub repository access updated. Choose repositories to add to your workspace." });
    if (setup || connection || installation) {
      ["setup", "connection", "installation"].forEach((key) => url.searchParams.delete(key));
      window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);
  useEffect(() => {
    if (loading || demo || adminSetup || !auth?.connected || !workspace || !resumeRepositorySetup.current) return;
    resumeRepositorySetup.current = false;
    setAddOpen(true);
  }, [adminSetup, auth?.connected, demo, loading, workspace]);
  useEffect(() => { void workspaceRefresh.request(); return workspaceRefresh.cancelPending; }, [workspaceRefresh]);
  useEffect(() => {
    document.title = adminSetup ? `GitHub administration · ${APP_NAME}` : !auth?.connected && !demo ? `${APP_NAME} · ${APP_TAGLINE}` : !workspaceReady ? `Account setup · ${APP_NAME}` : `${view === "pulls" ? "Pull requests" : view[0]!.toUpperCase() + view.slice(1)} · ${APP_NAME}`;
  }, [adminSetup, auth?.connected, demo, view, workspaceReady]);
  useEffect(() => {
    if (!workspaceReady || adminSetup) return;
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && (event.target.matches("input, textarea, select") || event.target.isContentEditable);
      if (((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") || (event.key === "/" && !typing)) {
        if (document.querySelector('[role="dialog"]')) return;
        event.preventDefault();
        setCommandOpen(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [adminSetup, workspaceReady]);

  useEffect(() => {
    if (signingOut || demo || !auth?.connected || !workspaceReady) return;
    const events = new EventSource("/events");
    const refresh = () => { void loadWorkspace(); };
    events.addEventListener("connected", refresh);
    events.addEventListener("sync", refresh);
    events.addEventListener("reconcile", refresh); // Support servers running the earlier event name.
    events.addEventListener("reconciled", refresh);
    events.addEventListener("sync-error", refresh);
    events.addEventListener("manual-sync", refresh);
    events.addEventListener("project-added", refresh);
    events.addEventListener("dispatch", refresh);
    events.addEventListener("cancel", refresh);
    events.addEventListener("rerun", refresh);
    events.addEventListener("rerun-failed", refresh);
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadWorkspace(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      events.close();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [auth?.connected, demo, loadWorkspace, workspaceReady, signingOut]);

  useEffect(() => {
    if (!selectedRun || demo || !selectedRunProject) {
      setRunDetails(null);
      setRunLoading(false);
      return;
    }
    let current = true;
    setRunLoading(true);
    api<{ run: JsonRecord; jobs: JsonRecord[]; attempts?: { attempt: number; status?: unknown; conclusion?: unknown }[]; attemptsTruncated?: boolean }>(`/api/projects/${encodeURIComponent(selectedRunProject.id)}/runs/${selectedRun.id}`)
      .then((details) => { if (current) setRunDetails(details); })
      .catch((reason: unknown) => { if (current) setError(reason instanceof Error ? reason.message : "Could not load run details."); })
      .finally(() => { if (current) setRunLoading(false); });
    return () => { current = false; };
  }, [demo, selectedRun, selectedRunProject]);

  const refresh = async (hard = false) => {
    setBusy(true);
    try { await loadWorkspace(hard); } finally { setBusy(false); }
  };
  const selectWorkspace = async (id: string) => {
    dataRequest.current++;
    setSwitchingWorkspace(true);
    try {
      const bootstrap = await api<Bootstrap>(`/api/bootstrap?workspace=${encodeURIComponent(id)}`);
      applyBootstrap(bootstrap);
      setDemo(false); setSelectedId("all"); setView("overview"); setSearch(""); setError(""); setSelectedRun(null); setDrawer(null);
    } finally { setSwitchingWorkspace(false); }
  };
  const createWorkspace = async (name: string) => {
    const result = await api<{ workspace: Workspace }>("/api/workspaces", { method: "POST", body: JSON.stringify({ name }) });
    await selectWorkspace(result.workspace.id);
    setWorkspaceOpen(false);
    setAddOpen(true);
  };
  const renameWorkspace = async (name: string) => {
    if (!workspace) return;
    const { workspace: result } = await api<{ workspace: Workspace }>(`/api/workspaces/${encodeURIComponent(workspace.id)}`, { method: "PATCH", body: JSON.stringify({ name }) });
    setWorkspace(result); setWorkspaces((current) => current.map((item) => item.id === result.id ? result : item));
    setNotice({ message: "Workspace name saved." });
  };
  const disconnectProject = async (id: string) => {
    await api(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
    dataRequest.current++;
    setDataset(emptyData); setAllOverview({ runs: [], pulls: [] }); setSelectedId("all"); setSelectedRun(null);
    await fetchAuth();
  };
  const clearSignedOutSession = useCallback(() => {
    clearBrowserLogs();
    dataRequest.current++;
    accountLogin.current = ""; setWorkspaceScope("");
    setAuth((current) => current ? { ...current, connected: false, login: null } : null);
    setWorkspace(null); setWorkspaces([]); setProjects([]); setDataset(emptyData); setAllOverview({ runs: [], pulls: [] });
    setDemo(false); setSelectedId("all"); setView("overview"); setSelectedRun(null); setError(""); setNotice(null); setDrawer(null);
    setAddOpen(false); setWorkspaceOpen(false); setSetupOpen(false);
    setRunDetails(null); setDispatchWorkflow(null); setBranches([]); setEnvironments([]);
    setAIStatus(null); setAIAnswer(null); setAssistantAnswer(""); setAssistantQuestion(""); setAssistantError(""); setAssistantBusy(false);
  }, []);
  const completeSignOut = useCallback(() => { clearBrowserLogs(); window.location.replace("/"); }, []);
  const signOut = async () => {
    if (logoutStarted.current) return;
    logoutStarted.current = true;
    setAuthRedirectEnabled(false); onLeaving(true);
    dataRequest.current++; assistantRequest.current++;
    setDrawer(null); setCommandOpen(false); setSelectedRun(null);
    setAddOpen(false); setWorkspaceOpen(false); setSetupOpen(false);
    setSigningOut(true);
  };
  const showRun = (run: Run) => { setSelectedRun(run); setRunDetails(null); };
  const runAction = async (run: Run, action: "cancel" | "rerun" | "rerun-failed") => {
    if (demo) {
      setError("Demo mode is read-only. This action was not sent to GitHub.");
      return;
    }
    const label = action === "rerun-failed" ? "rerun failed jobs" : action;
    if (!window.confirm(`Confirm ${label} for ${selectedProjectName} run #${run.run_number}? GitHub will record this action.`)) return;
    const project = projects.find((item) => item.id === run.projectId) ?? activeProject;
    if (!project) {
      setError("Select the repository for this run before requesting a GitHub action.");
      return;
    }
    try {
      await api(`/api/projects/${encodeURIComponent(project.id)}/runs/${run.id}/${action}`, { method: "POST" });
      await loadWorkspace();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "GitHub did not accept the requested action.");
    }
  };
  const openDispatch = async (workflow: WorkflowDefinition) => {
    setDispatchWorkflow(workflow);
    setBranches([]);
    setEnvironments([]);
    const project = projects.find((item) => item.id === workflow.projectId) ?? activeProject;
    if (demo || !project) return;
    setBranchLoading(true);
    try {
      setBranches(await api<string[]>(`/api/projects/${encodeURIComponent(project.id)}/branches`));
      if (workflow.inputs.some((input) => input.type === "environment")) {
        setEnvironments(await api<string[]>(`/api/projects/${encodeURIComponent(project.id)}/environments`));
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load branches.");
    } finally {
      setBranchLoading(false);
    }
  };
  const submitDispatch = async (ref: string, inputs: Record<string, string | boolean>) => {
    const project = dispatchWorkflow ? projects.find((item) => item.id === dispatchWorkflow.projectId) ?? activeProject : activeProject;
    if (!dispatchWorkflow || !project || demo) return;
    const confirmInputs = Object.entries(inputs).map(([key, value]) => `${key}: ${String(value)}`).join("\n");
    if (!window.confirm(`Launch "${dispatchWorkflow.name}" on ${ref}?${confirmInputs ? `\n\n${confirmInputs}` : ""}\n\nGitHub Actions will create the run.`)) return;
    try {
      const result = await api<{ message: string }>(`/api/projects/${encodeURIComponent(project.id)}/workflows/${encodeURIComponent(dispatchWorkflow.id)}/dispatch`, {
        method: "POST", body: JSON.stringify({ ref, inputs }),
      });
      setDispatchWorkflow(null);
      setNotice({ message: result.message });
      setView("executions");
      await loadWorkspace();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Workflow dispatch failed.");
    }
  };
  const prepareDispatchPR = async (workflow: WorkflowDefinition) => {
    const project = projects.find((item) => item.id === workflow.projectId) ?? activeProject;
    if (!project || demo) return;
    const confirmed = window.confirm(`Prepare a reviewable GitHub pull request for "${workflow.name}"?\n\nTalos will create a branch from ${project.defaultBranch}, add only workflow_dispatch to ${workflow.path}, and open a PR. The default branch will not be changed.`);
    if (!confirmed) return;
    try {
      const result = await api<{ number: number; url: string; branch: string }>(`/api/projects/${encodeURIComponent(project.id)}/workflows/${encodeURIComponent(workflow.id)}/prepare-dispatch-pr`, { method: "POST" });
      setNotice({ message: `Reviewable PR #${result.number} is open from ${result.branch}. The default branch was not changed.`, url: result.url });
      await loadWorkspace();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not prepare the workflow change.");
    }
  };
  const answerQuestion = async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || assistantBusy) return;
    setAssistantError(""); setAIAnswer(null);
    if (!demo && aiStatus?.enabled) {
      const requestId = ++assistantRequest.current;
      setAssistantBusy(true); setAssistantAnswer("");
      try {
        const result = await api<AIAssistantAnswer>("/api/assistant/answer", { method: "POST", body: JSON.stringify({ question, projectId: selectedRun?.projectId ?? selectedId, ...(selectedRun ? { runId: selectedRun.id } : {}) }) });
        if (requestId === assistantRequest.current) { setAssistantAnswer(result.answer); setAIAnswer(result); setAssistantQuestion(""); }
      } catch (reason) { if (requestId === assistantRequest.current) setAssistantError(reason instanceof Error ? reason.message : "The AI request could not be completed."); }
      finally { if (requestId === assistantRequest.current) setAssistantBusy(false); }
      return;
    }
    const failed = displayRuns.find((run) => run.conclusion === "failure");
    const failingJob = selectedRun?.id === failed?.id ? runDetails?.jobs.find((job) => job.conclusion === "failure") : undefined;
    const failingStep = Array.isArray(failingJob?.steps) ? (failingJob.steps as JsonRecord[]).find((step) => step.conclusion === "failure") : undefined;
    const blockedPull = displayPulls.find((pull) => pull.checks?.some((check) => check.conclusion === "failure") || pull.mergeable === false);
    if (question.toLowerCase().includes("fail") && failed) {
      const jobEvidence = failingJob ? ` GitHub reports job "${asText(failingJob.name, "unnamed job")}" failed${failingStep ? ` at step "${asText(failingStep.name, "unnamed step")}"` : ""}.` : " Job-level details are not loaded; inspect GitHub before attributing a cause.";
      setAssistantAnswer(`Observed: ${failed.name ?? "Workflow"} run #${failed.run_number} on ${failed.head_branch ?? "unknown branch"} ended in failure (${shortSha(failed.head_sha)}), triggered ${relativeTime(failed.created_at)} by ${asText((failed.actor as JsonRecord | undefined)?.login, "an unknown actor")}.${jobEvidence} This is evidence, not proof of a root cause.`);
    } else if ((question.toLowerCase().includes("pr") || question.toLowerCase().includes("block")) && blockedPull) {
      const checks = blockedPull.checks?.filter((check) => check.conclusion === "failure").map((check) => asText(check.name, "failed check")) ?? [];
      setAssistantAnswer(`Observed: PR #${blockedPull.number} "${blockedPull.title}"${checks.length ? ` has failing checks: ${checks.join(", ")}` : ""}${blockedPull.mergeable === false ? " and GitHub reports merge conflicts." : ""}${blockedPull.mergeable === null ? " GitHub has not reported mergeability yet." : ""} Branch-protection requirements may not be visible to this App.`);
    } else {
      setAssistantAnswer(demo ? "Try asking about the failed execution or the blocked pull request in this sample workspace." : "Configure and enable an AI provider in Settings to ask questions about your workspace. I can still summarize synchronized GitHub facts about failed runs and blocked pull requests.");
    }
    setAssistantQuestion("");
  };
  const handleAsk = () => { void answerQuestion(assistantQuestion); };
  const switchView = (next: View, runFilter = "all") => {
    const settingsProjectId = demo ? demoProject.id : projects[0]?.id;
    if (next === "settings" && selectedId === "all" && settingsProjectId) setSelectedId(settingsProjectId);
    setView(next);
    setDrawer(null);
    setSelectedRun(null);
    setSearch("");
    setFilter(runFilter);
    if (runFilter !== "all") setTimeRange("all");
  };
  const selectProject = (id: string) => { setSelectedId(id); switchView("overview"); };
  const exitDemo = () => { dataRequest.current++; setError(""); setDemo(false); selectProject(projects[0]?.id ?? "all"); };
  const configureGitHub = () => { if (demo) exitDemo(); setSetupOpen(true); };
  const chooseRepositories = () => { setDrawer(null); if (demo) exitDemo(); if (!auth?.connected) return; if (workspace) setAddOpen(true); else setWorkspaceOpen(true); };
  const openDemo = (nextView: View = "overview", run?: Run, runFilter = "all") => {
    dataRequest.current++;
    setError(""); setNotice(null); setDemo(true); setSelectedId(demoProject.id); setView(nextView);
    setDrawer(null); setSearch(""); setFilter(runFilter); setTimeRange(runFilter === "all" ? "30d" : "all");
    setSelectedRun(run ?? null); setRunDetails(null);
    window.scrollTo(0, 0);
  };

  if (signingOut) return <LogoutScreen onConfirmed={clearSignedOutSession} onComplete={completeSignOut} />;
  if (loading) return <div className="boot-screen"><TalosMark loading /><span>Opening your workspace…</span></div>;
  if (startupError && !demo) return <StartupRecovery error={startupError} retryable={startupRetryable} busy={startupRetrying} onRetry={() => void fetchAuth().catch(() => {})} />;
  if (adminSetup) return <GitHubAdminSetup oauthConfigured={auth?.oauthConfigured ?? false} setupRequired={setupRequired.current} error={error} notice={notice?.message ?? ""} onConfigured={fetchAuth} />;
  if (!auth?.connected && !demo) return <Welcome loginSetup={auth && !auth.oauthConfigured ? auth.canConfigureLocally ? "local" : "admin" : null} error={error} notice={notice?.message ?? ""} onDemo={() => openDemo()} preview={
      <DeliveryPreview runs={demoRuns} pullCount={demoPulls.length} workflowCount={demoWorkflows.length} onExploreFailure={(runId) => openDemo("executions", demoRuns.find((run) => run.id === runId), "failure")} />
    } />;

  const runsForOverview = !dataAvailable ? [] : selectedId === "all" && !demo ? allOverview.runs : displayRuns;
  const pullsForOverview = !dataAvailable ? [] : selectedId === "all" && !demo ? allOverview.pulls : displayPulls;
  const nav: { id: View; label: string; icon: React.ReactNode }[] = [
    { id: "overview", label: "Overview", icon: <Activity size={17} /> },
    { id: "executions", label: "Executions", icon: <TerminalSquare size={17} /> },
    { id: "workflows", label: "Workflows", icon: <WorkflowIcon size={17} /> },
    { id: "pulls", label: "Pull requests", icon: <GitPullRequest size={17} /> },
    { id: "activity", label: "Activity", icon: <History size={17} /> },
    { id: "settings", label: "Settings", icon: <Settings2 size={17} /> },
  ];

  const accountDialogs = <>
    {addOpen && workspace && <RepositoryPicker firstRepository={projects.length === 0} onClose={() => setAddOpen(false)} onConfigure={configureGitHub} onConnected={async (count) => { await fetchAuth(); if (!workspaceReady) switchView("overview"); setNotice({ message: `${count} repositor${count === 1 ? "y" : "ies"} connected to your workspace.` }); }} appConfigured={auth?.appConfigured ?? false} installUrl={auth?.installUrl ?? null} />}
    {workspaceOpen && <WorkspaceDialog login={auth?.login ?? "GitHub"} onClose={() => setWorkspaceOpen(false)} onCreate={createWorkspace} />}
    {setupOpen && <GitHubSetupDialog onClose={() => setSetupOpen(false)} onConfigured={fetchAuth} />}
  </>;

  return <><AccountSetupGate demo={demo} workspace={workspace} projectCount={projects.length} appConfigured={auth?.appConfigured ?? false}
    login={auth?.login ?? "GitHub"} workspaces={workspaces} switchingWorkspace={switchingWorkspace} error={error} notice={notice?.message ?? ""}
    onHome={() => switchView("overview")} onCreate={createWorkspace} onSelect={selectWorkspace} onRepositories={chooseRepositories} onConfigure={configureGitHub} onSignOut={signOut}
    appearance={<ThemeSwitcher theme={theme} />} dialogs={null}>
    <div className="app-shell">
      <a className="skip-link" href="#workspace-content">Skip to content</a>
      <aside ref={mobileRef} className={`sidebar ${drawer === "mobile" ? "mobile-open" : ""}`} role={drawer === "mobile" ? "dialog" : undefined} aria-modal={drawer === "mobile" ? true : undefined} aria-label="Workspace navigation" tabIndex={-1}>
        <div className="brand"><button type="button" className="brand-home" onClick={() => switchView("overview")} aria-label={`${APP_NAME} overview`}><TalosMark /><span>{APP_NAME}</span></button><span className="brand-beta">BETA</span><IconButton label="Close menu" onClick={() => setDrawer(null)}><X size={18} /></IconButton></div>
        {!demo && <WorkspaceSwitcher workspace={workspace} workspaces={workspaces} busy={switchingWorkspace} onSelect={(id) => void selectWorkspace(id).catch((reason) => setError(reason instanceof Error ? reason.message : "Could not switch workspace."))} onCreate={() => { setDrawer(null); setWorkspaceOpen(true); }} />}
        {!__TALOS_STATIC_DEMO__ && <button className="sidebar-add" onClick={chooseRepositories}><Plus size={18} /><span>Add repositories</span></button>}
        <button className="sidebar-search" onClick={() => { setDrawer(null); setCommandOpen(true); }}><Search size={20} /><span>Search</span><kbd>⌘ K</kbd></button>
        <div className="side-label">WORKSPACE</div>
        <nav className="primary-nav" aria-label="Primary navigation">
          {nav.map((item) => <button key={item.id} aria-current={view === item.id ? "page" : undefined} className={view === item.id ? "nav-link selected" : "nav-link"} onClick={() => switchView(item.id)}>{item.icon}<span>{item.label}</span>{item.id === "pulls" && (selectedId === "all" ? pullsForOverview.length : displayPulls.length) > 0 && <span className="nav-count">{selectedId === "all" ? pullsForOverview.length : displayPulls.length}</span>}</button>)}
        </nav>
        <div className="side-label repository-label">REPOSITORIES</div>
        <ProjectPicker projects={demo ? [demoProject] : projects} selectedId={selectedId} name={selectedProjectName} onSelect={selectProject} />
        <div className="sidebar-projects">
          <button aria-label="All repositories" className={selectedId === "all" ? "project-row active" : "project-row"} onClick={() => selectProject("all")}>
            <span className="all-projects-icon"><GitFork size={15} /></span><span>All repositories</span>
          </button>
          {!demo && projects.filter((project) => project.id !== selectedId).map((project) => <button key={project.id} className="project-row" onClick={() => selectProject(project.id)}>
            <span className="project-dot" />{project.fullName}<span className={`mini-sync ${project.sync?.status === "error" ? "error" : ""}`} />
          </button>)}
        </div>
        <div className="sidebar-bottom">
          <button className="sidebar-utility" aria-label="Quick navigation" onClick={() => { setDrawer(null); setCommandOpen(true); }}><TerminalSquare size={18} /><span>Quick navigation</span><kbd>⌘ K</kbd></button>
          {!demo && <button className="demo-link" onClick={() => { setError(""); setDemo(true); setSelectedId(demoProject.id); setView("overview"); }}>Explore demo workspace <ArrowUpRight size={14} /></button>}
          {demo && <button className="demo-link" onClick={exitDemo}><ArrowRight size={17} /> Exit demo mode</button>}
          <div className="connection-card">
            <span className="account-avatar"><Initials name={demo ? "demo-user" : auth?.login ?? "GH"} /><i className={`connection-dot ${demo ? "demo" : "online"}`} /></span>
            <div><strong>{demo ? "Demo workspace" : "GitHub connected"}</strong><small>{demo ? "Read-only data" : `Signed in as @${auth?.login ?? "GitHub"}`}</small></div>
            <button className="connection-menu" aria-label="Connection options" onClick={() => switchView("settings")}><MoreHorizontal size={17} /></button>
          </div>
        </div>
      </aside>
      {drawer === "mobile" && <button aria-label="Close navigation" className="mobile-scrim" onClick={() => setDrawer(null)} />}

      <main className={`main-column view-${view}`} id="workspace-content" tabIndex={-1}>
        <header className="topbar">
          <button className="mobile-menu" aria-label="Open navigation" onClick={() => setDrawer("mobile")}><Menu size={19} /></button>
          <div className="breadcrumbs"><span>{selectedProjectName}</span><ChevronRight size={14} /><strong>{nav.find((item) => item.id === view)?.label}</strong></div>
          <button className="global-search" onClick={() => setCommandOpen(true)} aria-label="Search workspace"><Search size={16} /><span>Search workspace…</span><kbd>⌘ K</kbd></button>
          <div className="top-actions">
            <ThemeSwitcher theme={theme} />
            {demo && <span className="mode-pill"><CircleDashed size={13} /> DEMO DATA</span>}
            {!demo && <span className={`live-pill ${dataHasError ? "has-error" : currentDataLoad.status === "loading" ? "is-loading" : ""}`}><span /> {dataHasError ? "SYNC ISSUE" : currentDataLoad.status === "loading" ? "LOADING DATA" : "CONNECTED"}</span>}
            <IconButton label="Open workspace assistant" onClick={() => setDrawer(drawer === "assistant" ? null : "assistant")}><Sparkles size={16} /></IconButton>
            {!demo && <button className="icon-button" aria-label="Synchronize project" title="Synchronize project" disabled={busy || !projects.length} onClick={() => void refresh(true)}><RefreshCw size={17} className={busy ? "spin" : ""} /></button>}
            <span className="top-divider" />
            <button className="avatar-button" aria-label="Account settings" title={auth?.login ?? "Demo account"} onClick={() => switchView("settings")}><Initials name={demo ? "demo-user" : auth?.login ?? "GH"} /></button>
          </div>
        </header>
        <div className="workspace-scroll">
          {notice && <div className="success-notice" role="status"><CheckCircle2 size={16} /><span>{notice.message}</span>{notice.url && <a href={notice.url} target="_blank" rel="noreferrer">Open PR <ExternalLink size={12} /></a>}<button aria-label="Dismiss notification" onClick={() => setNotice(null)}><X size={14} /></button></div>}
          {error && <ErrorNotice text={error} onDismiss={() => setError("")} />}
          {demo && <div className="workspace-demo"><span><CircleDashed size={14} /><strong>Read-only demo</strong><span>Exploring with sample data</span></span>{!__TALOS_STATIC_DEMO__ && <button onClick={exitDemo}>Connect your GitHub <ArrowUpRight size={13} /></button>}</div>}
              <WorkspaceHeader available={dataAvailable} name={selectedProjectName} project={activeProject} runs={runsForOverview} pulls={pullsForOverview} workflows={displayWorkflows} projectCount={demo ? 1 : projects.length} onView={switchView} onAssistant={() => setDrawer("assistant")} />
              <nav className="workspace-tabs" aria-label="Repository views">{nav.map((item) => {
                const count = item.id === "executions" ? displayRuns.length : item.id === "workflows" ? displayWorkflows.length : item.id === "pulls" ? displayPulls.length : 0;
                return <button key={item.id} aria-current={view === item.id ? "page" : undefined} onClick={() => switchView(item.id)}>{item.label}{count > 0 && <span>{count}</span>}</button>;
              })}</nav>
              {!demo && (view !== "settings" || dataHasError) && <WorkspaceDataStatus view={view === "settings" ? "overview" : view} projects={scopedProjects} loading={currentDataLoad.status === "loading" || busy} loaded={dataAvailable} error={currentDataLoad.message} counts={{ workflows: displayWorkflows.length, runs: displayRuns.length, pulls: displayPulls.length, activity: dataAvailable ? dataset.activity.length : 0 }} onSync={() => void refresh(true)} onWorkflows={() => switchView("workflows")} onAccess={() => switchView("settings")} />}
              {(dataAvailable || view === "settings") && <>
              {view === "overview" && <Overview key={`${workspace?.id}:${selectedId}`} runs={runsForOverview} pulls={pullsForOverview} workflows={displayWorkflows} onView={switchView} onRun={showRun} onPull={(pull) => { if (__TALOS_STATIC_DEMO__) switchView("pulls"); else window.open(pull.html_url, "_blank", "noopener,noreferrer"); }} />}
              {view === "executions" && <Executions runs={displayRuns} search={search} setSearch={setSearch} filter={filter} setFilter={setFilter} timeRange={timeRange} setTimeRange={setTimeRange} onRun={showRun} />}
              {view === "workflows" && <Workflows workflows={displayWorkflows} demo={demo} onLaunch={(workflow) => void openDispatch(workflow)} onPrepare={(workflow) => void prepareDispatchPR(workflow)} onOpenRun={showRun} runs={displayRuns} />}
              {view === "pulls" && <PullRequests pulls={displayPulls} runs={displayRuns} onRun={showRun} />}
              {view === "activity" && <ActivityView activity={demo ? [
                { actor: "morgan", action: "CI failed", target: "Run #284", createdAt: demoRuns[0]?.created_at, source: "GitHub Actions", url: demoRuns[0]?.html_url },
                { actor: "jules", action: "CI successful", target: "Run #283", createdAt: demoRuns[1]?.created_at, source: "GitHub Actions", url: demoRuns[1]?.html_url },
                { actor: "morgan", action: "Opened pull request", target: "PR #128", createdAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(), source: "GitHub", url: demoPulls[0]?.html_url },
              ] : dataset.activity} />}
              {view === "settings" && <Settings project={activeProject} demo={demo} theme={theme} installUrl={auth?.installUrl ?? null} onSync={() => void refresh(true)} ai={<AIProviderSettings demo={demo} onChanged={(status) => { assistantRequest.current++; setAIStatus(status); setAIAnswer(null); setAssistantAnswer(""); setAssistantError(""); setAssistantBusy(false); }} />} account={<AccountSettings workspace={workspace} projects={projects} login={auth?.login ?? "GitHub"} demo={demo} appConfigured={auth?.appConfigured ?? false} onRename={renameWorkspace} onCreate={() => setWorkspaceOpen(true)} onSignOut={signOut} onConfigure={configureGitHub} onRepositories={chooseRepositories} onDisconnect={disconnectProject} onExitDemo={exitDemo} />} />}
              </>}
        </div>
      </main>
      {drawer === "assistant" && <button className="assistant-scrim" aria-label="Close workspace assistant" onClick={() => setDrawer(null)} />}
      <aside ref={assistantRef} className={`assistant-rail ${drawer === "assistant" ? "assistant-open" : ""}`} role={drawer === "assistant" ? "dialog" : undefined} aria-modal={drawer === "assistant" ? true : undefined} aria-label="Workspace assistant" tabIndex={-1}>
        <div className="assistant-head"><div className="assistant-title"><span className="assistant-icon"><Sparkles size={16} /></span><div><strong>Workspace assistant</strong><small>{!demo && aiStatus?.enabled ? "AI with GitHub context" : "GitHub evidence summary"}</small></div></div><IconButton label="Close assistant" onClick={() => setDrawer(null)}><X size={18} /></IconButton></div>
        <div className="assistant-context"><span className="context-label">CURRENT CONTEXT</span><strong>{selectedProjectName}</strong><span>{nav.find((item) => item.id === view)?.label}{selectedRun ? ` · Run #${selectedRun.run_number}` : ""}</span></div>
        {selectedRun && <Panel className="context-run"><div className="tiny-label">SELECTED EXECUTION</div><strong>{selectedRun.name ?? "Workflow"} #{selectedRun.run_number}</strong><StatusMark status={statusLabel(selectedRun)} /><span>{selectedRun.head_branch} · {shortSha(selectedRun.head_sha)}</span><button className="text-link" onClick={() => switchView("executions")}>Open execution details <ArrowRight size={13} /></button></Panel>}
        <div className="assistant-body">
          <div className="assistant-section-label"><Bot size={14} /> SUGGESTED QUESTIONS</div>
          {["Why did this execution fail?", "What is blocking this PR?", "What changed since the last green run?"].map((item) => <button key={item} className="suggestion" disabled={assistantBusy} onClick={() => void answerQuestion(item)}>{item}<ArrowUpRight size={13} /></button>)}
          <div className="assistant-section-label action-label"><Zap size={14} /> CONTEXTUAL ACTIONS</div>
          {displayRuns.find((run) => run.conclusion === "failure") && <button className="assistant-action" onClick={() => showRun(displayRuns.find((run) => run.conclusion === "failure")!)}><span><strong>Inspect failed execution</strong><small>{__TALOS_STATIC_DEMO__ ? "Review the sample run details" : "Open jobs and the GitHub log link"}</small></span><ArrowRight size={14} /></button>}
          {!__TALOS_STATIC_DEMO__ && displayPulls.find((pull) => pull.checks?.some((check) => check.conclusion === "failure") || pull.mergeable === false) && <button className="assistant-action" onClick={() => { const pull = displayPulls.find((item) => item.checks?.some((check) => check.conclusion === "failure") || item.mergeable === false); if (pull?.html_url) window.open(pull.html_url, "_blank", "noopener,noreferrer"); }}><span><strong>Open blocked pull request</strong><small>View its checks and merge status on GitHub</small></span><ExternalLink size={13} /></button>}
          {!__TALOS_STATIC_DEMO__ && displayWorkflows.find((workflow) => workflow.dispatchable) && <button className="assistant-action" onClick={() => { const workflow = displayWorkflows.find((item) => item.dispatchable); if (workflow) void openDispatch(workflow); }}><span><strong>Prepare a workflow run</strong><small>Review target, inputs, and expected GitHub action</small></span><ArrowRight size={14} /></button>}
          {assistantBusy && <div className="assistant-ai-loading" role="status"><LoaderCircle size={16} className="spin" /> Asking your AI provider…</div>}
          {assistantError && <div className="error-notice" role="alert"><AlertCircle size={16} /><span>{assistantError}</span></div>}
          {assistantAnswer && <div className="assistant-answer"><span className="fact-tag">{aiAnswer ? `AI RESPONSE · ${aiProviders.find((provider) => provider.id === aiAnswer.provider)?.name ?? aiAnswer.provider}` : "OBSERVED FACTS · NOT AI-GENERATED"}</span><p>{assistantAnswer}</p>{!__TALOS_STATIC_DEMO__ && (aiAnswer ? aiAnswer.sources.map((source, index) => <a key={source.url} href={source.url} target="_blank" rel="noreferrer">[{index + 1}] {source.label} <ExternalLink size={12} /></a>) : <>{(selectedRun?.html_url || displayRuns.find((run) => run.conclusion === "failure")?.html_url) && <a href={selectedRun?.html_url ?? displayRuns.find((run) => run.conclusion === "failure")?.html_url} target="_blank" rel="noreferrer">Supporting GitHub run <ExternalLink size={12} /></a>}{displayPulls.find((pull) => pull.checks?.some((check) => check.conclusion === "failure") || pull.mergeable === false)?.html_url && <a href={asText(displayPulls.find((pull) => pull.checks?.some((check) => check.conclusion === "failure") || pull.mergeable === false)?.html_url)} target="_blank" rel="noreferrer">Supporting pull request <ExternalLink size={12} /></a>}</>)}</div>}
          {!assistantAnswer && !assistantBusy && <div className="assistant-empty"><ShieldCheck size={19} /><p>Answers use synchronized GitHub context. Missing logs or code diffs are identified as unavailable; repository content is treated as untrusted data.</p></div>}
        </div>
        <form className="assistant-input" onSubmit={(event) => { event.preventDefault(); handleAsk(); }}>
          <input value={assistantQuestion} maxLength={4000} onChange={(event) => setAssistantQuestion(event.target.value)} placeholder="Ask about this workspace…" aria-label="Ask the workspace assistant" />
          <button disabled={!assistantQuestion.trim() || assistantBusy} aria-label="Send question">{assistantBusy ? <LoaderCircle size={15} className="spin" /> : <ArrowRight size={15} />}</button>
        </form>
        <div className="assistant-foot assistant-provider-settings"><span>{demo ? "Read-only demo · Observed facts" : aiStatus?.enabled ? `${aiProviders.find((provider) => provider.id === aiStatus.provider)?.name ?? "AI"} · ${aiStatus.model}` : "Observed facts · AI provider not enabled"}</span>{!__TALOS_STATIC_DEMO__ && <button className="text-link" onClick={() => switchView("settings")}><Settings2 size={12} /> Configure AI provider</button>}</div>
      </aside>

      {dispatchWorkflow && <DispatchModal workflow={dispatchWorkflow} branches={branches} environments={environments} branchLoading={branchLoading} defaultBranch={projects.find((item) => item.id === dispatchWorkflow.projectId)?.defaultBranch ?? activeProject?.defaultBranch ?? "main"} demo={demo} onClose={() => setDispatchWorkflow(null)} onSubmit={submitDispatch} />}
      {selectedRun && <RunDrawer run={selectedRun} details={runDetails} loading={runLoading} demo={demo} onClose={() => setSelectedRun(null)} onAction={(action) => void runAction(selectedRun, action)} />}
      {commandOpen && <CommandPalette onClose={() => setCommandOpen(false)} commands={[
        ...nav.map((item) => ({ id: item.id, label: item.label, detail: "Navigate", icon: item.icon, action: () => switchView(item.id) })),
        ...(demo ? [demoProject] : projects).map((project) => ({ id: `project-${project.id}`, label: project.fullName, detail: "Repository", icon: <Github size={17} />, action: () => selectProject(project.id) })),
        ...displayRuns.map((run) => ({ id: `run-${run.projectId}-${run.id}`, label: `${run.name ?? "Workflow"} #${run.run_number}`, detail: `${statusLabel(run)} · ${run.head_branch ?? ""} · ${shortSha(run.head_sha)} · ${run.projectName ?? ""} · ${asText(run.actor?.login)}`, icon: <TerminalSquare size={17} />, action: () => showRun(run) })),
        ...displayWorkflows.map((workflow) => ({ id: `workflow-${workflow.projectId}-${workflow.id}`, label: workflow.name, detail: `Workflow · ${workflow.path}`, icon: <WorkflowIcon size={17} />, action: () => switchView("workflows") })),
      ]} />}
    </div>
  </AccountSetupGate>{accountDialogs}</>;
}

function ProjectPicker({ projects, selectedId, name, onSelect }: { projects: Project[]; selectedId: string; name: string; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", closeOutside);
    return () => document.removeEventListener("mousedown", closeOutside);
  }, [open]);
  return <div className="project-picker" ref={ref} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }} onKeyDown={(event) => {
    if (event.key === "Escape") { event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      requestAnimationFrame(() => {
        const options = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>(".project-option") ?? []);
        const current = options.indexOf(document.activeElement as HTMLButtonElement);
        const next = current < 0 ? (event.key === "ArrowDown" ? 0 : options.length - 1) : (current + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
        options[next]?.focus();
      });
    }
  }}>
    <button ref={trigger} className="project-select" onClick={() => setOpen(!open)} aria-label="Switch project" aria-expanded={open} aria-controls="project-options">
      <span className="repo-glyph"><Github size={20} /></span><span className="project-select-text"><small>YOUR WORKSPACE</small><strong>{name}</strong></span><ChevronDown size={15} className="subtle-icon" />
    </button>
    {open && <div className="project-options" id="project-options" aria-label="Repositories"><div className="tiny-label">SWITCH REPOSITORY</div>{[{ id: "all", fullName: "All repositories" }, ...projects].map((project) => <button className="project-option" key={project.id} aria-pressed={selectedId === project.id} onClick={() => { onSelect(project.id); setOpen(false); trigger.current?.focus(); }}><GitFork size={16} /><span>{project.fullName}</span>{selectedId === project.id && <Check size={16} />}</button>)}</div>}
  </div>;
}

interface WorkspaceCommand { id: string; label: string; detail: string; icon: React.ReactNode; action: () => void }
function CommandPalette({ commands, onClose }: { commands: WorkspaceCommand[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const ref = useDialog<HTMLElement>(onClose);
  const visible = commands.filter((command) => `${command.label} ${command.detail}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 20);
  return <div className="modal-backdrop command-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={ref} className="command-palette" role="dialog" aria-modal="true" aria-labelledby="command-title" tabIndex={-1} onKeyDown={(event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>(".command-result") ?? []);
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = index < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1) : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }}>
      <h2 id="command-title" className="sr-only">Search workspace</h2>
      <div className="command-search"><Search size={21} /><input data-autofocus value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && visible[0]) { onClose(); visible[0].action(); } }} placeholder="Search pages, repositories, runs…" aria-label="Search pages, repositories, runs" /><IconButton label="Close search" onClick={onClose}><X size={18} /></IconButton></div>
      <div className="command-results"><div className="command-label" aria-live="polite">{query ? `${visible.length} matching results` : "QUICK NAVIGATION"}</div>{visible.length ? visible.map((command) => <button className="command-result" key={command.id} onClick={() => { onClose(); command.action(); }}><span className="command-icon">{command.icon}</span><span><strong>{command.label}</strong><small>{command.detail}</small></span><ArrowUpRight size={15} /></button>) : <EmptyState icon={<Search size={20} />} title="No results found" text="Try a workflow name, branch, run number, or commit." />}</div>
      <div className="command-footer"><span><kbd>↑</kbd><kbd>↓</kbd> navigate <kbd>↵</kbd> open</span><span><kbd>esc</kbd> close</span></div>
    </section>
  </div>;
}

function WorkspaceHeader({ available, name, project, projectCount, runs, pulls, workflows, onView, onAssistant }: {
  available: boolean; name: string; project: Project | null; projectCount: number; runs: Run[]; pulls: Pull[]; workflows: WorkflowDefinition[];
  onView: (view: View, filter?: string) => void; onAssistant: () => void;
}) {
  const active = runs.filter((run) => ["queued", "waiting", "in_progress"].includes(asText(run.status)));
  const failed = runs.filter((run) => run.conclusion === "failure");
  const completed = runs.filter((run) => run.status === "completed" && ["success", "failure"].includes(asText(run.conclusion)));
  const successful = completed.filter((run) => run.conclusion === "success").length;
  const passRate = completed.length ? Math.round(successful / completed.length * 100) : null;
  const attention = pulls.filter((pull) => pull.mergeable === false || pull.checks?.some((check) => check.conclusion === "failure"));
  return <div className="workspace-header">
    <div className="repository-heading">
      <span className="repository-avatar">{project ? <Github size={29} strokeWidth={1.5} /> : <GitFork size={28} strokeWidth={1.5} />}</span>
      <div className="repository-title-group">
        <div className="repository-title"><h1>{name}</h1><span className={`repo-health ${failed.length ? "attention" : runs.length ? "healthy" : "neutral"}`}><i />{failed.length ? "Needs attention" : runs.length ? "Looking good" : "Awaiting activity"}</span></div>
        <p>{project ? <><GitBranch size={13} /> {project.defaultBranch}<span>·</span></> : <>{projectCount} repositories<span>·</span></>}{available ? `${workflows.length} workflows` : "Awaiting workflow data"}<span>·</span>GitHub Actions</p>
      </div>
      <div className="repository-actions">
        <button className="assistant-trigger" onClick={onAssistant} aria-label="Ask about this repository" title="Repository evidence summary"><Sparkles size={18} /></button>
        {!__TALOS_STATIC_DEMO__ && project && <a className="button secondary repository-link" href={`https://github.com/${project.fullName}`} target="_blank" rel="noreferrer"><Github size={16} /> View repository <ArrowUpRight size={14} /></a>}
        <Button variant="primary" onClick={() => onView("workflows")}>{__TALOS_STATIC_DEMO__ ? <><WorkflowIcon size={15} /> Browse workflows</> : <><Play size={15} /> Run workflow</>}</Button>
      </div>
    </div>
    <div className="metric-grid">
      <Metric icon={<Activity size={16} />} label="Active executions" value={available ? String(active.length) : "—"} note={!available ? "Waiting for repository data" : !runs.length ? "No workflow runs yet" : active.length ? "Running or waiting" : "No runs in progress"} tone="blue" onClick={() => onView("executions", "active")} />
      <Metric icon={<AlertCircle size={16} />} label="Recent failures" value={available ? String(failed.length) : "—"} note={!available ? "Waiting for repository data" : !runs.length ? "No workflow runs yet" : failed.length ? "Ready to investigate" : "No failures reported"} tone={failed.length ? "red" : runs.length ? "green" : "blue"} onClick={() => onView("executions", "failure")} />
      <Metric icon={<GitPullRequest size={16} />} label="Open pull requests" value={available ? String(pulls.length) : "—"} note={!available ? "Waiting for repository data" : pulls.length ? `${attention.length} need attention` : "No open pull requests"} tone="violet" onClick={() => onView("pulls")} />
      <Metric icon={<CheckCircle2 size={16} />} label="Workflow pass rate" value={passRate === null ? "—" : `${passRate}%`} note={completed.length ? `From ${completed.length} successful or failed runs` : "No completed runs yet"} tone="blue" progress={passRate === null ? undefined : passRate} onClick={() => onView("executions")} />
    </div>
  </div>;
}

function Overview({ runs, pulls, workflows, onView, onRun, onPull }: {
  runs: Run[]; pulls: Pull[]; workflows: WorkflowDefinition[];
  onView: (view: View, filter?: string) => void; onRun: (run: Run) => void; onPull: (pull: Pull) => void;
}) {
  const [dismissedInsight, setDismissedInsight] = useState<string | null>(null);
  const sorted = [...runs].sort((a, b) => new Date(asText(b.created_at)).getTime() - new Date(asText(a.created_at)).getTime());
  const active = sorted.filter((run) => ["queued", "waiting", "in_progress"].includes(asText(run.status)));
  const failed = sorted.filter((run) => statusClass(statusLabel(run)) === "failure");
  const completed = sorted.filter((run) => run.status === "completed" && ["success", "failure"].includes(asText(run.conclusion)));
  const successful = completed.filter((run) => run.conclusion === "success");
  const passRate = completed.length ? Math.round(successful.length / completed.length * 100) : null;
  const history = sorted.slice(0, 6).reverse();
  const focusRuns = [...failed, ...active, ...sorted.filter((run) => !failed.includes(run) && !active.includes(run))].slice(0, 5);
  const latestFailure = failed[0];
  const blockedPull = pulls.find((pull) => pull.checks?.some((check) => check.conclusion === "failure") || pull.mergeable === false);
  const failedCheck = blockedPull?.checks?.find((check) => check.conclusion === "failure");
  const linkedRun = blockedPull ? sorted.find((run) => run.head_sha === asText(blockedPull.head?.sha) && (!blockedPull.projectId || run.projectId === blockedPull.projectId)) : undefined;
  const linkedPull = latestFailure ? pulls.find((pull) => asText(pull.head?.sha) === latestFailure.head_sha && (!latestFailure.projectId || pull.projectId === latestFailure.projectId)) : undefined;
  const insightRun = latestFailure ?? active[0];
  const insightKey = insightRun ? `run-${insightRun.id}` : `snapshot-${runs.length}-${workflows.length}`;
  const checks = pulls.flatMap((pull) => pull.checks ?? []);
  const passingChecks = checks.filter((check) => check.conclusion === "success").length;
  const checkRate = checks.length ? Math.round(passingChecks / checks.length * 100) : null;
  const timedRuns = sorted.filter((run) => run.status === "completed" && run.run_started_at && run.updated_at).map((run) => new Date(run.updated_at!).getTime() - new Date(run.run_started_at!).getTime()).filter((time) => Number.isFinite(time) && time >= 0);
  const averageSeconds = timedRuns.length ? Math.round(timedRuns.reduce((total, time) => total + time, 0) / timedRuns.length / 1000) : null;
  const averageDuration = averageSeconds === null ? "—" : averageSeconds < 60 ? `${averageSeconds}s` : `${Math.floor(averageSeconds / 60)}m ${averageSeconds % 60}s`;
  const blockerRun = blockedPull ? linkedRun : latestFailure;
  const hasBlocker = Boolean(blockedPull || latestFailure);
  const hasBlockerData = runs.length > 0 || pulls.length > 0;
  const inspectBlocker = () => {
    if (linkedRun) onRun(linkedRun);
    else if (blockedPull) onPull(blockedPull);
    else if (latestFailure) onRun(latestFailure);
  };

  return <div className="page-content overview-content">
    <div className="overview-dashboard">
      <div className="dashboard-main">
        <Panel className="delivery-health-card">
          <div className="dashboard-card-heading"><h2><Target size={20} /> Delivery health</h2><button className="text-link" onClick={() => onView("executions")}>Run history <ChevronRight size={14} /></button></div>
          <div className="delivery-score"><strong>{passRate === null ? "—" : `${passRate}%`}</strong><span>pass rate<small>{completed.length ? `Across ${completed.length} successful or failed runs` : "Waiting for execution history"}</small></span>{successful.length > 0 && <span className="delivery-score-note"><CheckCircle2 size={13} /> {successful.length} successful</span>}</div>
          {passRate !== null ? <div className="delivery-progress" role="progressbar" aria-label="Workflow pass rate" aria-valuenow={passRate} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${passRate}%` }} /></div> : <div className="delivery-progress" aria-hidden="true" />}
          {history.length ? <>
            <div className="run-history" style={{ "--history-count": history.length } as React.CSSProperties} aria-label="Recent runs, oldest to newest">
              {history.map((run) => {
                const tone = statusClass(statusLabel(run));
                return <button className={`run-history-step ${tone}`} key={run.id} aria-label={`Inspect ${run.name ?? "workflow"} #${run.run_number}: ${statusLabel(run)}`} onClick={() => onRun(run)}><span className="history-node" aria-hidden="true">{tone === "success" ? <Check size={13} /> : tone === "failure" ? <X size={13} /> : tone === "running" ? <span /> : <Clock3 size={12} />}</span><strong title={run.name}>{run.name ?? "Workflow"} <small>#{run.run_number}</small></strong><span className="history-outcome">{statusLabel(run)}</span></button>;
              })}
            </div>
            <div className="history-caption"><span>Recent workflow runs</span><span>Oldest to newest <ArrowRight size={11} /></span></div>
          </> : <div className="history-empty"><WorkflowIcon size={19} /><span>Your workflow history will appear here after the first synchronized run.</span></div>}
        </Panel>

        <Panel className="execution-focus-card">
          <div className="dashboard-card-heading"><h2><TerminalSquare size={20} /> Recent executions <span className="dashboard-heading-note">{active.length} active · {successful.length} successful</span></h2><button className="button secondary" onClick={() => onView("executions")}>View all <ArrowUpRight size={14} /></button></div>
          {focusRuns.length ? <div className="focus-run-list">{focusRuns.map((run) => <OverviewExecution key={run.id} run={run} onClick={() => onRun(run)} />)}</div> : <EmptyState icon={<TerminalSquare size={20} />} title="Ready for your first run" text="Workflow runs and their outcomes will appear after GitHub synchronizes." />}
          <div className="focus-card-footer"><button onClick={() => onView("workflows")}><WorkflowIcon size={13} /> {workflows.length} discovered workflows <ArrowUpRight size={12} /></button><button onClick={() => onView("pulls")}><GitPullRequest size={13} /> {pulls.length} open pull requests <ArrowUpRight size={12} /></button></div>
        </Panel>
      </div>

      <div className="dashboard-aside">
        {dismissedInsight !== insightKey && <Panel className="delivery-insight-card">
          <div className="insight-topline"><span className="insight-tag"><Sparkles size={12} /> Delivery signal</span><span><ChartNoAxesCombined size={12} /> GitHub data</span></div>
          <h2>{latestFailure ? "A failed run needs a closer look" : active.length ? "Your next delivery is in motion" : runs.length ? "No failed runs in this snapshot" : "Your next workflow starts here"}</h2>
          <p>{latestFailure ? <><strong>{latestFailure.name} #{latestFailure.run_number}</strong> failed on <code>{latestFailure.head_branch ?? "an unknown branch"}</code>. {linkedPull ? `The same commit is linked to PR #${linkedPull.number}. ` : ""}Review the available job details before retrying.</> : active.length ? <>{active.length} execution{active.length === 1 ? " is" : "s are"} running or waiting. Open a run to see the latest details from GitHub.</> : runs.length ? "There are no reported failures among your synchronized runs. Browse the execution history for individual outcomes." : <>{workflows.length} workflow{workflows.length === 1 ? " is" : "s are"} discovered. Review a workflow to see its triggers, jobs, and available inputs.</>}</p>
          <div className="insight-card-actions"><Button variant="primary" onClick={() => insightRun ? onRun(insightRun) : onView(runs.length ? "executions" : "workflows")}>{insightRun ? "Explore run" : runs.length ? "View history" : "View workflows"}</Button><button className="insight-dismiss" onClick={() => setDismissedInsight(insightKey)}>Dismiss insight</button></div>
        </Panel>}

        <Panel className="current-blocker-card">
          <div className="dashboard-card-heading"><h2><Flag size={19} /> Current blocker</h2><span className={`blocker-state ${hasBlocker ? "open" : hasBlockerData ? "clear" : "waiting"}`}><i />{hasBlocker ? "Open" : hasBlockerData ? "Clear" : "Awaiting data"}</span></div>
          {hasBlocker ? <>
            <div className="blocker-evidence"><Quote size={16} /><div><strong>{failedCheck ? asText(failedCheck.name, "A pull request check") : blockedPull?.mergeable === false ? "Merge conflicts reported" : `${latestFailure?.name ?? "Workflow"} #${latestFailure?.run_number} ended in failure`}</strong><p>{blockedPull ? <>PR #{blockedPull.number} · {blockedPull.title}</> : <>{latestFailure?.head_branch} · {relativeTime(latestFailure?.created_at)}</>}</p></div></div>
            <div className="blocker-next-step"><span><Sparkles size={12} /> Next step <small>Based on GitHub status</small></span><p>{blockerRun ? `Inspect run #${blockerRun.run_number} for available jobs and steps.` : "Open the pull request to review the reported checks."}{blockedPull?.mergeable === false ? " GitHub also reports merge conflicts." : ""}</p></div>
            <button className="text-link blocker-inspect" onClick={inspectBlocker}>{blockerRun ? statusClass(statusLabel(blockerRun)) === "failure" ? "Inspect failure" : "Inspect run" : "Open pull request"}<ArrowUpRight size={13} /></button>
          </> : hasBlockerData ? <div className="blocker-clear"><ShieldCheck size={20} /><p>No failed runs or merge conflicts are reported in the current snapshot.</p></div> : <EmptyState icon={<CircleDashed size={18} />} title="No run or pull request data yet" text="Blocker status will appear after a workflow runs or a pull request is discovered." />}
        </Panel>

        <Panel className="repository-signals-card">
          <div className="dashboard-card-heading"><h2><Activity size={19} /> Repository signals</h2></div>
          <div className="repository-signals">
            <SignalMetric label="Workflow pass rate" value={passRate === null ? "—" : `${passRate}%`} progress={passRate} />
            <SignalMetric label="PR checks passing" value={checkRate === null ? "—" : `${checkRate}%`} progress={checkRate} />
            <SignalMetric label="Average run time" value={averageDuration} />
          </div>
          <div className="signals-footnote">{checks.length} reported PR check{checks.length === 1 ? "" : "s"} · {timedRuns.length} run{timedRuns.length === 1 ? "" : "s"} with timing data</div>
        </Panel>
      </div>
    </div>
    <div className="page-footnote"><LockKeyhole size={13} /> GitHub runs your workflows. Talos keeps the context together.</div>
  </div>;
}

function OverviewExecution({ run, onClick }: { run: Run; onClick: () => void }) {
  const tone = statusClass(statusLabel(run));
  return <button className={`focus-execution ${tone}`} onClick={onClick}>
    <span className="focus-run-icon" aria-hidden="true">{tone === "success" ? <Check size={13} /> : tone === "failure" ? <X size={13} /> : tone === "running" ? <LoaderCircle size={13} className="spin" /> : <Clock3 size={13} />}</span>
    <span className="focus-run-title"><strong>{run.name ?? "Workflow"} <small>#{run.run_number}</small></strong><span><GitBranch size={11} />{run.head_branch ?? "Unknown branch"}<span>·</span>{shortSha(run.head_sha)}</span></span>
    <span className="focus-run-time"><span>{relativeTime(run.created_at)}</span><small>{runDuration(run)}</small></span>
    <StatusMark status={statusLabel(run)} />
  </button>;
}

function SignalMetric({ label, value, progress }: { label: string; value: string; progress?: number | null }) {
  return <div className="repository-signal"><span>{label}</span><strong>{progress !== undefined && progress !== null && <span className="signal-progress" role="progressbar" aria-label={label} aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${progress}%` }} /></span>}{value}</strong></div>;
}

function Metric({ icon, label, value, note, tone, progress, onClick }: { icon: React.ReactNode; label: string; value: string; note: string; tone: string; progress?: number; onClick: () => void }) {
  return <button className="metric-card" onClick={onClick}><span className="metric-label">{label}</span><span className="metric-main"><strong className="metric-value">{value}</strong>{progress !== undefined ? <span className="metric-progress" aria-hidden="true"><span style={{ width: `${progress}%` }} /></span> : <span className={`metric-icon ${tone}`}>{icon}</span>}</span><span className="metric-note">{note}</span></button>;
}

function EmptyState({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return <div className="empty-state"><span className="empty-state-icon">{icon}</span><strong>{title}</strong><p>{text}</p></div>;
}
function ExecutionRow({ run, onClick }: { run: Run; onClick: () => void }) {
  return <button className="execution-row" onClick={onClick}><span className="workflow-cell"><span className={`run-state-icon ${statusClass(statusLabel(run))}`}>{statusClass(statusLabel(run)) === "success" ? <Check size={15} /> : statusClass(statusLabel(run)) === "failure" ? <X size={15} /> : statusClass(statusLabel(run)) === "running" ? <LoaderCircle size={15} /> : <Clock3 size={15} />}</span><span><strong>{run.name ?? "Workflow"} <small>#{run.run_number}</small></strong><span className="cell-sub"><GitBranch size={12} />{run.head_branch ?? "—"} <span>·</span>{shortSha(run.head_sha)}</span></span></span><span className="actor-cell"><Initials name={asText((run.actor as JsonRecord | undefined)?.login, "gh")} />{asText((run.actor as JsonRecord | undefined)?.login, "GitHub")}</span><span><StatusMark status={statusLabel(run)} /></span><span className="time-cell">{relativeTime(run.created_at)}</span><span className="duration-cell">{runDuration(run)}</span><ChevronRight size={14} className="subtle-icon" /></button>;
}

function ExecutionTableHeader() {
  return <div className="table-header"><span>Workflow / branch</span><span>Triggered by</span><span>Status</span><span>Started</span><span>Duration</span><span /></div>;
}

function Executions({ runs, search, setSearch, filter, setFilter, timeRange, setTimeRange, onRun }: { runs: Run[]; search: string; setSearch: (value: string) => void; filter: string; setFilter: (value: string) => void; timeRange: string; setTimeRange: (value: string) => void; onRun: (run: Run) => void }) {
  const elapsed = timeRange === "24h" ? 24 * 60 * 60_000 : timeRange === "7d" ? 7 * 24 * 60 * 60_000 : timeRange === "30d" ? 30 * 24 * 60 * 60_000 : 0;
  const cutoff = elapsed ? Date.now() - elapsed : 0;
  const visible = runs.filter((run) => {
    const pullNumbers = Array.isArray(run.pull_requests) ? run.pull_requests.map((pull) => isRecord(pull) ? pull.number : "").join(" ") : "";
    const text = [run.name, `#${run.run_number}`, run.id, run.projectName, run.head_branch, run.head_sha, run.event, pullNumbers, (run.actor as JsonRecord | undefined)?.login].join(" ").toLowerCase();
    return (!search.trim() || text.includes(search.trim().toLowerCase()))
      && (filter === "all" || (filter === "active" && ["in_progress", "queued", "waiting"].includes(asText(run.status))) || run.status === filter || run.conclusion === filter)
      && (!cutoff || new Date(asText(run.created_at)).getTime() >= cutoff);
  }).sort((a, b) => new Date(asText(b.created_at)).getTime() - new Date(asText(a.created_at)).getTime());
  const options: Record<string, string> = { all: "All statuses", active: "All active", in_progress: "Running", queued: "Queued", waiting: "Waiting", success: "Successful", failure: "Failed", cancelled: "Canceled", skipped: "Skipped", timed_out: "Timed out", action_required: "Action required", neutral: "Neutral" };
  return <div className="page-content">
    <div className="page-heading"><div><div className="eyebrow">GITHUB ACTIONS</div><h2>Executions</h2><p>Every attempt, with branch, commit, event, and current outcome.</p></div><div className="heading-actions"><span className="sync-label"><span /> {runs.length} synchronized runs</span></div></div>
    <Panel className="table-panel">
      <div className="table-toolbar"><div className="search-field"><Search size={16} /><input placeholder="Search runs, branches, commits, PRs…" value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Search executions" />{search && <IconButton label="Clear search" onClick={() => setSearch("")}><X size={14} /></IconButton>}</div><label className="filter-field"><ListFilter size={15} /><span>Status</span><select value={filter} onChange={(event) => setFilter(event.target.value)} aria-label="Filter by status">{Object.entries(options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><ChevronDown size={14} /></label><label className="filter-field"><Clock3 size={14} /><span>Time</span><select value={timeRange} onChange={(event) => setTimeRange(event.target.value)} aria-label="Filter by time range"><option value="24h">Last 24 hours</option><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="all">Any time</option></select><ChevronDown size={14} /></label><span className="table-count" role="status">{visible.length} of {runs.length} runs</span></div>
      <div className="execution-table"><ExecutionTableHeader />
        {visible.length ? visible.map((run) => <ExecutionRow key={run.id} run={run} onClick={() => onRun(run)} />) : <div className="table-empty"><EmptyState icon={<Search size={18} />} title={runs.length ? "No matching executions" : "No executions yet"} text={runs.length ? "Try another search or clear your filters to see all runs." : "Run a workflow on GitHub or from Workflows, then synchronize to see its progress and outcome."} />{runs.length > 0 && <Button onClick={() => { setSearch(""); setFilter("all"); setTimeRange("all"); }}>Clear all filters <X size={14} /></Button>}</div>}
      </div>
    </Panel>
    <div className="page-footnote"><Clock3 size={14} /> Status is reconciled from GitHub Actions. Queued and waiting are distinct from running; logs may only be available after a job completes.</div>
  </div>;
}

function Workflows({ workflows, demo, onLaunch, onPrepare, onOpenRun, runs }: { workflows: WorkflowDefinition[]; demo: boolean; onLaunch: (workflow: WorkflowDefinition) => void; onPrepare: (workflow: WorkflowDefinition) => void; onOpenRun: (run: Run) => void; runs: Run[] }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const sortedRuns = [...runs].sort((a, b) => new Date(asText(b.created_at)).getTime() - new Date(asText(a.created_at)).getTime());
  const visible = workflows.filter((workflow) => `${workflow.name} ${workflow.path} ${workflow.projectName ?? ""} ${workflow.triggers.join(" ")}`.toLowerCase().includes(query.toLowerCase()));
  return <div className="page-content">
    <div className="page-heading"><div><div className="eyebrow">DECLARED IN .GITHUB/WORKFLOWS</div><h2>Workflows</h2><p>Definitions come from repository YAML. Runtime outcomes are shown separately in executions.</p></div><Button variant="primary" disabled={!workflows.some((workflow) => workflow.dispatchable) || demo} title={demo ? "Demo actions are not sent to GitHub" : "Launch the first workflow with workflow_dispatch"} onClick={() => { const eligible = workflows.find((workflow) => workflow.dispatchable); if (eligible) onLaunch(eligible); }}><Play size={14} /> Run workflow <ChevronDown size={14} /></Button></div>
    <div className="workflow-intro"><Code2 size={16} /><span>Expressions and runtime-dependent values are shown as declared—not guessed. Reusable workflow references are linked where GitHub makes them accessible.</span><span className="demo-disclaimer">{demo ? "DEMO · FIXTURE DEFINITIONS" : "SOURCE OF TRUTH · GITHUB YAML"}</span></div>
    <div className="workflow-toolbar"><div className="search-field"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a workflow…" aria-label="Search workflows" /></div><span>{visible.length} definitions</span></div>
    <div className="workflow-list">
      {visible.length ? visible.map((workflow) => {
        const workflowKey = `${workflow.projectId ?? ""}:${workflow.id}`;
        const isExpanded = expanded === workflowKey;
        const linkedRun = sortedRuns.find((run) => String(run.workflow_id) === workflow.id && (!workflow.projectId || run.projectId === workflow.projectId));
        return <Panel key={workflowKey} className="workflow-card">
          <div className="workflow-card-top"><span className="workflow-card-icon"><WorkflowIcon size={18} /></span><div className="workflow-title"><h3>{workflow.name}</h3><span>{workflow.path}</span></div>{workflow.projectName && <span className="workflow-repository">{workflow.projectName}</span>}<span className={`dispatch-tag ${workflow.dispatchable ? "can-dispatch" : ""}`}>{workflow.dispatchable ? <><Play size={11} /> MANUAL DISPATCH</> : <><Zap size={11} /> AUTOMATIC ONLY</>}</span>{workflow.dispatchable && <Button variant="primary" disabled={demo} title={demo ? "Demo actions are not sent to GitHub" : "Launch with declared workflow inputs"} onClick={() => onLaunch(workflow)}><Play size={13} /> Run</Button>}<IconButton label={isExpanded ? "Collapse definition" : "Expand definition"} onClick={() => setExpanded(isExpanded ? null : workflowKey)}>{isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</IconButton></div>
          <p className="workflow-description">{workflow.description}</p>
          <div className="workflow-card-meta"><span className="meta-label">TRIGGERS</span>{workflow.triggers.map((trigger) => <span className="trigger-chip" key={trigger}>{trigger}</span>)}{workflow.triggers.length === 0 && <span className="trigger-chip muted">No triggers found</span>}<span className="meta-spacer" /><span className="job-count">{workflow.jobs.length} jobs</span>{workflow.inputs.length > 0 && <span className="input-count">{workflow.inputs.length} input{workflow.inputs.length === 1 ? "" : "s"}</span>}</div>
          {!workflow.dispatchable && <div className="automatic-note"><AlertCircle size={14} /><span>This workflow has no <code>workflow_dispatch</code> trigger. It runs only for: {workflow.triggers.filter((trigger) => trigger !== "workflow_call").join(", ") || "a reusable-workflow call"}. Talos can propose the trigger on a new branch for review.</span><Button disabled={demo} title={demo ? "Demo mode is read-only" : "Create a branch and open a reviewable pull request"} onClick={() => onPrepare(workflow)}>Prepare PR <ArrowUpRight size={12} /></Button></div>}
          {isExpanded && <WorkflowDetails workflow={workflow} linkedRun={linkedRun} onOpenRun={onOpenRun} />}
        </Panel>;
      }) : <Panel className="table-empty"><EmptyState icon={<WorkflowIcon size={18} />} title={query ? "No matching workflows" : "No workflow definitions found"} text={query ? "Try another name, path, or trigger." : "Add a workflow in .github/workflows on the default branch, then synchronize your repository."} />{query && <Button onClick={() => setQuery("")}>Clear search <X size={14} /></Button>}</Panel>}
    </div>
  </div>;
}

function WorkflowDetails({ workflow, linkedRun, onOpenRun }: { workflow: WorkflowDefinition; linkedRun?: Run; onOpenRun: (run: Run) => void }) {
  return <div className="workflow-details">
    <div className="definition-grid">
      <div><div className="tiny-label">JOBS & DEPENDENCIES</div>{workflow.jobs.map((job, index) => <div key={job.id} className="job-definition"><span className="job-index">{String(index + 1).padStart(2, "0")}</span><div><strong>{job.name}</strong><small>{job.needs.length ? `Needs ${job.needs.join(", ")}` : "No declared dependencies"} · runs-on: {typeof job.runsOn === "string" ? job.runsOn : JSON.stringify(job.runsOn ?? "unspecified")}</small>{job.condition && <small className="expression">if: {job.condition}</small>}{job.matrix !== undefined && <small className="expression">matrix: {JSON.stringify(job.matrix)}</small>}{job.reusableWorkflow && <small>Reusable workflow: <code>{job.reusableWorkflow}</code></small>}<div className="step-list">{job.steps.map((step, stepIndex) => <span key={`${job.id}-${stepIndex}`}><i />{step.name}{step.uses && <code>{step.uses}</code>}</span>)}</div></div></div>)}</div>
      <div><div className="tiny-label">MANUAL DISPATCH INPUTS</div>{workflow.inputs.length ? workflow.inputs.map((input) => <div key={input.name} className="declared-input"><div><strong>{input.name}</strong><span className="input-type">{input.type}</span>{input.required && <span className="required-tag">required</span>}</div><p>{input.description ?? "No description declared."}</p>{input.default !== undefined && <small>Default: <code>{String(input.default)}</code></small>}{input.options && <small>Options: {input.options.join(", ")}</small>}</div>) : <div className="not-declared">No manual input fields declared.</div>}
        {workflow.reusableInputs.length > 0 && <><div className="tiny-label">REUSABLE WORKFLOW INPUTS</div>{workflow.reusableInputs.map((input) => <div key={`call-${input.name}`} className="declared-input"><div><strong>{input.name}</strong><span className="input-type">{input.type}</span>{input.required && <span className="required-tag">required</span>}</div><p>{input.description ?? "No description declared."}</p>{input.default !== undefined && <small>Default: <code>{String(input.default)}</code></small>}</div>)}</>}
        <div className="definition-foot"><div className="tiny-label">PERMISSIONS</div><code>{typeof workflow.permissions === "string" ? workflow.permissions : workflow.permissions ? Object.entries(workflow.permissions).map(([key, value]) => `${key}: ${value}`).join(" · ") : "Not declared in workflow YAML"}</code>{workflow.environments.length > 0 && <><div className="tiny-label">ENVIRONMENTS</div><span>{workflow.environments.join(", ")}</span></>}</div>
        {linkedRun && <button className="linked-run" onClick={() => onOpenRun(linkedRun)}><Activity size={14} /> Latest run #{linkedRun.run_number}: {statusLabel(linkedRun)} <ArrowRight size={13} /></button>}
      </div>
    </div>
  </div>;
}

function PullRequests({ pulls, runs, onRun }: { pulls: Pull[]; runs: Run[]; onRun: (run: Run) => void }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const sortedRuns = [...runs].sort((a, b) => new Date(asText(b.created_at)).getTime() - new Date(asText(a.created_at)).getTime());
  const needsAttention = (pull: Pull) => pull.mergeable === false || pull.checks?.some((check) => check.conclusion === "failure");
  const sortedPulls = pulls.filter((pull) => {
    const matchesQuery = [pull.title, `#${pull.number}`, pull.projectName, pull.user?.login, pull.head?.ref].join(" ").toLowerCase().includes(query.trim().toLowerCase());
    return matchesQuery && (filter === "all" || (filter === "attention" && needsAttention(pull)) || (filter === "draft" && pull.draft));
  }).sort((a, b) => new Date(asText(b.created_at)).getTime() - new Date(asText(a.created_at)).getTime());
  return <div className="page-content">
    <div className="page-heading"><div><div className="eyebrow">REVIEW & READINESS</div><h2>Pull requests</h2><p>Review state, checks, and the latest workflow attempts linked by commit.</p></div><span className="open-count"><GitPullRequest size={15} /> {pulls.length} open</span></div>
    <div className="pull-toolbar"><div className="search-field"><Search size={16} /><input aria-label="Search pull requests" placeholder="Search by title, branch, or author…" value={query} onChange={(event) => setQuery(event.target.value)} />{query && <IconButton label="Clear pull request search" onClick={() => setQuery("")}><X size={14} /></IconButton>}</div><div className="segmented-control" aria-label="Pull request filters">{[{ id: "all", label: "All", count: pulls.length }, { id: "attention", label: "Needs attention", count: pulls.filter(needsAttention).length }, { id: "draft", label: "Drafts", count: pulls.filter((pull) => pull.draft).length }].map((item) => <button key={item.id} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>{item.label}<span>{item.count}</span></button>)}</div></div>
    <div className="pr-list">{sortedPulls.length ? sortedPulls.map((pull) => {
      const head = asText((pull.head as JsonRecord | undefined)?.ref);
      const sha = asText((pull.head as JsonRecord | undefined)?.sha);
      const linkedRun = sortedRuns.find((run) => run.head_sha === sha && (!pull.projectId || run.projectId === pull.projectId));
      const checks = pull.checks ?? [];
      const failing = checks.filter((check) => check.conclusion === "failure");
      const pending = checks.filter((check) => check.status === "in_progress" || check.status === "queued");
      const author = asText((pull.user as JsonRecord | undefined)?.login, "Unknown author");
      const reviewers = pull.requested_reviewers ?? [];
      const reviewerNames = reviewers.map((reviewer) => asText(reviewer.login)).filter(Boolean);
      const mergeability = pull.mergeable === true ? "Mergeable" : pull.mergeable === false ? "Has conflicts" : "Mergeability unknown";
      const reviewDecision = asText(pull.review_decision, "Review status unavailable");
      return <Panel key={`${pull.projectId ?? ""}:${pull.number}`} className="pr-card">
        <div className="pr-heading"><span className={`pr-main-icon ${failing.length ? "blocked" : ""}`}><GitPullRequest size={18} /></span><div className="pr-title-group">{__TALOS_STATIC_DEMO__ ? <strong className="pr-title">{pull.title}</strong> : <a href={pull.html_url} target="_blank" rel="noreferrer" className="pr-title">{pull.title} <ExternalLink size={13} /></a>}<span>#{pull.number} opened by <b>{author}</b> {relativeTime(asText(pull.created_at))}{pull.projectName && <> · <b>{pull.projectName}</b></>}</span></div><span className="pr-number-state">{pull.draft ? "DRAFT" : "OPEN"}</span></div>
        <div className="pr-branches"><span><GitBranch size={13} />{head}</span><ArrowRight size={13} /><span>{asText((pull.base as JsonRecord | undefined)?.ref, "main")}</span><span className="commit-hash"><GitCommitHorizontal size={13} />{shortSha(sha)}</span></div>
        <div className="pr-labels">{(pull.labels ?? []).map((label, index) => <span key={index} className="pr-label">{asText(label.name)}</span>)}</div>
        <div className="pr-status-grid">
          <span className={`pr-status-cell ${failing.length ? "failure-text" : ""}`}><CheckCircle2 size={15} /><b>{failing.length ? `${failing.length} failing` : pending.length ? `${pending.length} pending` : `${checks.filter((check) => check.conclusion === "success").length}/${checks.length} checks passing`}</b></span>
          <span className={`pr-status-cell ${pull.mergeable === false ? "failure-text" : ""}`}><GitFork size={15} /><b>{mergeability}</b></span>
          <span className="pr-status-cell"><ShieldCheck size={15} /><b>{reviewDecision}</b></span>
          <span className="pr-status-cell" title={reviewerNames.join(", ") || "No reviewers requested"}><Initials name={reviewerNames[0] ?? "review"} /><b>{reviewerNames.length ? reviewerNames.join(", ") : "No reviewers requested"}</b></span>
        </div>
        {(failing.length > 0 || pending.length > 0 || pull.mergeable === null || pull.mergeable === false) && <div className={`blocker-note ${failing.length || pull.mergeable === false ? "blocker" : ""}`}><AlertCircle size={15} /><span>{failing.length ? `Blocking: ${failing.map((check) => asText(check.name, "A required check")).join(", ")} failed.` : pending.length ? `${pending.length} check${pending.length === 1 ? "" : "s"} still in progress.` : pull.mergeable === false ? "GitHub reports merge conflicts. Resolve them on the source branch." : "GitHub has not reported mergeability yet. It can be temporarily unknown while the comparison is recalculated."}</span></div>}
        <div className="pr-footer"><span>{linkedRun ? <button className="text-link" onClick={() => onRun(linkedRun)}><TerminalSquare size={14} /> Latest run #{linkedRun.run_number}: {statusLabel(linkedRun)} <ArrowRight size={13} /></button> : <span className="no-linked-run">No linked workflow attempt found for this head commit.</span>}</span>{!__TALOS_STATIC_DEMO__ && <a className="text-link" href={pull.html_url} target="_blank" rel="noreferrer">Open PR <ExternalLink size={13} /></a>}</div>
      </Panel>;
    }) : <Panel className="table-empty"><EmptyState icon={<GitPullRequest size={18} />} title={pulls.length ? "No matching pull requests" : "No open pull requests"} text={pulls.length ? "Try a different search or clear the current filters." : "Open pull requests and their available check results appear here."} />{pulls.length > 0 && <Button onClick={() => { setQuery(""); setFilter("all"); }}>Clear all filters <X size={14} /></Button>}</Panel>}</div>
    <div className="page-footnote"><AlertCircle size={14} /> Required branch-protection checks and review decisions may be unavailable unless GitHub exposes them to the installed App. Unknown values are shown explicitly.</div>
  </div>;
}

function ActivityView({ activity }: { activity: ActivityItem[] }) {
  const sortedActivity = [...activity].sort((a, b) => new Date(asText(b.createdAt)).getTime() - new Date(asText(a.createdAt)).getTime());
  return <div className="page-content">
    <div className="page-heading"><div><div className="eyebrow">REPOSITORY + PLATFORM</div><h2>Activity</h2><p>A chronological view of observed GitHub changes and recorded platform actions.</p></div><span className="open-count"><Activity size={15} /> {activity.length} events</span></div>
    <Panel className="activity-panel">{sortedActivity.length ? <div className="timeline">{sortedActivity.map((item, index) => <div key={`${item.projectName}-${item.createdAt}-${index}`} className="timeline-item"><span className={`timeline-marker ${item.source === "Platform" ? "platform" : ""}`}>{item.source === "Platform" ? <ShieldCheck size={13} /> : <GitCommitHorizontal size={13} />}</span><div className="timeline-copy"><strong>{item.action}</strong><span>{item.source === "Platform" ? "by" : "by"} <b>{item.actor ?? "GitHub"}</b> · {item.target}</span><small>{item.projectName && `${item.projectName} · `}{item.source ?? "GitHub"} · {relativeTime(item.createdAt)}</small></div>{!__TALOS_STATIC_DEMO__ && item.url && <a className="icon-button" href={item.url} target="_blank" rel="noreferrer" aria-label={`Open ${item.target} on GitHub`}><ExternalLink size={14} /></a>}</div>)}</div> : <EmptyState icon={<History size={18} />} title="No recent activity" text="GitHub workflow changes and platform actions will be listed here." />}</Panel>
  </div>;
}

function Settings({ project, demo, installUrl, onSync, theme, account, ai }: { project: Project | null; demo: boolean; installUrl: string | null; onSync: () => void; theme: ThemeControls; account: React.ReactNode; ai: React.ReactNode }) {
  if (__TALOS_STATIC_DEMO__) return <div className="page-content"><div className="page-heading"><h2>Settings</h2></div><AppearanceSettings theme={theme} /></div>;
  return <div className="page-content">
    <div className="page-heading"><div><div className="eyebrow">YOUR WORKSPACE, YOUR WAY</div><h2>Settings</h2><p>Manage your account, AI provider, and GitHub repository access.</p></div><Button onClick={onSync} disabled={demo || !project}><RefreshCw size={15} /> Synchronize now</Button></div>
    <div className="account-settings-grid">{account}</div>
    {ai}
    <AppearanceSettings theme={theme} />
    {demo && <div className="demo-banner"><CircleDashed size={16} /><span>GitHub actions are read-only in the demo. Appearance changes are saved on this device.</span></div>}
    {project && <div className="settings-grid">
      <Panel className="settings-card"><div className="panel-heading"><div><div className="eyebrow">SELECTED REPOSITORY</div><h3>{project.fullName}</h3></div><span className={`connection-status ${project.sync?.status === "error" ? "error" : ""}`}><i />{project.sync?.status === "error" ? "Needs attention" : "Connected"}</span></div>
        <div className="settings-row"><span>Default branch</span><strong><GitBranch size={14} /> {project.defaultBranch}</strong></div><div className="settings-row"><span>Visibility</span><strong>{project.private ? <><LockKeyhole size={14} /> Private</> : "Public"}</strong></div><div className="settings-row"><span>Last synchronization</span><strong>{relativeTime(project.syncedAt ?? undefined)}</strong></div>{project.sync?.message && <ErrorNotice text={project.sync.message} />}
        {!demo && installUrl && <div className="settings-actions"><a className="button secondary" href={installUrl} target="_blank" rel="noreferrer"><Github size={15} /> Install on another account <ExternalLink size={13} /></a></div>}
      </Panel>
      <Panel className="settings-card"><div className="eyebrow">GRANTED REPOSITORY PERMISSIONS</div><h3>GitHub App access</h3><p className="settings-description">These permissions come from the repository’s GitHub App installation.</p><div className="permission-list">{["actions", "checks", "contents", "metadata", "pull_requests"].map((key) => <div className="permission-row" key={key}><span><CheckCircle2 size={15} /> {key.replace("_", " ")}</span><code>{asText(project.permissions[key], key === "metadata" ? "read" : "not granted")}</code></div>)}</div></Panel>
      <Panel className="settings-card wide"><div className="eyebrow">SYNCHRONIZATION</div><h3>Your delivery context stays connected</h3><p className="settings-description">Talos refreshes connected repositories automatically every minute and when you return to the app. Public HTTPS installations can also receive signed GitHub webhooks for faster updates.</p><div className="sync-facts"><span><i className="green-dot" /> Automatic refresh</span><span><i className="green-dot" /> Live browser updates</span><span><i className="green-dot" /> Changes recorded in activity</span></div></Panel>
    </div>}
    <div className="page-footnote"><LockKeyhole size={14} /> Your repository access is checked before data is loaded or actions are sent. Version {applicationVersion} PST. <a className="text-link" href="/debug">Application logs <ArrowUpRight size={12} /></a></div>
  </div>;
}

function DispatchModal({ workflow, branches, environments, branchLoading, defaultBranch, demo, onClose, onSubmit }: {
  workflow: WorkflowDefinition; branches: string[]; environments: string[]; branchLoading: boolean; defaultBranch: string; demo: boolean; onClose: () => void;
  onSubmit: (ref: string, inputs: Record<string, string | boolean>) => Promise<void>;
}) {
  const dialogRef = useDialog<HTMLElement>(onClose);
  const [ref, setRef] = useState(defaultBranch);
  const [inputs, setInputs] = useState<Record<string, string | boolean>>(() => Object.fromEntries(workflow.inputs.filter((input) => input.default !== undefined).map((input) => [input.name, input.default as string | boolean])));
  const [localError, setLocalError] = useState("");
  const [saving, setSaving] = useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const missing = workflow.inputs.find((field) => field.required && (inputs[field.name] === undefined || inputs[field.name] === ""));
    if (missing) { setLocalError(`The "${missing.name}" input is required.`); return; }
    setLocalError("");
    setSaving(true);
    try { await onSubmit(ref, inputs); } finally { setSaving(false); }
  };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section ref={dialogRef} tabIndex={-1} className="modal-card dispatch-modal" role="dialog" aria-modal="true" aria-labelledby="dispatch-title">
    <div className="modal-header"><div><span className="modal-icon play"><Play size={17} /></span><div><div className="eyebrow">GITHUB ACTIONS DISPATCH</div><h2 id="dispatch-title">Run {workflow.name}</h2></div></div><IconButton label="Close dialog" onClick={onClose}><X size={17} /></IconButton></div>
    <p className="modal-description">This form is generated from <code>{workflow.path}</code>. GitHub runs the workflow; values with expressions are resolved by GitHub at runtime.</p>
    {demo && <div className="demo-banner"><CircleDashed size={15} /> Demo mode: launch is unavailable and nothing will be sent to GitHub.</div>}
    <form onSubmit={(event) => void submit(event)}>
      <label className="form-label" htmlFor="dispatch-ref">Branch or ref</label><div className="select-wrap"><GitBranch size={15} /><select id="dispatch-ref" value={ref} onChange={(event) => setRef(event.target.value)} disabled={demo || branchLoading}>{[...new Set([defaultBranch, ...branches])].map((branch) => <option key={branch}>{branch}</option>)}</select><ChevronDown size={14} /></div>{branchLoading && <div className="field-note">Loading accessible branches…</div>}
      {workflow.inputs.map((input) => <div className="dispatch-field" key={input.name}><label className="form-label" htmlFor={`input-${input.name}`}>{input.name}{input.required && <i>*</i>}<span className="input-type">{input.type}</span></label>{input.description && <span className="field-note">{input.description}</span>}
        {input.type === "boolean" ? <label className="toggle-input"><input id={`input-${input.name}`} type="checkbox" checked={Boolean(inputs[input.name])} onChange={(event) => setInputs({ ...inputs, [input.name]: event.target.checked })} disabled={demo} /><span>{inputs[input.name] ? "Enabled" : "Disabled"}</span></label> :
          input.type === "choice" || (input.type === "environment" && (input.options?.length || environments.length) > 0) ? <div className="select-wrap"><select id={`input-${input.name}`} value={String(inputs[input.name] ?? "")} onChange={(event) => setInputs({ ...inputs, [input.name]: event.target.value })} required={input.required} disabled={demo}><option value="">Select…</option>{[...new Set([...(input.options ?? []), ...(input.type === "environment" ? environments : [])])].map((option) => <option key={option}>{option}</option>)}</select><ChevronDown size={14} /></div> :
          <input className="text-input" id={`input-${input.name}`} value={String(inputs[input.name] ?? "")} onChange={(event) => setInputs({ ...inputs, [input.name]: event.target.value })} placeholder={input.default === undefined ? "Enter a value" : String(input.default)} required={input.required} disabled={demo} />}</div>)}
      {localError && <ErrorNotice text={localError} />}
      <div className="dispatch-summary"><span><ShieldCheck size={15} /> GITHUB WILL RUN</span><strong>{workflow.name} on <code>{ref}</code></strong><small>{workflow.jobs.length} declared jobs · triggered by workflow_dispatch · visible in GitHub Actions</small></div>
      <div className="modal-actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" disabled={demo || saving || branchLoading}>{saving ? <><LoaderCircle size={15} className="spin" /> Submitting…</> : <><Play size={14} /> Confirm & run</>}</Button></div>
    </form>
  </section></div>;
}

function RunDrawer({ run, details, loading, demo, onClose, onAction }: { run: Run; details: { run: JsonRecord; jobs: JsonRecord[]; attempts?: { attempt: number; status?: unknown; conclusion?: unknown }[]; attemptsTruncated?: boolean } | null; loading: boolean; demo: boolean; onClose: () => void; onAction: (action: "cancel" | "rerun" | "rerun-failed") => void }) {
  const dialogRef = useDialog<HTMLElement>(onClose);
  const remote = details?.run ?? run;
  const jobs = details?.jobs ?? [];
  const actor = asText((remote.actor as JsonRecord | undefined)?.login ?? (run.actor as JsonRecord | undefined)?.login, "GitHub");
  const jobFailed = jobs.some((job) => job.conclusion === "failure");
  return <div className="drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><aside ref={dialogRef} tabIndex={-1} className="run-drawer" role="dialog" aria-modal="true" aria-labelledby="run-title">
    <div className="drawer-header"><div><div className="eyebrow">EXECUTION DETAILS · #{run.run_number}</div><h2 id="run-title">{asText(remote.name, run.name ?? "Workflow")}</h2></div><IconButton label="Close execution details" onClick={onClose}><X size={17} /></IconButton></div>
    <div className="drawer-status"><StatusMark status={statusLabel({ ...run, ...remote } as Run)} /><span>{run.event ?? "event"} event</span><span>Attempt {typeof remote.run_attempt === "number" ? remote.run_attempt : asText(remote.run_attempt, "1")}</span></div>
    <div className="run-facts"><div><span>BRANCH</span><strong><GitBranch size={13} />{asText(remote.head_branch, run.head_branch ?? "—")}</strong></div><div><span>COMMIT</span><strong><GitCommitHorizontal size={13} />{shortSha(remote.head_sha ?? run.head_sha)}</strong></div><div><span>TRIGGERED BY</span><strong><Initials name={actor} />{actor}</strong></div><div><span>DURATION</span><strong><Timer size={13} />{runDuration({ ...run, ...remote } as Run)}</strong></div><div><span>STARTED</span><strong>{formattedTime(asText(remote.run_started_at, run.run_started_at ?? run.created_at))}</strong></div><div><span>WORKFLOW</span><strong>{asText(remote.path, `workflow #${run.workflow_id ?? "—"}`)}</strong></div></div>
    {details?.attempts && details.attempts.length > 1 && <div className="attempt-history"><span className="tiny-label">ATTEMPT HISTORY</span>{details.attempts.map((attempt) => <div key={attempt.attempt}><History size={13} /><span>Attempt {attempt.attempt}</span><StatusMark status={asText(attempt.conclusion, asText(attempt.status, "unknown"))} /></div>)}{details.attemptsTruncated && <small>Showing the latest 10 attempts; older attempts are omitted.</small>}</div>}
    <div className="drawer-actions">{run.status === "in_progress" || run.status === "queued" ? <Button variant="danger" disabled={demo} onClick={() => onAction("cancel")}><XCircle size={14} /> Cancel run</Button> : null}<Button disabled={demo} onClick={() => onAction("rerun")}><RefreshCw size={14} /> Re-run all</Button>{jobFailed && <Button disabled={demo} onClick={() => onAction("rerun-failed")}><RefreshCw size={14} /> Re-run failed jobs</Button>}</div>
    {demo && <div className="demo-banner"><CircleDashed size={14} /> Demo run · controls are read-only and do not call GitHub.</div>}
    <div className="drawer-section-heading"><div><div className="eyebrow">JOB EXECUTION</div><h3>Jobs & steps</h3></div>{loading && <LoaderCircle size={16} className="spin subtle-icon" />}</div>
    {jobs.length > 0 ? <div className="jobs-timeline">{jobs.map((job, index) => {
      const steps = Array.isArray(job.steps) ? job.steps as JsonRecord[] : [];
      const jobStatus = job.conclusion ? asText(job.conclusion) : asText(job.status, "unknown");
      return <div key={String(job.id ?? index)} className="job-detail"><div className="job-detail-heading"><span className={`job-status-dot ${statusClass(jobStatus)}`}>{statusClass(jobStatus) === "success" ? <Check size={11} /> : statusClass(jobStatus) === "failure" ? <X size={11} /> : <CircleDashed size={11} />}</span><strong>{asText(job.name, `Job ${index + 1}`)}</strong><StatusMark status={jobStatus} /></div>{typeof job.runner_name === "string" && <div className="runner-info">Runner · {job.runner_name}{typeof job.runner_group_name === "string" ? ` · ${job.runner_group_name}` : ""}</div>}{steps.length > 0 && <div className="step-detail-list">{steps.map((step, stepIndex) => <div key={String(step.number ?? stepIndex)} className="step-row"><span className={`step-icon ${statusClass(asText(step.conclusion, asText(step.status)))}`}>{step.conclusion === "success" ? <Check size={11} /> : step.conclusion === "failure" ? <X size={11} /> : <CircleDashed size={11} />}</span><span>{asText(step.name, `Step ${stepIndex + 1}`)}</span><small>{asText(step.conclusion, asText(step.status, "Not started"))}</small><small>{duration(asText(step.started_at), asText(step.completed_at))}</small></div>)}</div>}</div>;
    })}</div> : <div className="logs-availability"><TerminalSquare size={17} /><div><strong>{loading ? "Loading available job details…" : "Job details are not available yet"}</strong><p>{loading ? "Fetching jobs and step metadata from GitHub Actions." : "GitHub may not have published jobs for a newly queued or restricted run. No progress or logs are simulated."}</p></div></div>}
    <Panel className="logs-panel"><div className="logs-panel-head"><span><TerminalSquare size={14} /> LOGS & ARTIFACTS</span><span className="unavailable-label">GITHUB-HOSTED</span></div><p>Step logs are available through GitHub Actions when GitHub exposes them for this job. Live log streaming is not provided by the GitHub REST API for all run states.</p>{!__TALOS_STATIC_DEMO__ && run.html_url && <a className="button secondary github-run-link" href={run.html_url} target="_blank" rel="noreferrer"><Github size={14} /> Open run on GitHub <ExternalLink size={13} /></a>}{typeof remote.artifacts_url === "string" && <a className="text-link artifact-link" href={asText(remote.html_url, run.html_url)} target="_blank" rel="noreferrer"><ArrowDownToLine size={14} /> View downloadable artifacts on GitHub</a>}</Panel>
    <div className="drawer-untrusted"><LockKeyhole size={13} /> Workflow files and logs are untrusted repository data; they are never executed by this platform.</div>
  </aside></div>;
}

function AppRoot() {
  if (__TALOS_STATIC_DEMO__) return <App onReady={() => {}} onLeaving={() => {}} />;
  return <ApplicationUpdates>{(onReady, onLeaving) => <App onReady={onReady} onLeaving={onLeaving} />}</ApplicationUpdates>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><AppRoot /></React.StrictMode>);
