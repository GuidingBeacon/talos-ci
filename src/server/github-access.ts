import { githubCollection, type Json } from "./github.js";
import { githubSetting, installUrl } from "./configuration.js";
import type { GitHubAccess, GitHubInstallation, GitHubRepository } from "../shared/accounts.js";
import { listWorkspaces, ownedWorkspace, workspaceProjects } from "./workspaces.js";

export async function githubAccess(login: string, token: string, workspaceId?: string): Promise<GitHubAccess> {
  const workspace = workspaceId ? ownedWorkspace(login, workspaceId) : listWorkspaces(login)[0];
  const connected = new Set(workspace ? workspaceProjects(login, workspace.id).map((project) => project.full_name.toLowerCase()) : []);
  const result = await githubCollection<Json>(token, "/user/installations", "installations");
  const allowed = result.items.filter((installation) => String(installation.app_id) === githubSetting("GITHUB_APP_ID"));
  const installations: GitHubInstallation[] = [];
  const repositories: GitHubRepository[] = [];
  let truncated = result.truncated || allowed.length > 20;
  for (const installation of allowed.slice(0, 20)) {
    if (typeof installation.id !== "number") continue;
    const account = installation.account as Json | undefined;
    const accountName = typeof account?.login === "string" ? account.login : "GitHub account";
    const manageUrl = account?.type === "Organization"
      ? `https://github.com/organizations/${encodeURIComponent(accountName)}/settings/installations/${installation.id}`
      : `https://github.com/settings/installations/${installation.id}`;
    installations.push({ id: installation.id, account: accountName, repositorySelection: String(installation.repository_selection ?? "selected"), permissions: (installation.permissions ?? {}) as Json, manageUrl, suspended: Boolean(installation.suspended_at) });
    if (installation.suspended_at) continue;
    const visible = await githubCollection<Json>(token, `/user/installations/${installation.id}/repositories`, "repositories");
    truncated ||= visible.truncated;
    for (const repository of visible.items) {
      if (typeof repository.id !== "number" || typeof repository.full_name !== "string") continue;
      const owner = repository.owner as Json | undefined;
      repositories.push({ id: repository.id, name: String(repository.name ?? ""), owner: String(owner?.login ?? ""), fullName: repository.full_name, private: repository.private === true, defaultBranch: String(repository.default_branch ?? "main"), installationId: installation.id, connected: connected.has(repository.full_name.toLowerCase()) });
    }
  }
  return { repositories: [...new Map(repositories.map((repository) => [repository.id, repository])).values()].sort((a, b) => a.fullName.localeCompare(b.fullName)), installations, installUrl: installUrl(), truncated };
}
