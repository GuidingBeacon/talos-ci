import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkspaceDataStatus } from "./WorkspaceDataStatus.js";
import type { DataStatusProject } from "./WorkspaceDataStatus.js";

const repository: DataStatusProject = {
  id: "guidingbeacon/talos-ci", fullName: "GuidingBeacon/talos-ci", defaultBranch: "main",
  syncedAt: "2026-11-11T20:00:00Z", sync: { status: "connected" },
};
const noop = () => {};
function render(overrides: Partial<ComponentProps<typeof WorkspaceDataStatus>> = {}): string {
  return renderToStaticMarkup(createElement(WorkspaceDataStatus, {
    view: "overview", projects: [repository], loading: false, loaded: true, error: "",
    counts: { workflows: 0, runs: 0, pulls: 0, activity: 0 },
    onSync: noop, onWorkflows: noop, onAccess: noop,
    ...overrides,
  }));
}

test("initial loading is visible without claiming that zero executions were found", () => {
  const html = render({ loading: true, loaded: false });
  assert.match(html, /Loading repository data/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /disabled=""/);
  assert.doesNotMatch(html, /0 executions|No workflows discovered|data is available/);
});

test("a connected repository that has never synchronized offers synchronization instead of claiming it is empty", () => {
  const html = render({ projects: [{ ...repository, syncedAt: null, sync: undefined }] });
  assert.match(html, /Waiting for the first synchronization/);
  assert.match(html, /No successful synchronization yet/);
  assert.match(html, /Synchronize now/);
  assert.doesNotMatch(html, /No workflows discovered|Add a workflow on GitHub/);
});

test("confirmed empty workflow results show where to add a workflow and the last successful sync", () => {
  const html = render({ view: "workflows" });
  assert.match(html, /No workflows discovered yet/);
  assert.match(html, /default branch/);
  assert.match(html, /https:\/\/github.com\/GuidingBeacon\/talos-ci\/actions\/new/);
  assert.match(html, /datetime="2026-11-11T20:00:00Z"/i);
  assert.match(html, /Repository synchronization details/);
  assert.match(html, /Auto-sync every minute/);
});

test("a discovered workflow with no runs offers a path to the first execution", () => {
  const html = render({ counts: { workflows: 1, runs: 0, pulls: 0, activity: 0 } });
  assert.match(html, /ready for a first run/);
  assert.match(html, /1 workflow is available/);
  assert.match(html, /View workflows/);
  assert.doesNotMatch(html, /No workflows discovered|Add a workflow on GitHub/);
});

test("an empty pull request view explains a valid empty result without implying that workflow data is missing", () => {
  const html = render({ view: "pulls", counts: { workflows: 1, runs: 1, pulls: 0, activity: 0 } });
  assert.match(html, /No open pull requests/);
  assert.match(html, /latest synchronization found no open pull requests/);
  assert.match(html, /https:\/\/github.com\/GuidingBeacon\/talos-ci\/pulls/);
  assert.doesNotMatch(html, /No workflows discovered|ready for a first run/);
});

test("failed reads show the error and retry action without claiming a successful empty result", () => {
  const html = render({ loaded: false, error: "Could not reach the server." });
  assert.match(html, /Repository data needs attention/);
  assert.match(html, /Could not reach the server/);
  assert.match(html, /Retry synchronization/);
  assert.match(html, /Review repository access/);
  assert.doesNotMatch(html, /No workflows discovered|Showing the last loaded data/);
});

test("synchronization failures explain cached data and expose the affected repository", () => {
  const html = render({
    projects: [{ ...repository, sync: { status: "error", message: "GitHub App access was revoked." } }],
    counts: { workflows: 1, runs: 1, pulls: 0, activity: 0 },
  });
  assert.match(html, /Repository data needs attention/);
  assert.match(html, /GuidingBeacon\/talos-ci: GitHub App access was revoked/);
  assert.match(html, /Showing the last loaded data/);
  assert.match(html, /1<\/strong> execution/);
  assert.doesNotMatch(html, /Repository data is available/);
});

test("populated views use a compact summary and multi-repository sync time reflects the oldest snapshot", () => {
  const other = { ...repository, id: "acme/api", fullName: "acme/api", syncedAt: "2026-11-11T21:00:00Z" };
  const html = render({ projects: [other, repository], counts: { workflows: 2, runs: 3, pulls: 1, activity: 4 } });
  assert.match(html, /panel compact/);
  assert.match(html, /Repository data is available/);
  assert.match(html, /2<\/strong> repositories connected/);
  assert.match(html, /Last successful sync: <time datetime="2026-11-11T20:00:00Z"/i);
  const refreshing = render({ loading: true, counts: { workflows: 1, runs: 1, pulls: 0, activity: 0 } });
  assert.match(refreshing, /panel compact/);
  assert.match(refreshing, /Repository data is available/);
  assert.match(refreshing, /sr-only[^>]*role="status">Refreshing repository data/);
  assert.doesNotMatch(refreshing, /<p>Keeping your current data/);
});

test("background refresh preserves empty-state guidance, actions, and known failures", () => {
  const empty = render({ loading: true, counts: { workflows: 1, runs: 0, pulls: 0, activity: 0 } });
  assert.match(empty, /Your workflows are ready for a first run/);
  assert.match(empty, /View workflows/);
  assert.match(empty, /View GitHub Actions/);
  const failed = render({ loading: true, error: "GitHub access was revoked." });
  assert.match(failed, /Repository data needs attention/);
  assert.match(failed, /GitHub access was revoked/);
  assert.match(failed, /Showing the last loaded data/);
  assert.match(failed, /Review repository access/);
});
