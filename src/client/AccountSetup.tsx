import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AlertCircle, ArrowRight, ArrowUpRight, Building2, Check, CheckCircle2, ChevronDown, ExternalLink, Github, KeyRound, LoaderCircle, LockKeyhole, LogOut, Plus, RefreshCw, Search, Settings2, ShieldCheck, X } from "lucide-react";
import type { GitHubAccess, GitHubConfigurationStatus, Workspace } from "../shared/accounts.js";
import { APP_NAME } from "../shared/branding.js";
import { api } from "./api.js";
import { useDialog } from "./useDialog.js";
import { OnboardingSteps } from "./OnboardingSteps.js";
import { TalosMark } from "./TalosMark.js";
import { RepositoryAccessHelp, repositoryInstallationIssue } from "./RepositoryAccessHelp.js";
import type { RepositoryInstallationIssue } from "./RepositoryAccessHelp.js";

function message(error: unknown): string { return error instanceof Error ? error.message : "The request could not be completed. Try again."; }
function FormError({ text }: { text: string }) { return text ? <div className="error-notice" role="alert"><AlertCircle size={16} /><span>{text}</span></div> : null; }
function Close({ onClose, disabled = false }: { onClose: () => void; disabled?: boolean }) { return <button disabled={disabled} className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={18} /></button>; }

export function GitHubAdminSetup({ oauthConfigured, setupRequired, notice, error, onConfigured }: { oauthConfigured: boolean; setupRequired: boolean; notice: string; error: string; onConfigured: () => Promise<void> }) {
  const [open, setOpen] = useState(setupRequired && !oauthConfigured);
  return <main className="github-admin-page">
    <a className="admin-home-link" href="/" aria-label={`${APP_NAME} home`}><TalosMark /> {APP_NAME}</a>
    <section className="panel github-admin-card">
      <div className="eyebrow">SERVER ADMINISTRATION</div><h1>{oauthConfigured ? `GitHub login is ready for ${APP_NAME}` : "Enable GitHub login"}</h1>
      <p>Set up this server’s GitHub App once to enable account login and repository connections. Each person can then log in, set up their organization workspace, and choose repositories.</p>
      {notice && <div className="success-notice" role="status"><CheckCircle2 size={16} /><span>{notice}</span></div>}
      <FormError text={error} />
      <div className="account-setting-actions">{oauthConfigured ? <><a className="button primary" href="/auth/github"><Github size={15} /> Log in with GitHub <ArrowRight size={15} /></a><button className="button secondary" onClick={() => setOpen(true)}><Settings2 size={15} /> Configure GitHub App</button></> : <><button className="button primary" onClick={() => setOpen(true)}><Github size={15} /> Set up GitHub login <ArrowRight size={15} /></button><a className="button secondary" href="/">Back to home</a></>}</div>
    </section>
    {open && <GitHubSetupDialog onClose={() => setOpen(false)} onConfigured={onConfigured} />}
  </main>;
}

