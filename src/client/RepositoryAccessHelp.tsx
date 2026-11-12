import { useEffect, useId, useRef } from "react";
import { ArrowUpRight, GitFork, LockKeyhole, RefreshCw } from "lucide-react";
import { parseRepositoryUrl } from "../shared/repository.js";
import type { RepositoryCoordinate } from "../shared/repository.js";
import { ApiError } from "./api.js";

export interface RepositoryInstallationIssue {
  repository: RepositoryCoordinate;
  publicRepository: boolean;
  installUrl: string | null;
}

export function repositoryInstallationIssue(reason: unknown, cloneUrl: string): RepositoryInstallationIssue | null {
  if (!(reason instanceof ApiError) || reason.code !== "APP_NOT_INSTALLED") return null;
  let repository: RepositoryCoordinate;
  try { repository = parseRepositoryUrl(cloneUrl); } catch { return null; }
  const metadata = reason.details?.repository;
  let installUrl: string | null = null;
  try {
    if (typeof reason.details?.installUrl === "string") {
      const link = new URL(reason.details.installUrl);
      if (link.origin === "https://github.com" && /^\/apps\/[\w-]+\/installations\/new$/.test(link.pathname)) installUrl = link.href;
    }
  } catch { /* The parent can still provide the configured App installation link. */ }
  return { repository, publicRepository: Boolean(metadata && typeof metadata === "object" && "private" in metadata && metadata.private === false), installUrl };
}

export function RepositoryAccessHelp({ issue, installUrl, manageUrl, busy, autoFocus, onRetry }: { issue: RepositoryInstallationIssue; installUrl: string | null; manageUrl?: string; busy: boolean; autoFocus: boolean; onRetry: () => void }) {
  const title = useId();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { if (autoFocus) ref.current?.focus(); }, [autoFocus]);
  const { repository } = issue;
  const repositoryUrl = `https://github.com/${repository.fullName}`;
  const accessUrl = manageUrl ?? issue.installUrl ?? installUrl;
  return <section ref={ref} tabIndex={-1} className="repository-access-help" aria-labelledby={title}>
    <div className="repository-access-help-heading"><LockKeyhole size={19} /><div><h3 id={title}>Talos needs repository access</h3><a href={repositoryUrl} target="_blank" rel="noreferrer">{repository.fullName} <ArrowUpRight size={12} /></a></div></div>
    <p>Signing in or providing a clone URL doesn’t grant Talos access. Talos requires its GitHub App to be installed for this repository{issue.publicRepository ? ", even though it is public" : ""}.</p>
    <ol>
      <li>{manageUrl ? <>Open the App’s access settings for <strong>{repository.owner}</strong>.</> : <>Open the GitHub App installation page and choose <strong>{repository.owner}</strong>.</>}</li>
      <li>Choose <strong>Only select repositories</strong>, add <strong>{repository.name}</strong>, then save or install. If GitHub requests owner approval, wait for it to be approved.</li>
      <li>Return to Talos and retry the connection.</li>
    </ol>
    <div className="repository-access-help-actions">{accessUrl && <a className="button primary" href={accessUrl} target="_blank" rel="noreferrer">{manageUrl ? "Manage repository access" : "Install GitHub App"} <ArrowUpRight size={13} /></a>}<button className="button secondary" type="button" disabled={busy} onClick={onRetry}><RefreshCw size={13} /> Retry connection</button></div>
    <div className="repository-access-help-alternative"><strong>Don’t administer {repository.owner}?</strong><p>Ask the repository owner or an organization owner to grant the App access.{issue.publicRepository && <> You can also fork this public repository into an account you control, install the App for your fork, and connect the fork’s URL. Talos will then show your fork’s workflows and pull requests.</>}</p>{issue.publicRepository && <a className="text-link" href={`${repositoryUrl}/fork`} target="_blank" rel="noreferrer"><GitFork size={13} /> Fork on GitHub <ArrowUpRight size={12} /></a>}</div>
    <a className="text-link repository-access-help-docs" href="https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party" target="_blank" rel="noreferrer">GitHub installation guide <ArrowUpRight size={12} /></a>
  </section>;
}
