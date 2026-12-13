# Rodas CLI

Version 0.9.9.3 saves interrupted responses before retry, checkpoints incoming text while streaming, and recovers saved drafts after a process failure. Use /diagnostics to inspect the latest request and /backup path.json to save a verified conversation backup. Restore with /import path.json; it creates a new conversation with approvals enabled. Backups include archives and file checkpoints, but are not encrypted. See the repository release notes for verification and recovery limits.

## The Rodas CLI is in beta

Rodas is a terminal coding agent with file editing, shell tools, MCP, and persistent conversations. It supports **Anthropic Messages**, **OpenAI Responses**, **Chat Completions**, and **Google Gemini** natively, including connections through **Rodas Router**.

Node.js **22+**. Windows, macOS, and Linux. Native provider integrations, with the official MCP SDK for external tools. No build step.

## in 0.9.9

- 50 bundled skills, including HTML, CSS, JavaScript, TypeScript, React, forms, layout, accessibility, Windows compatibility, testing, packaging, and release workflows.
- Successful agent skill loading activates and saves the skill for subsequent requests. Full access permits automatic activation; other modes request confirmation. Explicit user activation through /skills use or $skill-name remains available.
- All failed model requests retry up to five times by default, with cancellation and visible retry status. Set /config set maxRetries 8 for the current provider, 0 to disable retries, or default to restore five. Valid range: 0 to 20. The same setting works with rodas config set maxRetries 8 outside a conversation.
- Desktop now has a searchable skill browser, activation chips, local imports, /continue, /retry, /config, /stop, /thinking, /status, /usage, /context, /queue, and /resume. Continuation uses saved context and does not replay completed tools.
- Mouse-wheel scrolling during generation moves three rows per event. The live response preview scrolls with the transcript without disappearing on the first step.
- Model messages remain in the main conversation when tools start, including messages between tool rounds. Tool previews stay bounded so they leave room for the conversation.
- Run rodas resume to open the same conversation picker as /resume. Use rodas resume <id> or rodas resume latest to open a conversation directly, with its saved model, provider, permissions, and history.
- Built-in web_search returns public source titles, URLs, and snippets on every supported protocol. DuckDuckGo works without a key. Set BRAVE_SEARCH_API_KEY in the process environment to use Brave Search instead. Search queries go to that service; avoid private data. Verification challenges and service errors are reported explicitly. Search does not execute web scripts or read local files and remains available in Plan and read-only modes.

## in 0.9.6

The shared engine encourages independent tool calls in one model response across all native protocols. Tool results remain paired with their calls and permissions are checked for every operation. Replies save their requested model and provider for Desktop history. RTK is detected automatically and preferred for shell use; if missing, the first shell call offers an optional install, subject to shell permissions. Declining is remembered for that conversation.

- First Rodas Desktop preview, built from the same engine and shipped alongside the CLI in one GitHub release.
- Repository split into cli/ and desktop/ with updated checks, packaging, and shared release validation. The npm package remains rodas-cli and all three executable aliases stay available.
- Model discovery keeps the previous catalog during provider outages and displays a warning. Model visibility and credential boundaries remain enforced, and cancellation still cancels discovery.
- Misspelled slash commands suggest nearby commands. Live suggestions include only commands available while the agent works.
- The shared daemon starts correctly from both Node and Electron.

## in 0.9.5

- GitHub updates now use the renamed `Rodas-Industries/rodas-code` repository. The npm package stays `rodas-cli`.
- Added `rodas-code` as an executable alias alongside `rodas` and `rodas-cli`.

## in 0.9.4

- API-key balance and personal RPM/RPH quotas from Rodas Router in the pinned header and bottom HUD, with background refresh and a detailed `/status` breakdown.
- Tracks the selected provider and API key, including key fallback, and handles unavailable endpoints and missing permissions without interrupting work.

The router HUD shows spendable account credits after active reservations and the smallest remaining personal RPM/RPH allowance across applicable account, group, and client-profile quotas. Key spending caps appear when configured, and `/status` shows the full breakdown, retry timing, and last check. Credits retain up to six decimal places. Site-wide and model-specific limits are outside the router's account snapshot.

Account checks run in the background at startup, after changing providers or keys, after tasks finish, and every 30 seconds. Checks have a four-second timeout and back off on errors. Previous values are marked stale after a failed refresh. The API key needs the router's **View balance and quota** (`account_read`) permission. Shared gateway keys have no personal wallet.

The hosted router and profiles created from the Rodas Router preset are detected automatically. For a custom router profile, use `/config set routerAccount true`. Use `/config set routerAccount false` to disable account checks, or `/config set routerAccount auto` to restore detection. The CLI calls `GET <baseUrl>/account` with the selected credential and does not save balance data to disk.

## in 0.9.3

- Mouse-wheel history scrolling while idle or working, stable scrollback during new output, and enhanced keyboard support for Page Up/Page Down.
- Saved step limits configurable inside Rodas, with an arrow-key picker, custom values, and a temporary command-line override.
- A built-in lifecycle hook catalog with installed/enabled counts, interactive setup, and events for sessions, prompts, requests, tools, approvals, compaction, subagents, completion, and cancellation.

## in 0.9.2

- Automatic preview update channel for 0.x and semantic prerelease builds, with stable-only updates after moving to a stable 1.0.0 or later build.

## in 0.9.1

- Automatic Codex and Claude Code client identification through the hosted Rodas Router, with provider-specific overrides and custom user agents.
- Identity-aware model caching and consistent headers in foreground and daemon requests.

## in 0.9.0

- Background subagents with explicit per-conversation opt-in, progress, reports, cancellation, and enforced access limits.
- Live permission changes, with confirmation before enabling full access.
- Persistent task plans, native user questions, automatic file checkpoints, and guarded undo.
- Durable tool journals, interrupted-task recovery, atomic file replacement, and protection against two processes writing the same conversation.
- Four themes, Markdown colors, and live plan and agent status.
- Broader workspace search and detection of repeated tool loops that make no progress.