export function GitHubSetupDialog({ onClose, onConfigured }: { onClose: () => void; onConfigured: () => Promise<void> }) {
  const [status, setStatus] = useState<GitHubConfigurationStatus | null>(null);
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [token, setToken] = useState("");
  const [name, setName] = useState<string>(APP_NAME);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useDialog<HTMLElement>(() => { if (!busy) onClose(); });
  const load = useCallback(async () => {
    try {
      const result = await api<GitHubConfigurationStatus>("/api/settings/github");
      setStatus(result);
      setFields({ GITHUB_APP_ID: result.appId, GITHUB_APP_SLUG: result.appSlug, GITHUB_CLIENT_ID: result.clientId });
      if (result.appConfigured) setMode("existing");
      setError("");
    } catch (reason) { setError(message(reason)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const headers: Record<string, string> = token ? { "X-Talos-Setup-Token": token } : {};
  const register = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const result = await api<{ actionUrl: string; manifest: unknown }>("/api/settings/github/manifest", { method: "POST", headers, body: JSON.stringify({ name }) });
      const form = document.createElement("form");
      form.method = "POST"; form.action = result.actionUrl;
      const manifest = document.createElement("input"); manifest.type = "hidden"; manifest.name = "manifest"; manifest.value = JSON.stringify(result.manifest);
      form.append(manifest); document.body.append(form); form.submit();
    } catch (reason) { setError(message(reason)); setBusy(false); }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError("");
    try {
      await api("/api/settings/github", { method: "PUT", headers, body: JSON.stringify(fields) });
      await onConfigured(); onClose();
    } catch (reason) { setError(message(reason)); } finally { setBusy(false); }
  };
  const textFields = [
    { key: "GITHUB_APP_ID", label: "App ID", placeholder: "123456", type: "text" },
    { key: "GITHUB_APP_SLUG", label: "App slug", placeholder: "your-talos-app", type: "text" },
    { key: "GITHUB_CLIENT_ID", label: "OAuth client ID", placeholder: "Iv1.…", type: "text" },
    { key: "GITHUB_CLIENT_SECRET", label: "OAuth client secret", placeholder: status?.clientSecretConfigured ? "Saved securely · leave blank to keep" : "Paste the client secret", type: "password" },
    { key: "GITHUB_WEBHOOK_SECRET", label: "Webhook secret (optional)", placeholder: status?.webhookSecretConfigured ? "Saved securely · leave blank to keep" : "Match the webhook secret in GitHub", type: "password" },
  ];
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}><section ref={ref} tabIndex={-1} className="modal-card github-setup-dialog" role="dialog" aria-modal="true" aria-labelledby="github-setup-title">
    <div className="modal-header"><div><span className="modal-icon"><Github size={19} /></span><div><div className="eyebrow">CONNECT YOUR PLATFORM</div><h2 id="github-setup-title">Set up GitHub</h2></div></div><Close onClose={onClose} disabled={busy} /></div>
    <p className="modal-description">Connect one GitHub App to this Talos installation. People can then sign in with their own GitHub accounts and choose repositories for their workspaces.</p>
    {status ? <>
      {!status.canConfigureLocally && <div className="setup-admin-access"><label className="form-label" htmlFor="setup-admin-token"><KeyRound size={14} /> Administrator setup token</label><input className="text-input" id="setup-admin-token" type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} placeholder="Ask your Talos administrator" /><p>App credentials apply to this server. Hosted setup requires the administrator’s configured setup token.</p></div>}
      {!status.appConfigured && <div className="segmented-control setup-mode" aria-label="GitHub setup method"><button aria-pressed={mode === "new"} onClick={() => setMode("new")}>Create a GitHub App</button><button aria-pressed={mode === "existing"} onClick={() => setMode("existing")}>Use an existing App</button></div>}
      {mode === "new" ? <form onSubmit={(event) => void register(event)}>
        <div className="setup-recommendation"><span className="setup-option-icon"><Github size={23} /></span><div><h3>A guided setup on GitHub</h3><p>Review the app’s name and permissions on GitHub. Talos receives and stores the generated credentials securely when you return.</p></div></div>
        <label className="form-label" htmlFor="github-app-name">GitHub App name</label><input className="text-input" id="github-app-name" value={name} maxLength={60} onChange={(event) => setName(event.target.value)} required />
        <div className="setup-access-summary"><ShieldCheck size={16} /><span>Actions: read and write. Repository contents, pull requests, checks, and metadata: read. You choose the repositories during installation.</span></div>
        {!status.webhooksReachable && <p className="setup-local-note">Local setup registers the App without a webhook and uses automatic synchronization. You can add a webhook and event subscriptions in GitHub App settings when Talos has a public HTTPS address.</p>}
        <FormError text={error} />
        <div className="modal-actions"><button type="button" className="button secondary" onClick={onClose} disabled={busy}>Cancel</button><button type="submit" className="button primary" disabled={busy || (!status.canConfigureLocally && !token)}>{busy ? <LoaderCircle className="spin" size={15} /> : <Github size={15} />} Create app on GitHub <ArrowUpRight size={14} /></button></div>
      </form> : <form onSubmit={(event) => void save(event)}>
        <div className="setup-endpoints"><div><span>Authorization callback URL</span><code>{status.callbackUrl}</code></div><div><span>Webhook URL</span><code>{status.webhookUrl}</code></div></div>
        <p className="field-note">Use these URLs in the GitHub App’s settings. Saved secrets are never displayed; leave them blank to keep them.</p>
        <div className="setup-fields">{textFields.map((field) => <label key={field.key}><span className="form-label">{field.label}</span><input className="text-input" type={field.type} autoComplete="off" value={fields[field.key] ?? ""} placeholder={field.placeholder} onChange={(event) => setFields({ ...fields, [field.key]: event.target.value })} required={!field.key.includes("SECRET")} /></label>)}</div>
        <label className="form-label" htmlFor="github-app-private-key">App private key</label><textarea id="github-app-private-key" className="text-input private-key-input" autoComplete="off" spellCheck={false} value={fields.GITHUB_APP_PRIVATE_KEY ?? ""} onChange={(event) => setFields({ ...fields, GITHUB_APP_PRIVATE_KEY: event.target.value })} placeholder={status.privateKeyConfigured ? "Saved securely · leave blank to keep" : "-----BEGIN RSA PRIVATE KEY-----"} />
        <FormError text={error} /><div className="modal-actions"><a className="text-link" href="https://github.com/settings/apps" target="_blank" rel="noreferrer">GitHub App settings <ExternalLink size={12} /></a><button type="submit" className="button primary" disabled={busy || (!status.canConfigureLocally && !token)}>{busy ? <LoaderCircle size={14} className="spin" /> : <ShieldCheck size={14} />} Verify & save</button></div>
      </form>}
    </> : <div className="setup-loading">{error ? <><FormError text={error} /><button className="button secondary" onClick={() => void load()}>Try again</button></> : <><LoaderCircle size={18} className="spin" /> Checking GitHub configuration…</>}</div>}
  </section></div>;
}

