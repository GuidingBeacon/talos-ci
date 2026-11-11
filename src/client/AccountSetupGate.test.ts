import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Workspace } from "../shared/accounts.js";
import { AccountSetupGate } from "./AccountSetupGate.js";
import { RepositoryPicker } from "./AccountSetup.js";

const workspace: Workspace = { id: "acme", name: "Acme engineering", owner: "morgan", createdAt: "2026-11-11T12:00:00Z" };
const noop = () => {};
const menu = createElement("nav", { "aria-label": "Primary navigation" }, "Overview · Executions · Workflows · Pull requests · Settings");

function render(overrides: Partial<ComponentProps<typeof AccountSetupGate>> = {}): string {
  return renderToStaticMarkup(createElement(AccountSetupGate, {
    demo: false, workspace: null, projectCount: 0, appConfigured: true,
    login: "morgan", workspaces: [], switchingWorkspace: false, error: "", notice: "",
    onHome: noop, onCreate: async () => {}, onSelect: async () => {}, onRepositories: noop, onConfigure: noop, onSignOut: async () => {},
    appearance: null, dialogs: null, children: menu,
    ...overrides,
  }));
}

test("a signed-in account without an organization gets setup without mounting workspace menus", () => {
  function WorkspaceMenus(): never { throw new Error("Workspace menus must not mount during setup"); }
  const html = render({ children: createElement(WorkspaceMenus) });
  assert.match(html, /Set up your organization/);
  assert.match(html, /Organization name/);
  assert.match(html, /Sign out/);
  assert.doesNotMatch(html, /Primary navigation|Search workspace|Workspace assistant/);
});

test("creating an organization advances to repository setup while keeping menus unavailable", () => {
  const html = render({ workspace, workspaces: [workspace] });
  assert.match(html, /Acme engineering/);
  assert.match(html, /Connect your first repository/);
  assert.match(html, /Choose first repository/);
  assert.doesNotMatch(html, /Primary navigation|Organization name/);
  const withPicker = render({ workspace, workspaces: [workspace], dialogs: createElement(RepositoryPicker, {
    appConfigured: true, installUrl: "https://github.com/apps/talos/installations/new", firstRepository: true,
    onClose: noop, onConfigure: noop, onConnected: async () => {},
  }) });
  assert.match(withPicker, /role="dialog"/);
  assert.match(withPicker, /Grant repository access/);
  assert.doesNotMatch(withPicker, /Primary navigation/);
});

test("workspace menus become available after connecting a repository and return to setup after the last disconnection", () => {
  const complete = render({ workspace, projectCount: 1 });
  assert.match(complete, /Primary navigation/);
  assert.match(complete, /Overview/);
  assert.doesNotMatch(complete, /Complete account setup/);
  const disconnected = render({ workspace, projectCount: 0 });
  assert.match(disconnected, /Choose first repository/);
  assert.doesNotMatch(disconnected, /Primary navigation/);
});

test("missing GitHub App configuration cannot expose menus even for a workspace with cached repositories", () => {
  const html = render({ workspace, projectCount: 1, appConfigured: false });
  assert.match(html, /Complete GitHub configuration/);
  assert.doesNotMatch(html, /Primary navigation/);
});

test("incomplete workspaces can switch to an existing workspace and explicit demo sessions retain demo navigation", () => {
  const other = { ...workspace, id: "other", name: "Other workspace" };
  const incomplete = render({ workspace: other, workspaces: [workspace, other] });
  assert.match(incomplete, /Continue setting up a workspace/);
  assert.match(incomplete, /value="acme"/);
  assert.doesNotMatch(incomplete, /Primary navigation/);
  const demo = render({ demo: true, appConfigured: false });
  assert.match(demo, /Primary navigation/);
  assert.doesNotMatch(demo, /Complete account setup/);
});
