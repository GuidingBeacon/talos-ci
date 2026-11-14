import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError } from "./api.js";
import { RepositoryAccessHelp, repositoryInstallationIssue } from "./RepositoryAccessHelp.js";

const cloneUrl = "https://github.com/sooperset/mcp-atlassian.git";
function issue(details: Record<string, unknown> = {}) {
  return repositoryInstallationIssue(new ApiError("No App installation", 403, false, { code: "APP_NOT_INSTALLED", ...details }), cloneUrl)!;
}
function render(publicRepository: boolean, manageUrl?: string) {
  return renderToStaticMarkup(createElement(RepositoryAccessHelp, { issue: issue({ repository: { private: !publicRepository } }), installUrl: "https://github.com/apps/talos/installations/new", manageUrl, busy: false, autoFocus: false, onRetry: () => {} }));
}

test("public repositories offer owner installation and a fork alternative that explains which data Talos will show", () => {
  const html = render(true);
  assert.match(html, /Only select repositories/);
  assert.match(html, /sooperset/);
  assert.match(html, /Retry connection/);
  assert.match(html, /https:\/\/github.com\/sooperset\/mcp-atlassian\/fork/);
  assert.match(html, /your fork’s workflows and pull requests/);
  assert.match(html, /https:\/\/github.com\/apps\/talos\/installations\/new/);
});

test("private repositories direct users to owner approval and existing installation settings without suggesting a public fork", () => {
  const manageUrl = "https://github.com/organizations/sooperset/settings/installations/123";
  const html = render(false, manageUrl);
  assert.match(html, /Ask the repository owner or an organization owner/);
  assert.match(html, /Manage repository access/);
  assert.ok(html.includes(manageUrl));
  assert.doesNotMatch(html, /Fork on GitHub|\/mcp-atlassian\/fork|even though it is public/);
});

test("only installation errors offer installation recovery; old or malformed error metadata has safe fallbacks", () => {
  assert.equal(repositoryInstallationIssue(new ApiError("Denied", 403, false, { code: "REPOSITORY_ACCESS_DENIED" }), cloneUrl), null);
  assert.equal(repositoryInstallationIssue(new Error("APP_NOT_INSTALLED"), cloneUrl), null);
  assert.equal(issue().publicRepository, false);
  for (const installUrl of ["invalid link", "javascript:alert(1)", "https://untrusted.example/apps/talos/installations/new"]) assert.equal(issue({ installUrl }).installUrl, null);
  const installUrl = "https://github.com/apps/talos/installations/new";
  assert.equal(issue({ installUrl }).installUrl, installUrl);
});
