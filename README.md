# Talos

*GitHub-connected CI orchestration*

Talos is a TypeScript GitHub Actions workspace. GitHub remains the execution engine: Talos discovers repository YAML and GitHub state, sends supported dispatches to GitHub, and reconciles the resulting runs.

## Architecture

- **Web:** React 19 + Vite, TypeScript, responsive workspace UI, SSE updates, and an explicitly read-only fixture mode.
- **API:** Express 5, server-side GitHub OAuth callback, GitHub App installation-token client, signed webhook endpoint, and REST synchronization.
- **Persistence:** SQLite via `better-sqlite3` stores owned workspaces, repository memberships, YAML-derived workflow definitions, recent run/PR snapshots, sync state, webhook delivery IDs, encrypted GitHub/AI credentials and user tokens, and audit events.
- **Recovery:** signed webhook deliveries trigger canonical GitHub API synchronization; a one-minute background reconciliation repairs missed/out-of-order updates. Browsers reload persisted state after SSE reconnect and when returning to a visible tab.
- **Execution:** dispatch and run controls call GitHub Actions APIs. No runner or repository command is executed in Talos.
- **Assistant:** optional account-level OpenAI, Anthropic, or OpenAI-compatible provider settings. Requests run on the server with authorized cached GitHub context; without an enabled provider, the assistant shows labeled observed facts.

## Local setup

Requirements: Node.js 22+ and npm.

1. Run `npm install` and `npm run dev`, then open `http://localhost:5173`. The defaults work without an `.env` file. Copy `.env.example` to `.env` if you need to change the origin, port, database path, or other server settings.
2. For a new local server, **Log in with GitHub** opens one-time server setup when login credentials are missing. You can also open `http://localhost:5173/setup/github` and click **Set up GitHub login → Create a GitHub App**. Review the App on GitHub and finish registration. Talos exchanges the one-time manifest code server-side and saves the generated credentials encrypted in SQLite. GitHub may require a globally unique App name. Registration must finish and return to Talos before login is available. Hosted setup requires the administrator token described below.
3. Once setup says **GitHub login is ready**, click **Log in with GitHub** and authorize your account. The same login action is also available on the home page. Talos validates browser-bound state and PKCE before creating an HttpOnly session. Expiring user tokens refresh automatically; access and refresh tokens remain encrypted on the server. If hosted sign-in is not configured, the home page explains that the server administrator must enable it.
4. In **Set up your organization**, enter the organization name to create its workspace. Continue to **Connect your first repository**, install the App on the GitHub organization or account you want to connect, and choose **Only select repositories** when appropriate. Return to Talos and connect your selected repository. Account setup appears on its own screen; workspace menus, search shortcuts, and the assistant become available when the GitHub App, organization workspace, and first repository are connected. Completing setup opens **Overview**. Repository access refreshes when you return from GitHub, and the installation callback reopens the repository picker for your selected workspace.
5. Use **Settings** to rename/create workspaces, connect or disconnect repositories, configure the GitHub App or AI provider, sign out, or open GitHub’s installation settings to change repository grants. The sidebar switches between your workspaces; the selected workspace is remembered on this device.

The wizard uses GitHub’s [App manifest registration flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest). You still approve App registration, account authorization, and repository installation on GitHub. Talos does not fabricate an account connection or grant itself repository access. Organization installation can require an organization owner’s approval.

An existing App can be connected using **Configure GitHub App → Use an existing App** at `/setup/github` or from Settings after login. Talos displays the exact callback/webhook URLs and verifies that the App ID, slug, and RSA private key identify the same App before saving. Enter its OAuth client ID/secret too. Blank saved secret fields preserve their current values. As an alternative, supply the `GITHUB_*` values in `.env` or your host’s secret manager; values saved through Settings take precedence.

The default callback URL is `http://localhost:5173/auth/github/callback`; Vite proxies `/auth`, `/api`, `/events`, and `/webhooks` to the API. For an existing App registered to a different callback, set `GITHUB_CALLBACK_URL` explicitly. Set `APP_URL` to the actual browser origin when changing deployment addresses.