export function WorkspaceDialog({ login, onClose, onCreate }: { login: string; onClose: () => void; onCreate: (name: string) => Promise<void> }) {
  const [name, setName] = useState(""); const [error, setError] = useState(""); const [saving, setSaving] = useState(false);
  const ref = useDialog<HTMLElement>(() => { if (!saving) onClose(); });
  const submit = async (event: FormEvent) => { event.preventDefault(); setSaving(true); setError(""); try { await onCreate(name); onClose(); } catch (reason) { setError(message(reason)); } finally { setSaving(false); } };
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}><section ref={ref} tabIndex={-1} className="modal-card workspace-create-dialog" role="dialog" aria-modal="true" aria-labelledby="workspace-create-title"><div className="modal-header"><div><span className="modal-icon"><Building2 size={19} /></span><h2 id="workspace-create-title">Create a workspace</h2></div><Close onClose={onClose} disabled={saving} /></div><p className="modal-description">Bring your selected repositories, workflow runs, and pull requests together. This workspace belongs to @{login}.</p><form onSubmit={(event) => void submit(event)}><label className="form-label" htmlFor="workspace-name">Workspace name</label><input className="text-input" data-autofocus id="workspace-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Acme engineering" maxLength={80} required /><FormError text={error} /><div className="modal-actions"><button type="button" className="button secondary" disabled={saving} onClick={onClose}>Cancel</button><button type="submit" className="button primary" disabled={saving || !name.trim()}>{saving ? <LoaderCircle size={14} className="spin" /> : <Plus size={14} />} Create workspace</button></div></form></section></div>;
}

