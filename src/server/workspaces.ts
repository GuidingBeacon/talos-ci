import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import { HttpError } from "./errors.js";
import type { Workspace } from "../shared/accounts.js";
import type { ProjectRow } from "./integrations.js";

export function workspaceName(input: unknown): string {
  if (typeof input !== "string" || !input.trim() || input.trim().length > 80) throw new HttpError(400, "Use a workspace name between 1 and 80 characters.", "INVALID_WORKSPACE_NAME");
  return input.trim();
}

export function listWorkspaces(login: string): Workspace[] {
  // Preserve existing accounts without moving or deleting any repository snapshots.
  const legacy = db.prepare("SELECT id FROM projects WHERE added_by = ? AND NOT EXISTS (SELECT 1 FROM workspace_projects WHERE project_id=projects.id)").all(login) as { id: string }[];
  if (legacy.length) db.transaction(() => {
    const existing = db.prepare("SELECT id FROM workspaces WHERE owner = ? ORDER BY created_at LIMIT 1").get(login) as { id: string } | undefined;
    const id = existing?.id ?? createWorkspace(login, `${login}’s workspace`).id;
    const link = db.prepare("INSERT OR IGNORE INTO workspace_projects(workspace_id, project_id, created_at) VALUES (?, ?, ?)");
    for (const project of legacy) link.run(id, project.id, new Date().toISOString());
  })();
  return db.prepare("SELECT id, name, owner, created_at AS createdAt FROM workspaces WHERE owner = ? ORDER BY created_at, id").all(login) as Workspace[];
}

export function createWorkspace(login: string, name: unknown): Workspace {
  const workspace = { id: randomUUID(), name: workspaceName(name), owner: login, createdAt: new Date().toISOString() };
  db.prepare("INSERT INTO workspaces(id, name, owner, created_at) VALUES (?, ?, ?, ?)").run(workspace.id, workspace.name, login, workspace.createdAt);
  return workspace;
}

export function ownedWorkspace(login: string, id?: string): Workspace {
  const workspace = id
    ? db.prepare("SELECT id, name, owner, created_at AS createdAt FROM workspaces WHERE id=? AND owner=?").get(id, login) as Workspace | undefined
    : listWorkspaces(login)[0];
  if (!workspace) throw new HttpError(id ? 404 : 409, id ? "Workspace not found or you do not have access." : "Create a workspace before connecting repositories.", "WORKSPACE_REQUIRED");
  return workspace;
}

export function workspaceProjects(login: string, workspaceId: string): ProjectRow[] {
  ownedWorkspace(login, workspaceId);
  return db.prepare("SELECT p.* FROM projects p JOIN workspace_projects wp ON wp.project_id=p.id WHERE wp.workspace_id=? ORDER BY p.full_name").all(workspaceId) as ProjectRow[];
}

export function accessibleProjects(login: string): ProjectRow[] {
  listWorkspaces(login);
  return db.prepare("SELECT DISTINCT p.* FROM projects p JOIN workspace_projects wp ON wp.project_id=p.id JOIN workspaces w ON w.id=wp.workspace_id WHERE w.owner=?").all(login) as ProjectRow[];
}

export function linkProject(login: string, workspaceId: string, projectId: string): void {
  ownedWorkspace(login, workspaceId);
  db.prepare("INSERT OR IGNORE INTO workspace_projects(workspace_id, project_id, created_at) VALUES (?, ?, ?)").run(workspaceId, projectId, new Date().toISOString());
}

export function unlinkProject(login: string, workspaceId: string, projectId: string): void {
  ownedWorkspace(login, workspaceId);
  db.prepare("DELETE FROM workspace_projects WHERE workspace_id=? AND project_id=?").run(workspaceId, projectId);
  // Remove abandoned cache records; other workspaces retain their own connection.
  db.prepare("DELETE FROM projects WHERE id=? AND NOT EXISTS (SELECT 1 FROM workspace_projects WHERE project_id=?)").run(projectId, projectId);
}