The App requests Actions **read and write**, Contents **read**, Pull requests **read**, Checks **read**, and Metadata **read**. Add Contents **write** and Pull requests **write** in GitHub only if you want Talos to prepare a reviewed PR enabling manual dispatch. For public HTTPS origins, the wizard configures webhooks for `workflow_run`, `workflow_job`, `pull_request`, `check_run`, `check_suite`, and `push`. Local setup omits webhook configuration and event subscriptions entirely because GitHub rejects localhost webhook URLs even when inactive; it uses automatic reconciliation polling instead. After moving to a public HTTPS origin, add the webhook URL, matching secret, and event subscriptions in GitHub App settings. If you encountered a manifest error, return to `/setup/github` and start **Create app on GitHub** again to send a fresh manifest.

The home page shows the account setup sequence: **Log in → Set up organization → Connect repository**. The organization name labels a workspace owned by the signed-in account; it does not create a GitHub organization or shared team membership. GitHub organization selection and repository grants happen on GitHub during App installation. The home-page CI window is a non-interactive example with animated running indicators. **Demo login** opens the usable demo workspace. Demo mode remains labeled, read-only, and never sends fixture actions to GitHub.

## AI provider setup

After signing in and completing account setup, open **Settings → AI provider**. Choose **OpenAI**, **Anthropic**, or **OpenAI-compatible**, enter a model ID available to your account, and enter its API key. Compatible providers also need an API base URL; for a local Ollama server, use `http://localhost:11434/v1`. This address is reached from the Talos server, so localhost refers to the machine running Talos. Custom endpoints require HTTPS except for loopback HTTP; keys are optional for compatible providers without authentication. The adapters use OpenAI Responses, Anthropic Messages, or compatible Chat Completions, respectively.

**Test connection** sends a short request using the current form values without saving them. **Save provider** applies the configuration. Testing and assistant questions can incur provider usage charges. Settings belong to your signed-in account and apply across its workspaces. API keys are encrypted with the server’s stable session key, never returned by the settings API, and remain saved when the key field is blank for the same provider and endpoint. Changing providers or endpoints does not reuse a previous key. Disable **Enable AI assistant** to retain the configuration without using it, or choose **Remove provider** to delete it.

With a provider enabled, the workspace assistant sends your question and summaries of the selected repositories, workflows, recent runs, PRs, and check results to that provider. Repository access is rechecked against your GitHub account before context is sent. Requests include at most five repositories, eight recent runs per repository plus a selected older run, and five PRs/workflows per repository; larger context is marked as truncated. Raw logs, repository code, diffs, PR bodies, and check output are not included. Answers are labeled as AI responses with verified GitHub source links. Talos does not execute model actions or save conversations. OpenAI requests use `store: false`; other provider retention follows that provider’s policy. Demo mode never sends AI requests. Without an enabled provider, the assistant continues to show observed GitHub facts.

## Commands

The **Build application** workflow in `.github/workflows/build.yml` runs on pushes to `main`, pull requests, and manual dispatch. It uses Node.js 22, installs dependencies with `npm ci`, runs `npm test`, and builds the web app and API with `npm run build`. After connecting `GuidingBeacon/talos-ci` to Talos, synchronize it and open **Workflows → Build application** to run it manually.

- `npm run dev` — Vite browser app and the TypeScript API server.
- `npm test` — isolated in-memory tests for OAuth/PKCE, token refresh, setup access, workspace isolation, repository selection, AI provider settings/context, parsers, webhooks, and dispatch/reconciliation. GitHub and AI provider calls are mocked.
- `npm run build` — strict TypeScript check, production web bundle, and bundled API server.
- `npm start` — production API plus the built static web app; set `NODE_ENV=production`.

The API listens on `PORT` (default `3001`); `/healthz` is a readiness endpoint. The SQLite database path is configurable with `DATABASE_PATH`; new installations default to `data/talos.sqlite`. Existing `data/relay.sqlite` installations are detected automatically, and explicit database paths keep working. If `SESSION_SECRET` is absent, Talos creates a random `session.key` beside the database with owner-only permissions. Back up the database and that key together, or supply and preserve a stable `SESSION_SECRET` of at least 32 characters. Changing or losing the encryption key prevents existing credentials from being decrypted.

Use the header search, `⌘K` / `Ctrl+K`, or `/` to find pages, repositories, workflows, and runs. Arrow keys move through results; `Enter` opens a result and `Escape` closes search or a dialog. Dashboard metrics open the matching execution filters, and pull requests can be filtered by attention needed or draft status. The demo workspace is explicitly read-only.

