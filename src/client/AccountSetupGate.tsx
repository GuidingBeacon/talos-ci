import { useState } from "react";
import type { ReactNode } from "react";
import { AlertCircle, ArrowRight, CheckCircle2, Github, LoaderCircle, LockKeyhole, LogOut } from "lucide-react";
import type { Workspace } from "../shared/accounts.js";
import { APP_NAME } from "../shared/branding.js";
import { WorkspaceOnboarding } from "./AccountSetup.js";
import { OnboardingSteps } from "./OnboardingSteps.js";
import { TalosMark } from "./TalosMark.js";

interface WorkspaceAccess {
  demo: boolean;
  workspace: Workspace | null;
  projectCount: number;
  appConfigured: boolean;
}

export function workspaceIsReady({ demo, workspace, projectCount, appConfigured }: WorkspaceAccess): boolean {
  return demo || Boolean(workspace && projectCount > 0 && appConfigured);
}

interface AccountSetupGateProps extends WorkspaceAccess {
  login: string;
  workspaces: Workspace[];
  switchingWorkspace: boolean;
  error: string;
  notice: string;
  onHome: () => void;
  onCreate: (name: string) => Promise<void>;
  onSelect: (id: string) => Promise<void>;
  onRepositories: () => void;
  onConfigure: () => void;
  onSignOut: () => Promise<void>;
  appearance: ReactNode;
  dialogs: ReactNode;
  children: ReactNode;
}

/** Incomplete accounts render only setup, keeping workspace navigation unmounted. */
export function AccountSetupGate(props: AccountSetupGateProps) {
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  if (workspaceIsReady(props)) return props.children;

  const action = async (task: () => Promise<void>) => {
    setBusy(true); setActionError("");
    try { await task(); }
    catch (reason) { setActionError(reason instanceof Error ? reason.message : "The request could not be completed. Try again."); }
    finally { setBusy(false); }
  };
  return <div className="account-setup-page">
    <a className="skip-link" href="#account-setup-content">Skip to account setup</a>
    <header className="account-setup-header">
      <div className="brand"><button className="brand-home" type="button" onClick={props.onHome} aria-label={`${APP_NAME} overview`}><TalosMark /><span>{APP_NAME}</span></button></div>
      <div className="account-setup-controls">
        <span className="account-setup-login">@{props.login}</span>
        {props.appearance}
        <button className="button quiet" type="button" disabled={busy} onClick={() => void action(props.onSignOut)}>{busy ? <LoaderCircle size={14} className="spin" /> : <LogOut size={14} />} Sign out</button>
      </div>
    </header>
    <main id="account-setup-content" className="account-setup-content" tabIndex={-1}>
      <p className="account-setup-label">Complete account setup to open your workspace</p>
      {props.workspaces.length > 1 && <div className="account-setup-workspace"><label className="form-label" htmlFor="setup-workspace">Continue setting up a workspace</label><select className="text-input" id="setup-workspace" value={props.workspace?.id ?? ""} disabled={busy || props.switchingWorkspace} onChange={(event) => { const id = event.target.value; void action(() => props.onSelect(id)); }}>
        {!props.workspace && <option value="" disabled>Choose a workspace</option>}
        {props.workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
      </select></div>}
      {props.notice && <div className="success-notice" role="status"><CheckCircle2 size={16} /><span>{props.notice}</span></div>}
      {(props.error || actionError) && <div className="error-notice" role="alert"><AlertCircle size={16} /><span>{props.error || actionError}</span></div>}
      {!props.workspace ? <WorkspaceOnboarding login={props.login} onCreate={props.onCreate} /> : <div className="workspace-onboarding">
        <OnboardingSteps current={3} />
        <div className="onboarding-connected"><CheckCircle2 size={15} /> {props.workspace.name}</div>
        <div className="onboarding-heading"><span className="empty-orbit"><Github size={27} /></span><h1>Connect your first repository.</h1><p>Choose a GitHub repository to finish setup. Your workflows, recent runs, and pull requests will appear in Overview.</p></div>
        <div className="panel onboarding-form">
          <p className="account-setup-repository-note">{props.appConfigured ? "Grant Talos access on GitHub, then select the repository you want in this workspace." : "Finish configuring the GitHub App to grant repository access and complete setup."}</p>
          <button className="button primary" type="button" onClick={props.appConfigured ? props.onRepositories : props.onConfigure}><Github size={15} /> {props.appConfigured ? "Choose first repository" : "Complete GitHub configuration"} <ArrowRight size={14} /></button>
          <span className="onboarding-owner"><LockKeyhole size={13} /> You choose which repositories Talos can access on GitHub.</span>
        </div>
      </div>}
    </main>
    {props.dialogs}
  </div>;
}