export function WorkspaceOnboarding({ login, onCreate }: { login: string; onCreate: (name: string) => Promise<void> }) {
  const [name, setName] = useState(""); const [saving, setSaving] = useState(false); const [error, setError] = useState("");
  return <div className="workspace-onboarding">
    <OnboardingSteps current={2} />
    <div className="onboarding-connected"><CheckCircle2 size={15} /> Signed in as @{login}</div>
    <div className="onboarding-heading"><span className="empty-orbit"><Building2 size={27} /></span><h1>Set up your organization.</h1><p>Create a workspace for your organization. Next, grant access to your first GitHub repository.</p></div>
    <form className="panel onboarding-form" onSubmit={(event) => { event.preventDefault(); setSaving(true); setError(""); void onCreate(name).catch((reason) => setError(message(reason))).finally(() => setSaving(false)); }}>
      <label className="form-label" htmlFor="first-workspace-name">Organization name</label><input className="text-input" id="first-workspace-name" placeholder="Acme engineering" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} required />
      <span className="onboarding-owner"><LockKeyhole size={13} /> This workspace belongs to @{login}. You’ll choose the GitHub organization and repository access next.</span>
      <FormError text={error} /><button className="button primary" type="submit" disabled={saving || !name.trim()}>{saving ? <LoaderCircle size={15} className="spin" /> : null} Continue to repository access <ArrowRight size={14} /></button>
    </form>
  </div>;
}

export function WorkspaceSwitcher({ workspace, workspaces, busy, onSelect, onCreate }: { workspace: Workspace | null; workspaces: Workspace[]; busy: boolean; onSelect: (id: string) => void; onCreate: () => void }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const outside = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); }; document.addEventListener("pointerdown", outside); return () => document.removeEventListener("pointerdown", outside); }, [open]);
  return <div ref={ref} className="workspace-switcher" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); ref.current?.querySelector<HTMLButtonElement>(".workspace-switch-trigger")?.focus(); } }}><button className="workspace-switch-trigger" disabled={busy} aria-expanded={open} aria-label="Switch workspace" onClick={() => setOpen(!open)}><span className="workspace-switch-icon"><Building2 size={17} /></span><span><strong>{workspace?.name ?? "Your workspace"}</strong><small>{workspace ? "Personal workspace" : "Create your first workspace"}</small></span>{busy ? <LoaderCircle size={14} className="spin" /> : <ChevronDown size={14} />}</button>{open && <div className="workspace-options"><div className="tiny-label">YOUR WORKSPACES</div>{workspaces.map((item) => <button key={item.id} aria-pressed={workspace?.id === item.id} onClick={() => { setOpen(false); onSelect(item.id); }}><Building2 size={14} /><span>{item.name}</span>{workspace?.id === item.id && <Check size={14} />}</button>)}<button className="create-workspace-option" onClick={() => { setOpen(false); onCreate(); }}><Plus size={15} /> Create workspace</button></div>}</div>;
}