The repository data panel shows loading, synchronization errors, and empty results separately, with discovered workflow/run/PR counts and the last successful synchronization for each repository. **Auto-sync every minute** runs while the Talos server is running; the browser refreshes after background synchronization and displays any synchronization failures. No webhook is required for local automatic synchronization. **Synchronize now** requests an immediate refresh. Empty views offer the next relevant action: synchronize, view workflows for a first run, add a workflow on GitHub, or review repository access. Missing data stays unknown until loaded, and a snapshot with no runs or pull requests does not report a clear blocker status. Synchronization failures keep the last loaded data visible with an explanation.

Use the sun/moon button in the header or **Settings → Appearance** to choose Light, Dark, or System. Appearance is saved on this device, applies before the app loads, and stays synchronized across tabs. Light is the default for visitors without a saved preference. Saved Dark or System choices are preserved; System follows changes to your device’s color scheme.

## Implemented behavior and limits

- Clone URL parsing accepts HTTPS, `git@github.com:owner/repo.git`, and `ssh://git@github.com/owner/repo.git`. Only GitHub.com is supported.
- Each workspace belongs to its signed-in account. Repository discovery uses the intersection of the user’s GitHub access and this App’s installations. Connecting a URL also verifies user access, looks up the installation using an App JWT, and checks the installation token. Data endpoints re-check user repository access; GitHub write actions additionally require push/maintain/admin permission. Workspace disconnect only removes the local membership and remains available if GitHub access has been revoked.
- Several workspaces/accounts can connect the same permitted repository without claiming it from each other. They share its cached GitHub snapshot while workspace names and membership remain private. Removing one connection preserves the other memberships. Existing repository connections migrate to their original owner’s first workspace. Workspaces are personal; team invitations and shared workspace roles are not implemented.
- Workflow definitions are parsed from `.github/workflows/*.yml` and `.yaml` files returned by GitHub. Declared triggers, jobs, dependencies, matrices, conditions, steps, reusable-workflow references, environments, permissions, manual inputs, and reusable-call inputs are represented as declarations. Expressions are not evaluated.
- A workflow without `workflow_dispatch` can be proposed on a new branch as a pull request. The operation requires user write access plus GitHub App Contents/Pull requests write permissions, is confirmed before sending, and never changes the default branch directly.
- Recent run records and open PR/check snapshots are persisted. The REST API returns job and step metadata when available. GitHub does not provide a universally available incremental live-log stream through these endpoints; Talos explains this and links to the GitHub run instead. Job-log downloads, artifact proxying, unresolved review-thread enumeration, and branch-protection required-check discovery are not implemented.
- GitHub API pagination is bounded to 10 pages per list request. Read requests retry transient server/rate-limit responses with bounded backoff; writes are not retried automatically to avoid accidental duplicate dispatches.
- GitHub App installation credentials are cached in memory for up to 50 minutes, not persisted. REST tokens/URLs are not included in logs.
- The assistant supports optional per-account AI providers and a deterministic observed-facts fallback. AI receives bounded cached summaries rather than raw logs or code, is instructed to treat repository content as untrusted evidence, and cannot execute actions. Responses may still be inaccurate; source links let users inspect the underlying GitHub records.

## Production deployment notes

Terminate HTTPS at the hosting edge, set `APP_URL` to the deployed origin and `NODE_ENV=production`, and update the GitHub App callback/webhook URLs accordingly. Set a high-entropy `TALOS_SETUP_TOKEN` of at least 24 characters in the host’s secret manager to authorize changes to server-wide App configuration. Production and non-local setup always require this token, even for a signed-in user; trusted loopback development setup is available without it. Setup tokens are entered only for the setup request, never saved by the client. Replacing the App or OAuth client identity invalidates existing sessions so users can authorize the new App.

Existing `RELAY_SETUP_TOKEN` configuration and setup headers remain supported. Session cookies and saved browser preferences keep their existing storage identifiers so the rebrand preserves sign-in, selected workspaces, and appearance.

Persist and back up the SQLite volume and encryption key. Use a single API process for this MVP because the installation-token cache, SSE fan-out, and reconciliation lock are process-local. For multi-instance deployment, move those pieces and the sync queue to shared infrastructure (for example Postgres plus a durable queue/pub-sub). Ensure the host supports long-lived SSE responses and configure proxy buffering/timeouts accordingly.

The App's read/write permissions are required only for the corresponding features. GitHub installation removal or revoked user access produces an actionable connection/permission error; reinstall/restore permissions and synchronize again.