~~~text
◆ Rodas v0.9.9  coding agent

  your-model-alias · rodas · responses
  ~/work/my-project
  ask permissions · https://rodasrouter.xyz/v1

  ╭──────────────────────────────────────────────────────────╮
  │ › Find the parser bug and add a regression test           │
  ╰──────────────────────────────────────────────────────────╯
  ● rodas / your-model-alias · ask · 0 tokens

  rodas
  ◇ list_files src
    ↳ src/parser.mjs
  ◇ read_file src/parser.mjs
    ↳ 1: export function parse(input) {
  ◇ edit_file src/parser.mjs

  ◆ Permission required · write
    src/parser.mjs (line 12)
    - if (!value) return null;
    + if (value === undefined) return null;
    Allow once? [y/N]
~~~

## Install

### Install from source

From the repository root, first run **cd cli**. The commands in this document run from the **cli/** directory:

~~~sh
npm install --global .
rodas
~~~

The executable is also available as `rodas-cli` and `rodas-code`. All three commands launch the same CLI. The npm package name remains `rodas-cli`. Node.js 22 or later is required. On Windows, use `npm.cmd` if PowerShell blocks the `npm.ps1` shim.

### Optional local registry

To install by package name without publishing to npm:

~~~sh
npm run registry:setup
~~~

This starts a local Verdaccio registry on `127.0.0.1:4873`, publishes the package there, and sets your user npm registry to that address. Other packages are proxied to npmjs. The previous registry setting is saved for restoration.

Then, from any directory:

~~~sh
npm install -g rodas-cli
rodas
# Alias:
rodas-cli
~~~

The registry must be running when npm downloads packages. It stays running after setup, but does not register a startup service: after reboot, run `npm run registry` from this checkout. Already installed Rodas works without the registry. Use `npm run registry:status` to check it, or `npm run registry:reset` to restore your previous npm registry. Resetting the setting leaves the local server and packages available. To stop the server, end the Node process whose PID the startup command prints.

To publish an updated version locally, bump the version in `package.json` and `VERSION` in `src/config.mjs`, then run `npm run registry:publish`. Existing versions cannot be overwritten. Local registry files, publisher credentials, logs, and cached packages stay under ignored `.artifacts/registry/`; do not share that directory. The registry accepts connections only from this computer. `RODAS_REGISTRY_PORT` and `RODAS_REGISTRY_HOME` can override its port and storage directory.

### Install from an archive

Build a shareable npm tarball:

~~~sh
npm pack
npm install --global ./rodas-cli-0.9.9.tgz
~~~

`npm pack` runs syntax checks and the test suite first. The tarball contains the executable, source modules, README, license, and dependency declarations. npm installs its MCP SDK dependencies automatically. It includes no local configuration, tests, or credentials. You can share this tarball directly.

After an owner publishes the package to npm, registry installation is:

~~~sh
npm install --global rodas-cli
# Or launch without a global install:
npx rodas-cli --help
~~~

The registry commands depend on publication and package-name availability; creating this repository does not publish it. To publish your copy, sign in with `npm login`, confirm ownership of `rodas-cli` (or change `name` to an available scoped name such as `@your-org/rodas-cli`), then run `npm publish --access public`. A scoped package still installs `rodas`, `rodas-cli`, and `rodas-code`.

## Automatic GitHub updates

On the first interactive startup, Rodas asks whether to enable automatic updates from the Rodas-Industries/rodas-code GitHub repository. Choose with the arrow keys and Enter. Keeping updates manual is selected initially; cancelling defers the question. Your answer is saved in the Rodas data directory, separately from provider credentials.

Each interactive CLI startup checks GitHub before opening or resuming a conversation, reusing a cached check for up to one hour, even when automatic installation is disabled. The check runs when you open the CLI, independently of the daemon. If an update is available, it shows the version and how to install it. The notice stays available on subsequent startups using the cached check. Cancelling the automatic-installation question defers that choice while keeping update checks active.

The update channel follows the installed version automatically. **Preview** builds, including every `0.x` version and semantic prereleases such as `1.0.0-beta.1`, can receive newer GitHub prereleases or stable releases. **Stable** builds, starting with `1.0.0` without a prerelease suffix, receive only stable releases. After a preview build upgrades to a stable build, subsequent checks use the stable channel. `/update status` or `rodas update status` shows the active channel. The checker scans the release list and selects the highest eligible semantic version, regardless of publication order.

Only when automatic installation is enabled does Rodas download the newer eligible release package, verify its SHA256 checksum and package identity, install it globally with npm, and relaunch with your original arguments. A source-checkout launch also updates and relaunches the global installation. Existing daemon tasks continue independently. Checks do not run during a task, in exec mode, or for help and version commands. Turning automatic updates off keeps startup checks with the one-hour cache and notifications enabled.

~~~sh
rodas update on       # Enable automatic startup updates
rodas update off      # Disable automatic startup updates
rodas update status   # Show your preference
rodas update check    # Check immediately without installing
rodas update          # Install now, then run rodas to launch it
~~~

Inside a conversation, use `/update check`, `/update on`, `/update off`, or `/update status`. Installation happens outside an active conversation. Updates use the public npm registry for dependencies without changing your configured registry.

Missing repositories or releases mean there is no available update. Offline checks and failed automatic updates report the problem and continue with the installed CLI. Drafts, equal versions, downgrades, and releases outside the installed version's channel are skipped. A failed or interrupted installation can be repaired with your original package archive. If an interrupted updater leaves an update.lock file in the Rodas data directory, first ensure no updater is running, then remove that lock before retrying.

For maintainers: CLI and Desktop now share the same release version. Update both package manifests and lockfiles plus VERSION in src/config.mjs before tagging. The root release workflow tests both apps and attaches the Windows desktop installer alongside the CLI archive, only after both builds succeed. For local packaging, run npm pack from cli/.

For maintainers: push the project, then publish a GitHub release tagged `v<package-version>`. The release workflow validates the tag against both package.json and the CLI version, runs all checks and tests through npm pack, and attaches the package archive plus SHA256SUMS. The updater needs those release assets; uploading source alone does not make an update available. No release or npm publication is performed by installing or running this project.

To publish and test an update:

1. Push the versioned code and `.github/workflows/release.yml` to `Rodas-Industries/rodas-code`.
2. On GitHub, open **Releases**, choose **Create a new release** or **Draft a new release**, and create a tag matching the package version, such as `v0.9.5`, from that commit. Mark `0.x` releases as prereleases. For preview versions after 1.0, use a prerelease suffix such as `v1.1.0-beta.1` and mark the release as a prerelease. Publish stable versions such as `v1.0.0` with the prerelease option unchecked.
3. Wait for the **Release package** workflow to finish. Confirm the release has `rodas-cli-0.9.9.tgz` and `SHA256SUMS` attached, using your release version in the filename. GitHub's generated source archives do not replace these assets.
4. From an older installed CLI, run `rodas update check`. This checks immediately, bypassing the one-hour startup cache, and leaves the installation unchanged.
5. Run `rodas update` to test downloading, verifying, and installing that release, then run `rodas --version` to confirm the installed version.

Publishing to npm is separate and is not required for GitHub updates. If GitHub Actions is unavailable, you can run `npm pack`, calculate the archive's SHA256, and attach the archive and a `SHA256SUMS` file to the release yourself. Each checksum line must contain the hash, two spaces, and the archive filename.

After renaming the GitHub repository, installations through `0.9.4` may need a one-time manual install of `rodas-cli-0.9.9.tgz`: those older updaters validate release asset URLs against the former repository path. Version `0.9.5` and later use the new repository directly.

The original `0.9.0` and `0.9.1` updaters check stable releases only. To bootstrap preview updates from those versions, install a current package archive once using `npm install --global ./rodas-cli-0.9.9.tgz`. Later preview releases can then be discovered through the updater.

## Start with Rodas Router

Run your Rodas Router instance, create an **inference API key** in its account console, and configure provider/model aliases there. The CLI uses the router's public inference API, not its admin API or account password.

Launch Rodas:

~~~powershell
rodas
~~~

The first interactive launch opens setup automatically, and enters chat when you finish. Setup also opens if the selected provider is missing a model or credentials; explicitly configured keyless endpoints are supported. Existing working profiles open chat directly. Non-interactive commands never open a wizard.

Select **Rodas Router** in setup. The default URL is `https://rodasrouter.xyz/v1`. Use arrow keys and Enter to choose the provider, API protocol, and model; type in a menu to search. Paste your API key at the masked prompt. Type a custom model ID or router alias in the model menu if it is absent from discovery. Setup can add several keys and providers before opening chat. Aliases are passed through unchanged. Your chosen model and router route must support function tools for agent tasks. Environment-variable keys remain supported. For a self-hosted router, enter its URL explicitly. Existing saved URLs are preserved; the base url with `/config set baseUrl https://rodasrouter.xyz/v1`.

Router integration includes:

- All three native inference protocols and their native tool/result formats.
- Authenticated `GET /v1/models` discovery, using the Messages catalog format when selected.
- `rodas doctor` checks `/healthz`, model discovery, and whether the configured alias is visible. It does not make billable generation calls.
- `x-rodas-omitted-fields` warnings when a route falls back to upstream defaults.
- Router request IDs in HTTP errors and JSON event diagnostics.
- Self-contained Responses history with `store: false`. Native routes retain encrypted reasoning items. If a translated route returns `HTTP 422: Responses field include requires a native Responses provider`, Rodas retries that rejected request once without the optional encrypted-reasoning include and remembers compatibility per endpoint/model. It does not change API protocols, drop history, or replay an accepted stream.

Responses include negotiation is automatic. For an endpoint that needs an explicit override, use `/config set responsesInclude false` to omit the optional field, `true` to require native encrypted reasoning, or `auto` to restore negotiation.

The CLI never reads Rodas Router's `.env` or production database. Configure the running service's URL and an inference key.

## Other APIs and custom URLs

`rodas setup` (or `/setup` inside chat) creates named provider profiles for Rodas Router, OpenAI, Anthropic, Google Gemini, and custom compatible APIs. Each provider has its own URL, protocol, keys, and default model. The wizard masks pasted API keys and uses searchable keyboard menus for fixed choices. Pressing Enter at the key prompt keeps existing credentials, uses the provider's environment key if available, or explicitly configures a keyless endpoint.

## Multiple providers and models

Model discovery is cached in memory for 10 minutes per provider connection and credentials. Reopening `/model` during that interval reuses the catalog; model switching and visibility checklists still reflect your current settings. Endpoint, protocol, header, or API key changes use a fresh catalog. Use `/model refresh` to bypass the cache and open the picker, or `/models refresh` to refresh and list models. A new CLI process starts with an empty cache.

Remove a saved provider directly with `/provider remove <name>` (also `/providers remove <name>`), or run `rodas providers remove <name>` from your terminal. Rodas asks for confirmation, removes that provider's saved API keys, and keeps saved conversations. Removing the active provider switches the current conversation to another configured provider and retains its history. Add a replacement with `/setup` before removing your last provider.

Each provider's configured protocol determines the client request format: responses, chat-completions, or messages. Rodas Router chooses the upstream route and performs supported translations. Its model catalog does not expose each alias's upstream protocol, so the CLI does not guess it from the model name. Choose a client protocol allowed by the router route; /status shows the current selection.

Keep several providers configured simultaneously. Run `rodas setup` again or choose **Add another provider** in the wizard. Use different profile names for separate gateways or accounts, including providers that speak the same protocol.

`/model` opens a searchable picker with the provider beside every model. Move with ↑↓ and press Enter to select; Esc keeps the current selection:

~~~text
  Choose a model
  ⌕ Search models or providers; type any model ID

    claude-model       anthropic · messages
  › coding-model       home-router · responses
    coding-model       openai · responses

  ↑↓ navigate  Enter select  Esc cancel  · 2/3
~~~

Selecting a model switches its provider URL, protocol, and credentials together while retaining the conversation. You can select directly with `/model home-router/coding-model` or launch with `rodas --model home-router/coding-model`. If a bare model ID exists on several providers, Rodas asks you to qualify it with the provider. Model IDs containing slashes remain supported: use `--profile my-provider --model org/model` when needed.

`rodas models` and `/models` list models across providers; `rodas models --profile home-router` filters to one. Discovery runs concurrently; unavailable providers are reported without hiding the remaining providers. Configured models remain selectable when their catalog is unavailable. `rodas profiles` (alias: `rodas providers`) lists saved providers, and `rodas profiles <name>` sets the default.

## Native Google Gemini

For native Google Gemini, run `rodas setup` and select **Google Gemini**, paste your key, and choose a discovered model or enter a model ID. The preset uses `https://generativelanguage.googleapis.com/v1beta` and the native **Interactions** API (`gemini-interactions`). For gateways using **generateContent**, select protocol `gemini` instead. Neither uses Google's OpenAI compatibility endpoint. Both support streaming, tool calls, MCP, saved keys and fallback, model selection, questions, compaction, and conversation resume. `GEMINI_API_KEY` is an alternative to saving a key. Custom API URLs and model IDs work with both formats.

Gemini requests keep conversation history locally and send it explicitly. Native thought signatures are preserved for follow-up tool calls and resumed sessions. Switching providers/models retains conversation text and tool results while removing model-specific signed reasoning. Thinking controls vary by model: `/reasoning low` sets native thinking effort; generateContent also accepts `/config set thinkingBudget -1` for automatic thinking or a model-supported token budget. This is a text and function-calling harness; multimodal uploads and Vertex AI OAuth are not implemented. Integration tests use local JSON/SSE fixtures, not a live Google API key.

## API keys

Paste keys during setup, or manage named keys later:

~~~sh
rodas keys add primary
rodas keys add backup
rodas keys
rodas keys use primary
rodas keys add work --profile openai
rodas keys remove backup
rodas --profile openai --key work
~~~

`add` opens a masked prompt; never pass the API-key value as a command argument. Key values are not echoed, added to input history, included in key listings, or saved with conversations. `/keys add`, `/keys`, `/keys remove <name>`, and `/key <name>` work inside chat. `/key` changes the preferred key without discarding conversation context. The first saved key is preferred until you choose another.

Keys are stored **unencrypted** in `~/.rodas/credentials.json`, separate from the regular configuration. The file uses owner-only permissions on POSIX; on Windows it inherits the data directory's ACL. Keep this directory private and out of source control. The packaged npm archive never includes these files. If you prefer not to save keys, keep using environment variables.

The preferred key is tried first. Before a response is accepted, HTTP 401, 403, or 429 can fall back to the next saved key for that **same provider**. The provider's environment key is an additional fallback if distinct. An accepted stream is never replayed with another key. `--key <name>` pins one saved key and disables key fallback. `RODAS_API_KEY` overrides saved keys for the selected launch profile unless `--key` is set; it is not automatically shared with other providers during combined model discovery.

Use `/config` inside Rodas to inspect harness and provider settings. `/config set maxSteps` opens an arrow-key picker with presets and a custom limit. To set or reset the saved limit directly:

~~~text
/config set maxSteps 200
/config set maxSteps default
~~~

The step limit is saved across providers and restarts and applies to the next task, including daemon tasks. Values range from 1 to 1000; `default` restores 30. `/config` shows the saved and effective limits. `--max-steps` temporarily overrides the saved value for that launch, even if you change the saved preference during it. Configuration changes require an idle prompt. The equivalent shell command is `rodas config set maxSteps 200`.

Additional profile configuration:

~~~sh
rodas profiles
rodas profiles my-profile
rodas config set model your-model-id
rodas config set protocol messages
rodas config set baseUrl https://your-gateway.example/api/v1
rodas config set apiKeyEnv MY_AI_API_KEY
rodas config set maxTokens 16384
rodas config set reasoning high
~~~

Use `/reasoning` for an arrow-key menu tailored to the current model. Choices are saved separately for each provider/model pair and restored when you switch back. The built-in catalog includes model-specific levels such as `xhigh` and `max`, including `max` for `claude-fable-5-2`. Advertised provider capabilities override the catalog because a router or translated route can restrict the underlying model's supported controls.

`/reasoning status` shows the active setting, supported levels, and capability source. `/reasoning models` lists the built-in catalog. For a private model alias or a provider with different capabilities, use `/reasoning configure` to select its supported levels and, for Messages, adaptive or budget-based thinking. `/reasoning reset` removes that model's custom settings. Unknown Messages models use provider defaults until configured; other unknown models offer unverified low/medium/high defaults.

`/reasoning default` omits reasoning controls; `off` is a compatibility alias for default. `none` explicitly disables reasoning only where supported. Native Messages uses adaptive thinking with `output_config.effort` on modern models and thinking token budgets on older models. Responses, Chat Completions, and Gemini use their own native fields. Signed thinking blocks remain available for subsequent requests. `rodas config set reasoning high` remains a provider-wide fallback; an explicit per-model choice takes precedence.

Rodas Router client identity works automatically for the hosted `rodasrouter.xyz` endpoint: Responses sends a Codex-compatible user agent and `originator: codex_cli_rs`; Messages sends a Claude Code-compatible user agent. The user agent includes the Rodas CLI name and version. Other endpoints and protocols keep the normal Rodas identity unless explicitly configured. Native API protocols, credentials, model IDs, and conversation prompts are unchanged.

Use `/config set clientIdentity codex` or `/config set clientIdentity claude-code` for a self-hosted router or an explicit provider identity. `/config set clientIdentity rodas` opts out; `auto` restores endpoint/protocol-based selection. `/status` shows the resolved identity. These settings are saved per provider and apply to model discovery, model requests, and daemon tasks. Changing identity refreshes the model discovery cache.

For another agent identifier, use `/config set userAgent other-agent/1.0`; `/config set userAgent default` resets it. Advanced `headers` entries in the profile override generated identity headers without duplicate header names. These are HTTP compatibility identifiers, not the actual Codex or Claude Code harness or a replacement for provider API access. From the shell, the same settings are available through `rodas config set clientIdentity codex --profile rodas` and `rodas config set userAgent other-agent/1.0 --profile rodas`.

Override a profile for one run:

~~~sh
rodas --profile my-profile --model other-model --base-url https://gateway.example/v1
rodas --protocol chat-completions --model local-model --base-url http://localhost:8080/v1
~~~

Bare origins receive `/v1` for OpenAI/Anthropic formats or `/v1beta` for Gemini; explicit base paths are retained. Full `/messages`, `/responses`, `/chat/completions`, `/interactions`, and `/models/<model>:generateContent` endpoints are also accepted. HTTPS is recommended for remote APIs; HTTP is supported for local gateways. API redirects are rejected to avoid forwarding credentials to an unexpected host.

Environment overrides:

| Variable | Purpose |
| --- | --- |
| `RODAS_HOME` | Configuration and session directory (default: `~/.rodas`) |
| `RODAS_API_KEY` | Override the active profile's API key |
| `RODAS_BASE_URL` | Override the base URL, unless supplied by flag |
| `RODAS_MODEL` | Override the model, unless supplied by flag |
| `ROUTER_API_KEY` | Default Rodas Router key |
| `OPENAI_API_KEY` | Default OpenAI key |
| `ANTHROPIC_API_KEY` | Default Anthropic key |
| `NO_COLOR` | Disable ANSI colors |

Configuration is JSON in `~/.rodas/config.json`; saved API keys live in the separate credentials file. Profiles may also define `headers` for advanced gateway requirements and `requestTimeoutMs` (default: ten minutes per inference request, including retries). No project `.env` is loaded automatically.

## Agent tools and permissions

Context windows are selected automatically by model, including Gemini 4 Neon/Hydrogen/Carbon, GPT 6.1 Sol and 6.2 Sol/Astra, Claude, and supported OpenAI, Gemini, Qwen, Mistral, DeepSeek and Llama models. Limits discovered from a provider's model catalog take precedence over bundled defaults and persist separately for each provider and model. Your explicit `contextWindow` setting overrides both; unknown models use the 128,000-token fallback. `/context` shows the source of the selected limit. Output tokens are reserved and any separate provider input cap is respected before applying the 80% compaction threshold. Refresh `/model` to pick up changed provider metadata.

The harness provides `list_files`, `read_file`, `search_files` (literal text), `write_file`, `edit_file` (exact unique replacement), and `run_command`. The model invokes these tools; Rodas validates arguments, enforces permissions, executes calls sequentially, and sends native tool results back to the API.

Agents can use `start_background` for independent shell commands, file reads/searches, web searches, and connected MCP tools. It returns a task ID immediately after required permissions are resolved, letting the agent continue other work. `background_status` lists tasks or reads one task's status/output, with an optional wait of up to 10 seconds; `cancel_background` stops a task. Shell output is available while running and cancellation terminates the process tree. Completed results reach the agent between steps and remain in the saved conversation. There are at most eight running tasks per turn. Tasks finish or are cancelled before the turn ends, and follow the active daemon turn through UI detach/reconnect. File edits, questions, skills, and delegation cannot be backgrounded. Existing timeouts and Plan restrictions still apply. MCP cancellation cannot undo actions already performed by an external service.

| Mode | Read files | Write files | Shell commands |
| --- | --- | --- | --- |
| `ask` | Allowed | Approve each call | Approve each call |
| `read-only` | Allowed | Denied | Denied |
| `auto-edit` | Allowed | Allowed | Approve each call |
| `full-access` | Allowed | Allowed | Allowed |

New interactive sessions default to `ask`; new non-interactive tasks default to `read-only`. To permit automated edits, select `--permission auto-edit`. To permit unattended command execution, select `--permission full-access`. **Shell commands are not OS-sandboxed** and run with your user's host and network access. Only use full access with a trusted model and task.

File tools restrict paths to the selected workspace, reject symlink escapes, protect `.git`, `.rodas`, common credential files, and `.env*`, and limit file/output sizes. Placeholder templates ending in `.example`, `.sample`, or `.template`, such as `.env.example` and `.env.production.example`, can be listed, searched, read, and edited with normal permissions. Use placeholder values in these templates. Real env files such as `.env` and `.env.local` remain protected, including through symlinks. These checks are defense in depth, not an OS security boundary. File contents read by the agent are sent to your configured API. Read-only mode still permits this transmission. Secret detection is filename-based and cannot identify every secret.

Each conversation saves its permission mode. Changing /permissions saves immediately, and /resume, /sessions, --resume, and exec --resume restore that conversation’s mode automatically. An explicit --permission overrides and saves the selected mode. Forks, model/provider switches, and /new retain the current mode. Older conversations without a saved mode use ask interactively or read-only for exec. The status line and resume notice show the active mode.

Use **/permissions while the agent is working**, either with the arrow-key picker or a mode such as /permissions read-only. Enabling full-access from another mode opens a confirmation; cancelling keeps the current mode. Prompts take turns owning the keyboard and preserve the running draft. Changes apply at the next inference/tool permission boundary. Already-running shell commands keep their original grant; use Esc to cancel the task. A saved full-access conversation or an explicit --permission full-access flag retains that intentional selection without another prompt.

Approvals show the proposed file changes or exact shell command. Rodas checks for intervening file changes before applying approved edits. Shell output is bounded, and timeout/cancellation attempts to terminate the process tree (with a direct-process fallback on Windows). Detached processes and restricted OS process permissions may prevent complete tree termination.

Successful built-in file writes and edits display a unified diff: red removed lines, green added lines, file names, line ranges, and addition/removal counts. Large diffs have a compact preview; **Ctrl+T** opens every changed hunk. Diffs are saved with tool results and included in session exports. Writes that are denied, fail, or leave identical content do not show a completed change. Changes made through shell commands or MCP tools can be inspected using Git with /diff; automatic per-call diffs apply to the built-in write_file and edit_file tools.

Rodas checks the workspace's root `AGENTS.md` before each model request and includes its contents in the system prompt when present. The model receives an explicit status when the file is absent and is told to discover applicable nested instruction files before reading them. Already loaded root instructions do not need another tool read. References to files outside the workspace are subject to the normal tool permissions. It does not silently expand arbitrary external instruction files.

## Subagents, plans, and questions

Delegation is **disabled by default**. Only the user can authorize it through /subagents allow; the model cannot enable itself or its children. Permission is saved with the conversation. These controls also work during a task:

~~~text
/subagents
/subagents allow
/subagents allow auto-edit
/subagents show <id>
/subagents cancel <id>
/subagents deny
/plan
/plan Inspect the implementation; Make the change; Verify
~~~

/agents aliases /subagents. Allow defaults to read-only. Children use the parent's provider/model with a fresh context and the self-contained task supplied by the parent. They can inspect files; auto-edit requires both explicit subagent auto-edit authorization and parent auto-edit/full-access. Children have no shell, MCP, user-question, hook execution, or nested-delegation access. Built-in child edits share the parent checkpoints. Files are shared, so the parent is instructed to avoid overlapping edits and verify reports.

Limits are three concurrent children, twelve starts per parent task, twenty inference steps per child, and one hundred stored children per conversation. Child token usage contributes to the parent session total. Parent cancellation and /subagents deny cancel children; completed reports and histories remain saved. The parent receives uncollected reports before finishing. /subagents show displays the task and report, and exports include reports.

The model can maintain a native update_plan checklist and ask questions through ask_user with arrow-key options or free text. Dismissing a question does not invent an answer. /plan inspects the plan during work; editing or clearing it requires an idle agent. Plan state survives context compaction. Live activity shows current plan progress and running children.

## Checkpoints and interrupted tasks

Built-in write_file and edit_file calls save the previous content before changing a file. /checkpoints lists the latest twenty entries; /undo restores the latest applicable edit, or use /undo <checkpoint-id>. Undo uses the current write permission and refuses to overwrite a file that no longer matches Rodas's edit. Undo preserves conversation history and adds a notice for the model. Forked conversations retain their checkpoint snapshots. Shell and MCP changes do not receive these automatic snapshots.

Accepted tool calls are saved before execution and results after each tool. If the process stops between those saves, resume fills missing results with an **uncertain outcome** notice rather than replaying the operation. Inspect files or external state before retrying. In-flight subagents become interrupted and goals pause. Completed file edits retain their pre-edit snapshots even when the tool-result save was interrupted. Atomic replacement reduces partial-file writes; it does not provide a transaction across multiple files or external services.

A conversation lease blocks a second Rodas process from editing the same session. Dead-process leases are reclaimed on the next open. Use a fork when working in separate sessions.

## Appearance

Use /theme to choose aurora, slate, ember, or plain. The setting persists across launches. Plain and NO_COLOR disable ANSI colors. Completed responses preserve their full text; live previews stay compact and Ctrl+T opens the full transcript. Plans and background agents appear above the running composer when space permits.

The Rodas response heading and composer animate immediately while waiting for the provider, including before the first token arrives. Activity changes from waiting to thinking, writing the response, preparing tools, or running a tool as those events arrive. The elapsed timer keeps running during provider delays.

Use /thinking to toggle thinking previews, or /thinking on, /thinking off, and /thinking status. This preference is saved across launches and can be changed while a task runs. Thinking appears as a compact live preview when the provider returns readable reasoning or a summary. The preview disappears as soon as answer text starts and is never printed into the final answer. Ctrl+T can show the thinking in the expanded transcript when viewing thinking is enabled. Encrypted reasoning, redacted blocks, and signatures are preserved for native follow-up requests but never displayed. Turning the preview off changes only visibility; /reasoning controls supported models' reasoning effort.

Thinking events are supported for Anthropic Messages, Responses, compatible Chat Completions providers that return reasoning_content or reasoning, and both native Gemini protocols. Responses requests with a configured reasoning effort request an automatic reasoning summary. Gemini Interactions requests automatic thought summaries, and generateContent requests thoughts when a native thinking configuration is set. A provider that exposes no readable thinking still gets the animated waiting indicator. Daemon reconnects restore the current activity and available thinking preview without starting another generation.

Interactive Rodas uses the full terminal with a pinned RODAS / 0.9.9 header and a composer at the bottom. The mouse wheel, Page Up / Page Down, or Shift+Up / Shift+Down scroll conversation output; End returns to the latest output when scrolled. Scrolling works while idle and during a task, keeps the draft intact, and holds your place when new output arrives. The live response preview scrolls with the transcript. The wheel also scrolls the expanded Ctrl+T transcript and model/provider menus. Hold Shift while dragging to use terminal text selection when mouse reporting is active. Resizing keeps the header visible. Exiting clears the display and prints the saved session's reconnect command, including for a new conversation with no messages.

Press **Shift+Tab** to switch between **Edit** and the visibly marked **Plan mode**, including while working. You can also use /task-mode plan or /task-mode edit. Plan mode enforces read-only file inspection: file writes, shell commands, MCP calls, and shell hooks are blocked even with full-access permissions. Switching modes affects the next tool boundary. The mode is saved with the conversation. In Edit mode the agent can still maintain a plan with update_plan without asking you to switch modes.

## Background daemon and reconnecting

Interactive tasks automatically start a local Rodas daemon. /exit disconnects the terminal while the task continues. Closing the terminal also leaves the daemon running. Reconnecting attaches to the surviving turn without cancelling it or issuing another model request. The CLI reports a lost event connection and retries it automatically.

~~~sh
rodas daemon status
rodas daemon start
rodas tasks
rodas --resume <session-id>
rodas stop <session-id>
rodas daemon stop
rodas daemon restart
~~~

Esc, /stop, or rodas stop cancels a task. Stopping or restarting the daemon cancels its active turns and saves their conversations. A daemon restart cannot preserve an in-flight API stream; resume and /retry continue from saved context. The daemon does not automatically restart after an OS reboot. Non-interactive rodas exec runs in its own process.

Questions and permission requests wait when no terminal is attached. Resume the task to answer them. The agent's built-in ask_user tool supports arrow-key choices, a custom text answer, and free-text questions. Escape dismisses a question without inventing an answer. These questions also work after reconnecting to a daemon task. Subagents still require explicit user authorization.

The daemon listens only on loopback and authenticates clients using a private local token. The daemon owns the conversation's write lease while a task is running; terminal clients send live settings and queue changes to it.

## Choose visible provider models

Use **/models manage** to choose a provider, or **/models manage provider-name** to open its checklist directly. Outside a conversation, run **rodas models manage [provider-name]**. Setup also offers the checklist after choosing an initial model.

Use arrow keys to move, **Space** to check or uncheck a model, type to search, and **Enter** to save. Escape cancels without saving. Each provider has its own selection, used by /model, model listings, and completions. You can still select a hidden model explicitly with /model provider/model-id.

When discovery finds new models on a filtered provider, Rodas reports them and asks which ones to add. Newly discovered models remain hidden until selected. Saving an empty new-model checklist acknowledges the additions without enabling them; cancelling leaves the notification pending for next time.

## MCP servers

Run `rodas mcp` or type `/mcp` in a conversation to open the setup menu. Choose **Add a server**, enter a name, then choose a local command or hosted **Streamable HTTP** endpoint. Local commands are parsed into an executable and arguments without invoking a shell. Quote paths containing spaces. Commands such as `npx` work on Windows as well as macOS/Linux.

You can also configure servers directly:

~~~sh
# A local filesystem server, rooted in the current directory:
rodas mcp add files -- npx -y @modelcontextprotocol/server-filesystem .

# A hosted MCP endpoint:
rodas mcp add docs --url https://example.com/mcp
rodas mcp auth docs

# Pass a named environment variable to a local server:
rodas mcp add example --env TOKEN=EXAMPLE_TOKEN -- node path/to/server.mjs
# Or save a server-specific secret at a masked prompt:
rodas mcp env example TOKEN

rodas mcp list
rodas mcp test files
rodas mcp disable files
rodas mcp enable files
rodas mcp remove files
~~~

The same actions work with `/mcp` inside chat, including Tab completion of actions and saved server names. `test` performs a real connection and lists discovered tools; it starts local server commands. Disabled servers can be tested explicitly without enabling them for the agent.

Enabled servers connect when a task starts with tools enabled. Discovery follows pagination, and namespaced tools join the **same native tool loop** as built-in file and shell tools for Responses, Messages, Chat Completions, and both Gemini formats. UI activity shows readable server/tool names. Connections are reused during the CLI session and closed on exit or reconfiguration. Broken servers report their own errors without disabling the built-in tools. Cancellation and bounded timeouts apply to requests; tool output is limited.

Connections and **every MCP tool call** require approval in `ask` and `auto-edit`; `read-only` blocks MCP, and `full-access` permits it without prompts. MCP annotations are not treated as permission grants. `/tools off` or `--no-tools` disables **both** built-in and external tools. A local MCP process and remote tools can access whatever their own environment permits; they are not restricted by the built-in workspace file guards.

Configuration lives in `~/.rodas/mcp.json`, using a `mcpServers` object. Entries contain either `command`/`args` or `url`, plus optional `enabled`, `cwd`, `timeoutMs`, `env`, and `bearerEnv`. `env` values can reference shell variables as `${VARIABLE}`; only the SDK's basic process environment plus explicitly configured variables are inherited. Relative server paths resolve from the current agent workspace unless `cwd` is specified. Use an absolute path for a server that should work across projects. `--bearer-env VARIABLE` configures an HTTP token from the shell instead of saving it.

Masked secrets are saved **unencrypted** in the separate `mcp-secrets.json` under the Rodas home, with the same POSIX owner-only permissions / Windows inherited ACL model as API keys. Listings never display them. The bridge currently supports MCP **tools with text results**, including embedded text resources and resource links. Binary image/audio results are summarized, not passed as attachments. OAuth browser login, standalone prompt/resource browsers, and legacy HTTP+SSE-only endpoints are not implemented; use stdio or Streamable HTTP with a bearer token or no authentication.

## Skills

Rodas discovers reusable workflows in folders containing a SKILL.md file. It includes code-review and verify-changes. Type /skills for a picker, /skills list to inspect discovery, or mention $code-review in your task. The agent can load relevant instructions and supporting text resources through its native load_skill tool. Only skill names/descriptions are included until activation; active instructions persist across turns and session resume.

~~~text
/skills use code-review
/skills show code-review
/skills off code-review
/skills add C:\work\my-skill
rodas skills list
rodas skills add C:\work\my-skill --global
~~~

Discovery precedence is .rodas/skills, .agents/skills, .claude/skills in the workspace, then ~/.rodas/skills, then bundled skills. RODAS_HOME changes the user data directory. The first matching name wins. Each child folder must match its skill name and contain YAML frontmatter with name and description, followed by Markdown instructions:

~~~markdown
---
name: my-skill
description: Explain when this workflow applies and what it accomplishes.
---
Instructions for the workflow. Link supporting files relative to this folder.
~~~

Use lowercase letters, numbers, and hyphens for names (up to 64 characters). The importer copies a local skill directory to the workspace, or user directory with --global, and refuses overwrites and symlinks. It never executes imported scripts. Reading supporting resources stays within the skill folder; executing a script still uses ordinary shell permissions. /skills off excludes a skill until explicitly re-enabled using /skills use or a $name mention. Skill instructions do not grant additional permissions.

## Persistent goals

Use `/goal Build the feature and verify its tests` to start a saved objective. The model receives the goal on each step and can record progress, completion, or a blocker with the native `update_goal` tool. A normal final answer automatically continues an active goal, up to 10 continuations and the task's step limit (30 by default; save a different limit with `/config set maxSteps`, or override it with `--max-steps`). Reaching either limit pauses the goal. Completion is reported by the model; the harness cannot independently prove that arbitrary objectives are satisfied.

`/goal` or `/goal status` shows the objective and progress. `/goal pause` stops automatic continuation after the current work; Esc cancels the running task and pauses the goal. `/goal resume` explicitly restarts a paused or blocked goal with a fresh continuation allowance. `/goal clear` removes it. Status, pause, resume, and clear work during an active task. A new objective starts at the idle prompt. Goals require tools to be enabled.

Goals survive saving, resuming, compaction, forks, and model/provider changes. Resuming a conversation shows its saved state and waits for input. `/new` starts without a goal. Errors pause active goals; use `/goal resume` after addressing the cause.

## Lifecycle hooks

`/hooks` shows the built-in event catalog with **Installed** and **Active** counts for every event, including events with no commands configured. Active means enabled; effective permissions and Plan mode can still prevent execution. `/hooks add` opens an arrow-key event picker and asks for a shell command. You can also configure hooks directly:

~~~text
/hooks add Stop node scripts/notify.cjs
/hooks add PreToolUse node scripts/check-tool.cjs
/hooks list
/hooks events
/hooks disable 1
/hooks enable 1
/hooks remove 1
~~~

| Event | When it runs | Extra stdin fields |
| --- | --- | --- |
| `SessionStart` | A conversation is opened, created, forked, or resumed | `reason` |
| `SessionEnd` | The CLI leaves or disconnects from a conversation | `reason`, `detached` |
| `UserPromptSubmit` | Before a new message or steering message reaches the model | `prompt`, `source` |
| `PreToolUse` | Before an actual tool execution | `call` |
| `PermissionRequest` | Before asking the user to approve a tool | `kind`, `summary`, `mode` |
| `PostToolUse` | After the tool result is saved | `call`, `result` |
| `PreModelRequest` | Before an agent or compaction model request | `purpose`, `step`, `inputItems` |
| `PostModelRequest` | After that request succeeds, fails, or is cancelled | Request fields plus `status`, `elapsedMs`, `response` or `error` |
| `PreCompact` | Before context is actually summarized | `trigger`, `before` |
| `PostCompact` | After the compacted context is saved | `trigger`, `before`, `after` |
| `SubagentStart` | Before an authorized child agent starts | `subagent` |
| `SubagentStop` | After a child finishes, fails, or is cancelled | `subagent` |
| `Stop` | Before a task finishes successfully | `goal` |
| `Interrupt` | The running task is cancelled | `reason`, `error` |
| `TaskStart` | A task starts, including continuation | `prompt` when present |
| `TaskError` | A task fails, excluding cancellation | `error` |

Each command receives one JSON object on stdin containing `event`, canonical `hookEventName`, `cwd`, `sessionId`, `model`, and `provider`, plus the event-specific fields above. Model events describe logical requests; transport retries belong to the same request. Compaction requests have `purpose: "compaction"`; ordinary requests use `"task"`. Hook payloads exclude API credentials, request headers, and native reasoning data. Hook output is visible in the transcript. Stdout is informational and does not become model instructions or grant permissions.

Hooks are stored in the user-owned `~/.rodas/hooks.json` (or `RODAS_HOME`) as `{ "version": 1, "hooks": [{ "event": "Stop", "command": "node scripts/notify.cjs", "enabled": true, "timeoutMs": 10000 }] }`. Existing `task.start`, `tool.before`, `tool.after`, `task.end`, and `task.error` names remain supported as aliases for `TaskStart`, `PreToolUse`, `PostToolUse`, `Stop`, and `TaskError`. The original stored name remains in `event`; `hookEventName` always uses the catalog name.

Commands run in the current workspace and follow its effective shell permission mode: read-only denies them; ask/auto-edit request approval; full-access allows them. Plan mode suppresses shell hooks. Permission hooks do not run recursively for approval of hook commands. Rodas does not discover or execute hook commands from repository files. Task hook changes take effect on the next task; session hooks load the latest configuration when attaching or leaving. `/hooks list` and `/hooks events` are available while working. `rodas hooks` exposes the same catalog from the shell without requiring provider setup.

Hooks run sequentially, with a default 10-second timeout, configurable from 100 milliseconds to 120 seconds, and a 64 KB output limit. A failing `PreToolUse` hook prevents that tool and the remaining batch from executing. A failing `PostToolUse` hook preserves the tool's actual result and stops subsequent calls. A failing `PreModelRequest` hook prevents inference. A failing `PostModelRequest` hook after a successful request preserves the assistant response and token usage, pairs proposed tools with skipped results, and stops the task. Failures while observing an already failed request do not replace the original error. A failing `PreCompact` hook preserves the previous history; a failing `PostCompact` hook retains the committed summary and its archive. Manual compaction runs compaction and request hooks, without task-start or Stop hooks.

Cancellation terminates the current hook's process tree where the operating system permits. `Interrupt` and cancellation-related `PostModelRequest`/`SubagentStop` hooks use fresh, bounded cleanup signals. Cleanup hooks and `SessionEnd` hooks cannot request new approval, so their shell commands require effective full access. Each cleanup event has a bounded total execution window: five seconds on Windows to allow shell startup, and two seconds on other platforms. Errors remain visible and do not replace the original cancellation or prevent disconnecting. `SessionEnd` means the CLI is leaving the conversation; it does not stop a detached daemon task. Forcefully killing a process cannot guarantee session cleanup hooks.

Subagent lifecycle hooks execute in the parent under its permissions, while child agents do not inherit shell hooks or gain shell/delegation access from them. A failing `SubagentStart` hook prevents child inference and records the child failure.

## Conversations

~~~sh
rodas --cwd ./my-project
rodas "Inspect this project and explain the architecture"
rodas --resume
rodas --resume 91e53b2a
rodas sessions
~~~

Resuming from /resume, /sessions, or rodas --resume redraws the entire saved conversation in order, including full user and assistant messages, tool activity, and file diff previews. It restores user prompt history too. Archived messages from compaction are included; there is no 20-message limit or per-message clipping. Ctrl+T shows the full saved conversation, tool output, and file diffs. Resuming does not send an API request until you enter a task or use /continue.

Conversations save locally after every completed model/tool step. Sessions contain prompts, assistant output, native reasoning data, tool arguments and results, and therefore may contain source code or sensitive information. Keep the data directory private. POSIX files use owner-only permissions; Windows uses the directory's inherited ACL. No telemetry is sent by Rodas itself. The configured API receives the requests needed for your tasks.

Resume requires the same workspace, profile, protocol, and model. The interactive `/resume` browser restores the saved provider/model automatically; the launch flag `--resume` requires a compatible launch configuration. Switching `/model` or `/provider` retains conversation messages, tool calls/results, usage, and compaction archives and remembers the selection as the default. Rodas translates native history into the selected API format; model-specific signed/encrypted reasoning is omitted during the switch. `/new` explicitly starts fresh context. `/fork` copies conversation history into an independent session.

| Command | Action |
| --- | --- |
| `/help [search]` | Show commands and keyboard shortcuts |
| `/new` | Start a fresh conversation |
| `/model [provider/id]` | Open the combined provider/model picker or select directly |
| `/models` | List models from all providers |
| `/setup` | Add or configure providers and keys |
| `/keys [action]`, `/key [name]` | Manage API keys or open the key picker |
| `/provider [name]` | Open the provider picker or select directly; aliases `/profile`, `/providers` |
| `/permissions [mode]` | Open the permissions picker or select directly; alias `/mode` |
| `/config [set <key> [value]]` | Inspect harness/provider settings; `set maxSteps` opens the saved step-limit picker |
| `/reasoning [level]` | Pick model-specific effort, including `xhigh` or `max` where supported; `default` omits controls |
| `/reasoning status`, `models`, `configure`, `reset` | Inspect capabilities, list known models, or customize the current model |
| `/tools [on|off]` | Inspect or toggle workspace tools |
| `/mcp [action]` | Set up, authenticate, test, enable, disable, or remove MCP servers |
| `/status` | Show session, token totals, workspace, and endpoint |
| `/retry`, `/continue` | Continue from saved context |
| `/queue [send|clear|remove <number>]` | Inspect held messages, resume the queue, or remove queued messages |
| `/sessions`, `/resume [id|latest]` | Search saved conversations and resume one |
| `/rename <title>` | Name this conversation |
| `/fork [title]` | Branch into an independent saved conversation |
| `/export [path.md]` | Choose an export folder and filename, or supply a destination path; never overwrites an existing file |
| `/history` | Show the latest conversation turns |
| `/usage`, `/context` | Show token usage or native context size and root instructions |
| `/diff` | Show staged/unstaged Git changes and untracked filenames |
| `/doctor` | Check endpoint connectivity and model discovery |
| `/save` | Save immediately |
| `/clear` | Clear the display |
| `/exit`, `/quit` | Exit |

Type `/` to open a live command menu. ↑↓ selects suggestions, Tab fills a command or argument, Enter runs it, and Esc dismisses suggestions. Completions include saved providers, keys, models from the latest catalog, permission modes, and compatible session IDs. Use `/model` or `/models` to refresh the model catalog. No network request runs on each keystroke.

At a normal prompt, ↑↓ browses input history; Ctrl+A/E moves to the beginning/end of the line, Backspace deletes one character, **Ctrl+Backspace**, Alt+Backspace, or Ctrl+W deletes a word, and Ctrl+U/K deletes before/after the cursor. Windows VT input uses DEL for ordinary Backspace and BS for Ctrl+Backspace; extended key encodings preserve explicit modifiers. Unix DEL and BS retain normal single-character deletion. Alt+Enter, supported Shift+Enter terminals, or a trailing backslash + Enter inserts a newline. Bracketed paste preserves multiline input without submitting it. Ctrl+C clears a draft and exits when the idle prompt is empty. Setup questions and menus cancel on Ctrl+C or Escape.

Ctrl+V reads text from the system clipboard into the draft, including multiline content and tabs. Clipboard reads use PowerShell on Windows, `pbpaste` on macOS, and `wl-paste`, `xclip`, or `xsel` on Linux. Terminal paste shortcuts such as Ctrl+Shift+V and right-click also work. Multiline paste packets without bracketed markers stay in the draft too. Press Enter separately to send or steer, or Tab separately to queue a follow-up during work.

Long pastes (500 characters or more) appear in the composer as `[Pasted Content N chars]`. The full text is sent to the model. Arrow keys move around a pasted block, and Backspace/Delete removes the block as a unit. Paste contents survive draft restoration and Enter/Tab submission while the agent is working. Small pastes remain visible as ordinary text.

**During a running task**, the composer remains editable below compact response and tool cards:

| Key | Action |
| --- | --- |
| Enter | Send a message at the next safe tool boundary; pending obsolete calls are skipped and the agent replans |
| Tab | Queue a separate follow-up to run automatically after the current task completes |
| Esc | Cancel the current response/tool; hold queued messages and preserve the unfinished draft |
| Ctrl+C | Clear the running draft without cancelling the task |
| Ctrl+T | Toggle the full transcript, including file diffs and tool output |

Queued messages appear above the composer. Multiple follow-ups run in order; steering messages take priority within the active task. A currently running tool finishes or is cancelled before a steering message is applied, and tool calls remain paired with their results. If a text-only answer finishes while an Enter message is waiting, Rodas continues with that message. After cancellation or an error the queue stays held until `/queue send`; use `/queue`, `/queue remove 2`, or `/queue clear` to inspect or change it. Pending messages are saved with the session at turn boundaries and on graceful cancellation. Permission prompts temporarily take over input and restore the draft afterward. While running, Enter executes /status, /usage, /context, /help, /queue (list, clear, remove), /skills list or show, /transcript, and /stop immediately. These commands never become model messages. Commands that change the model, session, or configuration require an idle prompt; rejected commands keep your draft. Tab completes live commands when suggestions are present. Slash commands are never queued as model messages; if completion has no matches, Tab preserves the command draft. Tab queues ordinary message drafts after the current task.

While working, model messages are kept in full in the main conversation as each response finishes. Tool activity uses bounded cards and cannot evict those messages. The completed final answer is printed in full in the main terminal, preserving all text and code blocks. Ctrl+T opens the full transcript during work or at the idle prompt, including archived conversations, complete tool outputs, and saved file diffs. Scroll with arrows, PgUp/PgDn, or Home/End. Ctrl+T or Esc returns to your draft; Esc inside the transcript closes the panel without cancelling the task. The interface uses a bordered input area, highlighted searchable menus, a provider/model status line, and timed tool results. Raw input stays owned through prompt/menu/task transitions, preventing Windows from echoing arrow sequences during loading. Key sequences and fragmented UTF-8 are decoded before editing. The original terminal mode is restored on exit.

The status line shows **estimated context left**, separately from cumulative billed tokens in `/usage`. `/context` shows the input estimate, output reservation, configured window, and compaction count. Rodas estimates serialized request tokens and calibrates against provider input usage when available (including Anthropic cached input). Estimates can differ from the model's tokenizer. The fallback window is 128,000 tokens; set the actual limit for each provider/model with `/config set contextWindow 200000` or `rodas config set contextWindow 200000`. Router aliases use the configured limit; Rodas does not assume their underlying model. Update this setting when switching models with different limits.

**Automatic compaction** runs before a model request at 80% of the input budget (window minus output reservation). `/compact` also runs it manually. Rodas summarizes older conversation using the active provider, keeps recent context, and keeps native tool calls paired with their results across all five formats. Large histories are summarized in bounded chunks. Summary requests use API tokens, included in `/usage`. Original messages are archived in the saved session and included in Markdown exports; failed or cancelled summaries preserve active history. Compaction is lossy: the summary carries task requirements, changes, decisions, verification, and pending work, while root workspace instructions are reloaded. JSON mode emits `context.updated` and `context.compaction` events.

## Scripting

~~~sh
rodas exec "Explain the package entry points"
rodas exec "Update the README" --permission auto-edit
rodas exec "Fix the failing tests" --permission full-access --max-steps 50
rodas exec "Reply briefly" --no-tools
echo "Review the parser" | rodas exec --json
~~~

In scripting mode (`rodas exec` or piped stdin), standard output contains model text and standard error contains status output. Interactive sessions keep the transcript and live UI on the same stream so wrappers cannot reorder answers and prompts; this is normally stderr, falling back to a visible stdout terminal if stderr alone is redirected. `--json` emits JSONL events on stdout: `turn.started`, `api.diagnostics`, `mcp.status`, `text.delta`, `tool.started`, `tool.completed`, `turn.completed`, and `turn.error`. Tool events contain tool arguments and results. Token totals represent API-reported session usage, not a billing estimate. Exit status is nonzero on failure; cancellation uses 130.

The agent defaults to 30 inference steps per task to bound runaway loops and API costs. A step is one model request and its tool batch, rather than one token or one individual tool call. Use `/config set maxSteps` inside Rodas to choose and save a higher limit, `/config set maxSteps 200` to enter one directly, or `rodas --max-steps 200` for a temporary override; the accepted range is 1 to 1000. Reaching the limit saves progress; use `/continue` or `--resume` to continue. All failed model requests, including interrupted streams, retry up to five times by default. Configure the provider's retry budget with `/config set maxRetries`. Retries respect `Retry-After`, capped at 30 seconds. Interrupted streams retry with partial output cleared. Partial tool calls are never executed.

## Development and verification

~~~sh
npm test
npm run check
npm pack
~~~

Tests use local HTTP/SSE fixtures, real MCP fixture subprocesses, and temporary workspaces. They exercise complete native and MCP agent loops for all five formats, authenticated Streamable HTTP, MCP setup and secret handling, translated Responses compatibility, fragmented streams, raw arrow and Ctrl+Backspace bytes, keyboard menus and completion, multiline paste, Unicode editing, terminal ownership, permissions, cancellation, file boundaries, session rename/fork/export/resume, scripting, retries, and Windows shell timeouts. No API keys are needed.

To test against the actual Rodas Router source checkout (Node **24+**, isolated in-memory SQLite database, fake upstream, no production data):

~~~powershell
node scripts/verify-router.mjs E:\RandomVibeCode\RodasRouter
~~~

Current scope is text and function tools, including MCP, with automatic context compaction. There is no built-in browser, image attachment pipeline, or OS sandbox. No live paid upstream calls are part of the test suite.

Use /protocol to choose the API protocol for the selected model and provider. Direct choices are /protocol responses, /protocol messages, /protocol chat-completions, /protocol gemini-interactions, and /protocol gemini. /protocol default removes the model override; /protocol status shows its source. Overrides persist in the provider's modelProtocols map, and model listings show each model's effective protocol. Switching protocols preserves the conversation. Resuming retains the saved conversation's protocol, and an explicit --protocol launch flag takes precedence for that invocation. The endpoint must support the chosen API.

MIT licensed.


Reasoning defaults now include low, medium, high, xhigh, and max for GPT 6.1 Sol and 6.2 Sol; Gemini 4 Neon and Hydrogen offer low, medium, high, and xhigh. Provider metadata and per-model settings take precedence. The Rodas updater treats a numeric revision such as 0.9.7-1 as newer than 0.9.7; named prereleases keep their normal ordering. Existing installed updaters receive this comparison behavior after updating.

All failed model requests retry automatically within the configured maxRetries budget (default five, range 0 to 20). This includes every unsuccessful HTTP status, authentication and validation failures, timeouts, malformed responses, incomplete generation, and interrupted streams. Default delays are 1, 2, 4, 8, and 16 seconds, capped at 30 seconds for larger budgets. Retry-After overrides the delay only when it exceeds one second, capped at 30 seconds. Cancellation stops retries. Failed partial output is cleared before retrying; completed tool results remain in history and are not replayed.
