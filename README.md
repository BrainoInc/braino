# Braino

Braino is an open knowledge system for durable decisions, rules, evidence, and
their relationships. This repository is the sole upstream for the open product.

This tree contains the supported single-workspace, self-hosted product:

- `@braino/shared` — entity types, identifiers, policies, and URL conventions
- `@braino/ui` — application shell, design primitives, provider logos, and plugin-management UI
- `@braino/plugin-runtime` — versioned manifests and capability contracts for plugins
- `@braino/db` — PostgreSQL schema and source-of-truth storage
- `@braino/host` — workspace, collection, person, and template services
- `@braino/index` — retrieval, ranking, embeddings, and Qdrant integration
- `@braino/web` — first-run setup, owner sign-in, workspace home, collection reader, and record authoring

Extensions are found on the [extension marketplace](https://marketplace.braino.dev), the only place they are listed. Its Install button sends a workspace owner back to their own instance, which shows the access the extension asks for and installs it once the owner confirms (`/extensions/install`). Owners manage what they installed under **Admin → Extensions** (`/extensions/installed`). Developers publish manifests and versioned components in the separate [Braino marketplace](https://github.com/BrainoInc/marketplace).

A release is cut when a version bump merges to main. Each one publishes the
reusable packages above except `@braino/web`, plus `@braino/connector-plugins` as immutable tarball
assets beside the application image. Hosted Braino consumes those assets instead of carrying a second copy of
the core implementation.

The supported deployment is one application image running the web process and
the Braino Times scheduler, one stateless CodeLinker service, one stateless
Wasmtime plugin host, one PostgreSQL source of truth, and one rebuildable Qdrant index. Core authoring, team access,
deterministic search, Braino Times, MCP, generic webhooks, GitHub import, and
operations work without a model provider.

## Self-hosting

```sh
cp .env.example .env
# Fill all five secrets in .env with independent `openssl rand -base64 32` values.
docker compose up -d --build
curl --fail http://localhost:3000/healthz
curl --fail http://localhost:3000/healthz/qdrant
```

`/healthz` checks PostgreSQL and `/healthz/qdrant` checks the retrieval index;
point an uptime monitor at both. The `scheduler` service also syncs Slack,
Notion and Google Drive connectors again once their last sync is an hour old
(`BRAINO_CONNECTOR_SYNC_MS`), and, when `OPENROUTER_API_KEY` is set, works out
how the workspace's collections relate, a small batch a minute.

`BRAINO_SETUP_TOKEN` is a per-deployment bootstrap secret, not a default
embedded in the image or a Braino Cloud credential. Generate it yourself—or
have deployment automation generate it—and keep it in the deployment's private
environment; the Docker path above stores it in the host's uncommitted `.env`.
It prevents the first visitor to a publicly reachable, uninitialized instance
from claiming ownership. After the sole workspace is created, first-run setup
is closed and the token cannot initialize another workspace.

Open `http://localhost:3000`, enter `BRAINO_SETUP_TOKEN`, and create the owner and
sole workspace. Braino then opens **Defaults**, where the owner chooses a
provider for the chat model and one for the embedding model. Several providers
can keep their saved settings for each, while exactly one verified provider is
in use. Each provider is set up and tested on its own; chat can use a different
provider and API key from embeddings. The embedding provider learns its vector
width from the live response, and the dashboard stays closed until both models
have a verified provider in use. Ollama's
default models are already filled in and the normal Compose boot downloads
them automatically. Each OpenAI provider asks for and encrypts its own API key.

Whoever runs the deployment can choose the models instead. Set
`BRAINO_CHAT_PLUGIN` and `BRAINO_EMBEDDING_PLUGIN` to plugins the image
includes, with `BRAINO_CHAT_MODEL`, `BRAINO_CHAT_API_KEY`,
`BRAINO_EMBEDDING_MODEL` and `BRAINO_EMBEDDING_API_KEY` as each plugin needs
(`.env.example` lists them). Braino then installs, tests and puts those models
in use by itself, when it starts and as soon as the workspace is created, and
Defaults shows them as set by the deployment with nothing to choose. A model
the environment leaves out, or names incompletely, is asked for in Defaults as
before, and the log says what is missing. Changing a setting and restarting
changes the model. With `BRAINO_OPERATOR_URL` set to the web address where you
manage the deployment, Defaults links there instead of naming these settings.

For a managed service that provisions chat, embeddings and email through
its own installer, set `BRAINO_MANAGED_PROVIDERS=1` on the web service.
Owners can start onboarding while the managed providers come online.
The flag hides manual provider setup and protects the managed installations.
It does not install providers. Keep it unset on self-hosted deployments.
Team chat and source extensions remain available in either mode.

The first owner can connect an agent or choose **Skip** to pick collections
directly. Under **Connect agent**, run the setup command or add Braino to
one agent. Under **Test connection**, use **Copy full prompt** to send the
complete request and standing instructions in a new chat.

The agent drafts a list of the tools the owner uses and how they use them.
**Continue** becomes available once the agent saves the approved list in
Agents chats. Anyone with access to that collection can read the list.
Braino uses optional goals and edits during review only for recommendations.
For a software development team, Braino preselects GitHub
codebase, pull requests and issues together unless the team uses GitLab or
Bitbucket instead. The owner can choose each collection separately. One
GitHub connection fills all the GitHub collections they select.

Only the collections the owner confirms are added to the defaults.
Connecting apps and inviting people are optional.

When invited members connect their agents, Braino asks for the same summary
in their own chats. Only the original owner can submit a draft for workspace
setup. Agents of members with write access to Agents chats post a connection
note there. The summary stays private.

Opening a workspace link or signing back in resumes the unfinished step.
Upgrading alone does not enroll existing members.

To spare the owner from finding and pasting the setup token, give them a setup
link: the deployment's address followed by `#setup=` and the token, for example
`https://braino.example.com/#setup=<BRAINO_SETUP_TOKEN>`. The setup page then
asks for no token and takes it out of the address bar. The link may also carry
answers you already have (`workspace_name`, `workspace_handle`, `owner_name`,
`owner_username`, `owner_email`, joined with `&`), which the page fills in. It
never carries the password. Everything after the `#` stays in the browser, so
the token reaches no server log. Treat the link as you treat the token.

The application port binds to loopback; the optional Caddy
profile is the supported way to expose Braino publicly. Records
can be captured from a collection page or created, related, transitioned, and
superseded through its compatible `/<collection-handle>/api/changesets.json`
endpoint; the adjacent `api/authoring-contract.json` endpoint describes the
supported operations and shapes.

The owner opens **Admin** for the deployment overview and workspace settings,
including its name, constitution, and Braino Times publication timezone and
public visibility. The scheduler publishes at most one edition per local
calendar day; PostgreSQL keeps every edition, and signed-out readers see only
stories from public collections. The same console is the single path to
people and roles, source connections, webhooks, GitHub sync, and agent/MCP
access. It reports configuration readiness without displaying secret values;
privileged backup, restore, and upgrade commands stay on the host.

Every workspace requires one chat provider and one embedding provider in use;
the dashboard stays closed until both are ready. **Admin › Defaults** is the one
place to choose, set up, test and switch the provider for each job: chat model,
embedding model, email delivery and team chat. The providers that ship with
Braino (OpenAI Chat, OpenAI Embeddings, Ollama Chat, Ollama Embeddings,
Anthropic Chat, Voyage Embeddings, Slack, Resend and SMTP) are chosen there and keep
separate settings and secrets. **Extensions** holds what the workspace adds from
the marketplace; a chat extension added there appears in Defaults as one more
provider to choose. The default stack pulls the
`qwen3.5:4b` chat model and the 270M text-only
`embeddinggemma-2:270m` model into its own local volume. Each plugin runs as a digest-pinned WebAssembly
Component and can reach only the operator-approved `ollama:11434` service on
the private Compose network. The retrieval scheduler embeds pending source
documents and projects the resulting vectors to Qdrant; workspace content,
model input, completions, and vectors do not pass through Braino Cloud or
another Braino instance. The workspace dashboard remains unavailable until
exactly one active provider for each required model capability has passed its
live check. Switching is an atomic selection change: the previous provider
stays installed and ready to restore.
The two OpenAI plugins use capability-specific contracts and can reach only
`https://api.openai.com`. Each key is sealed into only that plugin's sandbox,
encrypted in the workspace database, and never returned by the application.

Señor Braino and other agents connect directly to the deployment over stateless
MCP. Open **MCP** on the workspace page, copy this instance's `/mcp` URL, then
add it in ChatGPT with **Add custom MCP server** and choose OAuth. The instance
publishes its own protected-resource and authorization-server metadata, registers
public clients dynamically, requires authorization-code PKCE, rotates refresh
tokens, and binds every grant to this exact MCP resource. Its PostgreSQL database
is the only token store: credentials, MCP requests, and workspace records never
pass through Braino production or another installation.

Coding agents connect with one command, shown on the **Agent access** page:
`npx braino connect <workspace> --host <this instance's origin>`. It signs in
once through the browser (the OAuth device authorization grant at `/device`),
then adds Braino's MCP server and hook to Claude Code, Codex, Cursor, VS Code
and Gemini CLI: in the project it runs in, in files a team commits, or, for a
personal workspace, in the person's own settings for every project. The hook
script ships in the same `braino` package and is served at
`/agents/braino-hook.mjs`. The hook names the agent it briefs; an agent that
connects over MCP without a briefing in the last day is asked, in the server's
instructions, to tell its person to set the hook up.

The endpoint serves a stable profile, deterministic briefs and search, record
reads, feedback, and atomic changesets without requiring a model provider. MCP
clients that do not support OAuth can instead create a named personal access
token from the same page. All access tokens are stored only as SHA-256 digests
and remain bound to their creator's live workspace membership.

PostgreSQL and Qdrant use named volumes and are not exposed on host ports. Plain
HTTP on port 3000 is the default. For a public DNS name with automatic HTTPS,
set `BRAINO_HOST` and `BRAINO_PUBLIC_HOST`, then start with
`docker compose --profile tls up -d --build`.

Workspace owners can create generic incoming webhooks from **Integrations**.
POST `{"operations":[...],"reason":"..."}` to the one-time secret URL and
send a unique `Idempotency-Key` header. Deliveries use the same authoring
policies, history, permissions, and changeset response as Braino's API; retrying
the same key returns the original response without writing twice.

Owners can connect Slack, Notion, and Google Drive from the same page. They are
built-in `source.pull` plugins using the same versioned manifest and capability
protocol that other plugin categories will use. The manifest declares each
plugin's capability contract versions and network destinations; Braino rejects
incompatible or mismatched definitions before execution. When invoked,
third-party code runs only as a digest-pinned WebAssembly Component in a fresh
Wasmtime sandbox. It receives no ambient WASI capabilities: configuration,
secrets, allowlisted HTTPS, and
explicit operator-approved local services are mediated by the instance-local
plugin host. Ordinary plugin calls have no Braino-operated relay in their data
path. PostgreSQL stores the immutable component bytes by their
computed SHA-256 digest. The application is the only invocation broker: it
selects the active installation by workspace and capability, validates the requested
capability, opens only that installation's secrets, and sends one complete
envelope to the private host.

Chat and embedding providers use the same boundary. Braino depends only on the
versioned `chat.complete` and `embedding.embed` contracts; model names,
credentials, endpoints, and provider-specific request formats belong to the
installed plugin. The application validates canonical inputs and outputs on
both sides of every invocation, and resolves exactly one active provider for
each capability. The public `@braino/host/model-plugins` module owns installation,
verification, selection, readiness, and removal rules so self-hosted and Hosted
Braino use the same contract. Adding another provider therefore requires a
conforming plugin, not a provider branch in Braino.

Email providers follow the same rule. Open **Admin › Defaults › Email
delivery** and choose the bundled Resend plugin, with a verified sender and a
workspace-owned API key, or the bundled SMTP plugin, with any mail server, its
port, TLS or STARTTLS, and an optional login. Connecting explicitly sends one
test message and only then enables the plugin. Braino calls the versioned
`email.send` contract; recipients, subject, and text or HTML content cross that
boundary, while the sender, request format, and credential remain owned by the
plugin. Only one email provider is enabled per workspace, so another provider
plugin can replace either without changing application code. A mail server on
the server's private network, such as a relay at `mailpit:1025`, must be added
to `BRAINO_PLUGIN_LOCAL_NETWORK_HOSTS`, the same list that admits Ollama. The enabled provider also
powers collaborator invitations and password recovery. Owners invite by email;
the recipient follows a one-use, 48-hour link and chooses their own name,
username, and password. Recovery uses the same hashed one-use-link lifecycle,
expires after one hour, rate-limits repeated requests, and ends every earlier
session when the password changes.

Workspace owners can connect Slack, Notion and Google Drive during onboarding
or from **Sources**. Choose the app and approve access in the provider's
browser window. A Slack admin or owner must approve the import. Invite Braino
to each public, non-shared channel to import. Select the pages to share in
Notion and pick individual files in Google Drive. Braino imports Docs,
Sheets, Slides and text files into private collections.

OAuth appears first for providers enabled at the gateway. Linear, Jira,
Confluence, Resend and OpenRouter use the same flow in their configuration
forms. GitHub uses its own App installation. The separate GitHub Issues and
Discussions extension can authorize a read-only GitHub App for a single repository
and its optional decision record folder. Use **Enter credentials manually**
to supply an existing key instead. This remains available when the gateway
is offline or a provider has no registration.

For a self-hosted deployment, register the exact HTTPS instance origin with
the [plugin gateway](https://github.com/BrainoInc/plugin-gateway), then set
`BRAINO_PLUGIN_GATEWAY_URL` to that gateway's HTTPS origin for the app, workers
and plugin host. The gateway holds provider tokens. The instance stores a
revocable grant encrypted with `DOCO_ENCRYPTION_KEY`. Disconnecting removes
the grant and preserves imported records. Manage the provider's own app
authorization in its settings.

Slack also has an assistant plugin, separate from that read-only channel import.
Open **Admin → Integrations → Señor Braino for Slack** and install the official
Marketplace app. The independently deployed Braino plugin gateway owns Slack's
OAuth client, signing secret, and bot token; this instance receives only a
revocable credential scoped to its one installation. The gateway verifies Slack,
normalizes the event, and signs delivery to this deployment's public HTTPS
`BRAINO_PUBLIC_HOST`. Braino durably queues that event before acknowledgement and
returns replies through the same gateway contract. The gateway cannot access
this instance's PostgreSQL, Qdrant, model credentials, retrieval state, or agent
tools, and no Braino instance can access another installation.

Señor Braino also answers in WhatsApp. Open **Admin → WhatsApp**, press
**Connect WhatsApp**, add the number shown to a WhatsApp group and post the
one-time code there. He then answers in that group when someone tags him or
replies to him. WhatsApp gives Braino no email to know people by, so each
member links their own WhatsApp once on the same page: they get a personal
code and send it to him in the group. One group per workspace for now, and the
deployment needs a public HTTPS `BRAINO_PUBLIC_HOST`.

Know what this is before you use it. The number is Braino's own, kept online by
the same plugin gateway with an unofficial WhatsApp client, which WhatsApp's
terms do not allow; WhatsApp may ban the number, and that would stop WhatsApp
for every Braino at once. As a member of the group, the gateway receives every
message in it. It passes on to this deployment only messages that tag Señor
Braino or reply to him, and stores no message text. His answers are posted in
the group, where every member reads them, including people who are not members
of the workspace.

Owners connect one GitHub repository from **Admin → Integrations → Braino for
GitHub** by installing the official GitHub App. The independently deployed
Braino plugin gateway owns the App private key, webhook secret, installation
tokens, and provider delivery ledger. This instance stores only a revocable
credential scoped to its one installation, invokes the gateway through the
bundled `braino.github` WASI plugin, and receives signed normalized deliveries
at `/api/v1/plugins/github/events`. Set `BRAINO_PUBLIC_HOST` to this deployment's
public HTTPS origin before installing.

Braino imports code, issues, and pull requests into dedicated collections and
records every source change in the same immutable history. GitHub deliveries
refresh automatically; both the gateway and this instance deduplicate retries.
Connecting a repository only imports. The **GitHub auditor** is a separate,
optional setup on the same page: once an owner turns it on, Braino adds a
`Braino` check to each pull request, comments with the brief when one is cited,
and requests changes when none is. The check succeeds when the pull request or
one of its commits cites its Braino brief or record, and fails otherwise; the
first verdict is permanent. Whether the check blocks merging is GitHub's
setting: add `Braino` as a required status check in the repository's ruleset.
Repositories connected before the auditor became optional keep it on.

A team that wants its own GitHub App, with its own keys and without the
auditor's write permissions if it prefers, runs its own plugin gateway and
points `BRAINO_PLUGIN_GATEWAY_URL` at it. **Use your own GitHub App instead** on
the GitHub page lists the App's settings and permissions.
Existing personal-access-token connections must migrate through the same
screen: Braino no longer syncs from a stored token and refuses its repository
webhook, and says so to the workspace's owners there. Nothing is lost by
waiting: the token, the connection, and everything imported stay as they are,
and every sync is a full import. Migrating attaches the App, performs one
successful gateway sync, and only then deletes the token's repository webhook,
the old token, and the webhook secret. New connections never ask for or store a
GitHub personal access token.

## Operations

The supported deployment includes preflight, backup, restore, and controlled
upgrade commands:

```sh
./braino doctor
./braino backup
./braino restore backups/braino-2026-11-08.tar.gz
./braino upgrade
```

PostgreSQL is the source of truth; Qdrant is cleared and rebuilt after a
restore, while the stateless CodeLinker and plugin host need no backup. Backups include
deployment configuration and are written with mode `0600`. See
[Operating Braino](docs/operations.md) for the full procedure.

The executable [v0.1 conformance contract](docs/v0.1-conformance.md) covers a
clean Docker boot in under ten minutes, the core product surfaces, and a
destructive backup/restore drill. A release cannot publish until it passes.

## Development

Requirements: Node.js 22+, pnpm 10.33.2, and Git.

```sh
pnpm install
pnpm verify
```

Development changes land through focused pull requests with the required checks
green and are squash-merged into `main`.

## License

Source code in this repository is available under the Mozilla Public License
2.0. See [LICENSE](LICENSE).

## Workspace usage

Signed-in workspace members can read `GET /api/v1/workspaces/{handle}/usage.json`.
It reports the current UTC month to date. Pass ISO 8601 `start` and `end`
to inspect a different window, such as the last five hours. Start is inclusive
and end is exclusive. Pass `member=<user ID>` to filter queries, searched tokens, writes, replies and
ingested tokens to a current workspace member. The same filter is available on
the workspace usage page. Workspace totals include historical and automated
events without a recorded member. Imports and storage always measure the whole workspace.

- `queries` counts entries in the activity query log, including retained history.
  `searchedTokens` sums the searchable corpus size recorded for those queries.
- `writes` counts the changesets shown in workspace activity, excluding policy
  revisions and import-generated writes. `imports` counts items by their source
  timestamps, using the same definition as workspace activity.
- `replies` counts completed workspace assistant replies, including team chat.
- `ingestedTokens` estimates each newly saved or changed source body at one
  token per four Unicode characters, rounded up per revision.
  `lifetimeIngestedTokens` accumulates through the end of the window.
- `storedBytes` measures retained UTF-8 text at the end of the window.
  `storageByteSeconds` is the integral over the window, returned as a decimal
  string. Divide by the window duration in seconds for average retained bytes.

Content covers record prose, code file contents, mirrored Slack message text,
and mirrored Notion and Drive Markdown. A soft-deleted collection still retains
its data. Hard deletion releases its storage. Existing data opens with a
storage balance on upgrade. Reply and ingestion history begins when
tracking is installed. Each installation keeps its own measurements.