export function RepositoryPicker({ appConfigured, installUrl, firstRepository = false, onClose, onConfigure, onConnected }: { appConfigured: boolean; installUrl: string | null; firstRepository?: boolean; onClose: () => void; onConfigure: () => void; onConnected: (count: number) => Promise<void> }) {
  const [access, setAccess] = useState<GitHubAccess | null>(null); const [selected, setSelected] = useState<Set<number>>(new Set());
  const [installationIssues, setInstallationIssues] = useState<RepositoryInstallationIssue[]>([]);
  const [query, setQuery] = useState(""); const [error, setError] = useState(""); const [loading, setLoading] = useState(false); const [saving, setSaving] = useState(false); const [progress, setProgress] = useState(""); const [url, setUrl] = useState("");
  const ref = useDialog<HTMLElement>(() => { if (!saving) onClose(); });
  const load = useCallback(async () => {
    if (!appConfigured) return;
    setLoading(true); setError("");
    try {
      const result = await api<GitHubAccess>("/api/github/repositories");
      setAccess(result);
      const available = new Set(result.repositories.filter((repository) => !repository.connected).map((repository) => repository.id));
      setSelected((current) => new Set([...current].filter((id) => available.has(id))));
    } catch (reason) { setError(message(reason)); } finally { setLoading(false); }
  }, [appConfigured]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible" && !saving) void load(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [load, saving]);
  const connect = async (repositories: { id: number; fullName: string }[], manualUrl?: string, retryRepository?: string) => {
    const issues = retryRepository ? installationIssues.filter((issue) => issue.repository.fullName !== retryRepository) : [];
    setSaving(true); setError(""); setInstallationIssues([...issues]); let added = 0; const failures: string[] = [];
    const targets = manualUrl ? [{ id: -1, fullName: manualUrl }] : repositories;
    for (const repository of targets) {
      setProgress(`Connecting ${repository.fullName}…`);
      try {
        const result = await api<{ project: { fullName: string }; syncWarning?: string }>("/api/projects", { method: "POST", body: JSON.stringify({ url: manualUrl ?? `https://github.com/${repository.fullName}.git` }) }); added++;
        if (result.syncWarning) failures.push(`${repository.fullName} is connected, but its initial synchronization needs attention: ${result.syncWarning}`);
        const matches = (item: { id: number; fullName: string }) => item.id === repository.id || item.fullName.toLowerCase() === result.project.fullName.toLowerCase();
        setSelected((current) => { const next = new Set(current); next.delete(repository.id); for (const item of access?.repositories ?? []) if (matches(item)) next.delete(item.id); return next; });
        setAccess((current) => current ? { ...current, repositories: current.repositories.map((item) => matches(item) ? { ...item, connected: true } : item) } : current);
      } catch (reason) {
        const issue = repositoryInstallationIssue(reason, manualUrl ?? `https://github.com/${repository.fullName}.git`);
        if (issue) issues.push(issue); else failures.push(`${repository.fullName}: ${message(reason)}`);
      }
    }
    try { if (added) await onConnected(added); } catch (reason) { failures.push(message(reason)); }
    setSaving(false); setProgress(""); setInstallationIssues(issues);
    if (failures.length || issues.length) setError(failures.join(" ")); else onClose();
  };
  const visible = access?.repositories.filter((repository) => repository.fullName.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}><section ref={ref} tabIndex={-1} className="modal-card repository-picker-dialog" role="dialog" aria-modal="true" aria-labelledby="repository-picker-title"><div className="modal-header"><div><span className="modal-icon"><Github size={19} /></span><div><div className="eyebrow">GITHUB REPOSITORIES</div><h2 id="repository-picker-title">{firstRepository ? "Connect your first repository" : "Choose repositories"}</h2></div></div><Close onClose={onClose} disabled={saving} /></div>
    {firstRepository && <OnboardingSteps current={3} />}
    <p className="modal-description">{firstRepository ? "Choose your organization on GitHub and grant access to the repositories you want to connect. Then select your first repository below." : "Add the repositories you want in this workspace. This list includes only repositories your GitHub account and the installed App can access."}</p>
    {!appConfigured ? <div className="repository-picker-empty"><KeyRound size={27} /><h3>Connect a GitHub App first</h3><p>Configure Talos’s GitHub App to choose repository access.</p><button className="button primary" onClick={() => { onClose(); onConfigure(); }}>Configure GitHub <ArrowRight size={14} /></button></div> : <>
      <div className="repository-picker-toolbar"><div className="search-field"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search GitHub repositories" placeholder="Search your repositories…" /></div><button className="icon-button" onClick={() => void load()} disabled={loading || saving} aria-label="Refresh repository access"><RefreshCw size={16} className={loading ? "spin" : ""} /></button></div>
      <FormError text={error} />
      {installationIssues.map((issue, index) => <RepositoryAccessHelp key={issue.repository.fullName} issue={issue} installUrl={access?.installUrl ?? installUrl} manageUrl={access?.installations.find((installation) => installation.account.toLowerCase() === issue.repository.owner.toLowerCase())?.manageUrl} busy={saving || loading} autoFocus={index === 0} onRetry={() => void connect([], `https://github.com/${issue.repository.fullName}.git`, issue.repository.fullName)} />)}
      {loading && !access ? <div className="setup-loading"><LoaderCircle size={19} className="spin" /> Reading your GitHub repository access…</div> : visible.length ? <div className="repository-choices">{visible.map((repository) => <label className={`repository-choice ${repository.connected ? "connected" : ""}`} key={repository.id}><input type="checkbox" checked={repository.connected || selected.has(repository.id)} disabled={repository.connected || saving} onChange={(event) => setSelected((current) => { const next = new Set(current); if (event.target.checked) next.add(repository.id); else next.delete(repository.id); return next; })} /><Github size={17} /><span><strong>{repository.fullName}</strong><small>{repository.private ? "Private" : "Public"} · {repository.defaultBranch}</small></span>{repository.connected ? <span className="repository-connected"><CheckCircle2 size={13} /> Connected</span> : repository.private ? <LockKeyhole size={13} /> : null}</label>)}</div> : <div className="repository-picker-empty"><Github size={27} /><h3>{query ? "No matching repositories" : "Choose which repositories Talos can access"}</h3><p>{query ? "Try another repository or organization name." : "Install the GitHub App on your organization, choose Only select repositories, and grant access to your first repository. Return here to connect it."}</p>{!query && installUrl && <a className="button primary" href={installUrl} target="_blank" rel="noreferrer">Grant repository access <ArrowUpRight size={14} /></a>}</div>}
      {access?.truncated && <p className="field-note">GitHub access results reached the page limit. Use the repository URL below for additional repositories.</p>}
      <div className="repository-access-links"><span>Missing a repository?</span>{access?.installations.map((installation) => <a key={installation.id} href={installation.manageUrl} target="_blank" rel="noreferrer">{installation.account}: {installation.suspended ? "access suspended" : "manage access"} <ArrowUpRight size={12} /></a>)}{(access?.installUrl ?? installUrl) && <a href={access?.installUrl ?? installUrl ?? ""} target="_blank" rel="noreferrer">{access?.installations.length ? "Install on another account" : "Install GitHub App"} <ArrowUpRight size={12} /></a>}</div>
      <details className="repository-manual"><summary>Connect using a repository URL</summary><form onSubmit={(event) => { event.preventDefault(); void connect([], url); }}><input className="text-input" aria-label="Repository clone URL" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://github.com/owner/repo.git" required /><button className="button secondary" disabled={saving || !url.trim()}>Verify & connect</button></form></details>
      <div className="modal-actions"><span className="repository-picker-count" role="status">{saving ? progress : `${selected.size} selected`}</span><button className="button primary" disabled={saving || selected.size === 0} onClick={() => void connect(access?.repositories.filter((repository) => selected.has(repository.id)) ?? [])}>{saving ? <LoaderCircle size={15} className="spin" /> : <Plus size={15} />} Connect selected</button></div>
    </>}
  </section></div>;
}

export interface ConnectedRepository { id: string; fullName: string; defaultBranch: string; private: boolean }
export function AccountSettings({ workspace, projects, login, demo, appConfigured, onRename, onCreate, onSignOut, onConfigure, onRepositories, onDisconnect, onExitDemo }: {
  workspace: Workspace | null; projects: ConnectedRepository[]; login: string; demo: boolean; appConfigured: boolean;
  onRename: (name: string) => Promise<void>; onCreate: () => void; onSignOut: () => Promise<void>; onConfigure: () => void; onRepositories: () => void; onDisconnect: (id: string) => Promise<void>; onExitDemo: () => void;
}) {
  const [name, setName] = useState(workspace?.name ?? ""); const [saving, setSaving] = useState(false); const [error, setError] = useState(""); const [access, setAccess] = useState<GitHubAccess | null>(null); const [accessError, setAccessError] = useState("");
  useEffect(() => { setName(workspace?.name ?? ""); }, [workspace?.id, workspace?.name]);
  const projectKey = projects.map((project) => project.id).join(",");
  const refreshAccess = useCallback(async () => { if (demo || !appConfigured) return; setAccessError(""); try { setAccess(await api<GitHubAccess>("/api/github/repositories")); } catch (reason) { setAccessError(message(reason)); } }, [appConfigured, demo, workspace?.id, projectKey]);
  useEffect(() => { void refreshAccess(); }, [refreshAccess]);
  const action = async (task: () => Promise<void>) => { setSaving(true); setError(""); try { await task(); } catch (reason) { setError(message(reason)); } finally { setSaving(false); } };
  return <>
    <section className="panel settings-card account-connection-card"><div className="panel-heading"><div><div className="eyebrow">YOUR GITHUB ACCOUNT</div><h3>{demo ? "Connect your own GitHub account" : `@${login}`}</h3></div><span className="account-connection-icon"><Github size={23} /></span></div><p className="settings-description">{demo ? "Sign in to create a workspace and choose which repositories you want to connect." : "Your GitHub account controls which installations and repositories are available to this workspace."}</p><div className="account-setting-actions"><button className="button secondary" onClick={onConfigure}><Settings2 size={14} /> Configure GitHub App</button>{demo ? <button className="button primary" onClick={onExitDemo}><Github size={14} /> Connect GitHub</button> : <button className="button quiet" disabled={saving} onClick={() => void action(onSignOut)}><LogOut size={14} /> Sign out</button>}</div></section>
    {!demo && workspace && <section className="panel settings-card workspace-settings-card"><div className="panel-heading"><div><div className="eyebrow">WORKSPACE</div><h3>Workspace details</h3></div><button className="text-link" onClick={onCreate}><Plus size={13} /> New workspace</button></div><form onSubmit={(event) => { event.preventDefault(); void action(() => onRename(name)); }}><label className="form-label" htmlFor="settings-workspace-name">Workspace name</label><div className="workspace-name-control"><input className="text-input" id="settings-workspace-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} required /><button className="button secondary" disabled={saving || name.trim() === workspace.name || !name.trim()}>{saving ? <LoaderCircle size={13} className="spin" /> : <Check size={13} />} Save</button></div><p className="settings-description"><LockKeyhole size={12} /> Owned by @{workspace.owner}</p></form></section>}
    <FormError text={error} />
    {!demo && <section className="panel settings-card repository-access-card"><div className="panel-heading"><div><div className="eyebrow">REPOSITORY ACCESS</div><h3>Repositories in this workspace</h3></div><button className="button primary" onClick={onRepositories}><Plus size={14} /> Add repositories</button></div><p className="settings-description">Choose what appears in Talos. GitHub’s App installation settings control the access you grant.</p><div className="connected-repository-list">{projects.length ? projects.map((project) => <div key={project.id}><Github size={17} /><span><strong>{project.fullName}</strong><small>{project.private ? "Private" : "Public"} · {project.defaultBranch}</small></span><button className="text-link" disabled={saving} onClick={() => { if (window.confirm(`Remove ${project.fullName} from ${workspace?.name ?? "this workspace"}? GitHub access and other workspaces are unchanged.`)) void action(() => onDisconnect(project.id)); }}>Disconnect</button></div>) : <div className="repository-access-empty">No repositories connected yet. Add one to discover its workflows and recent runs.</div>}</div><FormError text={accessError} /><div className="repository-access-links">{access?.installations.map((installation) => <a key={installation.id} href={installation.manageUrl} target="_blank" rel="noreferrer">{installation.account}: manage access on GitHub <ExternalLink size={12} /></a>)}<button className="text-link" onClick={() => void refreshAccess()}><RefreshCw size={12} /> Refresh access</button></div></section>}
  </>;
}
