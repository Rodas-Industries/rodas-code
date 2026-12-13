# Rodas Desktop preview

The 0.9.9.4 release adds saved interrupted drafts, stream recovery checkpoints, request diagnostics, a background-task inspector, context-limit sources, and verified conversation backup/import. Use /backup and /import for native file dialogs. Imports create a new conversation with approvals enabled. Settings controls periodic update checks while Desktop stays open. The update popup is exercised through real updater discovery in the renderer smoke test. Full release verification runs with npm run release:verify from the repository root on Windows.

An Electron and React interface for the Rodas agent engine. Desktop and CLI share version 0.9.9.4 and are attached to the same GitHub release. Desktop is an early preview.

Use **Chat without a project** in the workspace sidebar to talk without opening a folder. Conversations preserve their history when resumed. MCP, search, questions, and skills remain available; project file tools and shell commands require a project.

Open **Settings > MCP**, the sidebar **MCP** button, or `/mcp` to add a command-based or HTTP server, edit it, enable or disable it, or remove it. Desktop and CLI share MCP configuration. Connections and calls follow conversation permissions. Changes apply on the next turn.

Reasoning defaults include low through max for GPT 6.1 Sol and 6.2 Sol, low through xhigh for Gemini 4 Neon and Hydrogen, and the existing model-specific Claude options. Provider capability metadata takes precedence.

## Development

From repository root, run npm run setup once, then npm start. Or run npm ci followed by npm start from this directory. Node.js 22.12 or later is required for source builds. The installer includes Electron; tool commands and MCP servers may require additional runtimes on PATH.

npm run stage copies the authoritative ../cli/src, ../cli/skills, and ../cli/bin into ignored engine/. Start, build, and tests regenerate it. Do not edit engine/ directly. CLI dependencies and lockfile remain independent of Electron and the renderer.

## First use

1. Open a project folder.
2. Open Settings and configure a provider. Rodas Router defaults to https://rodasrouter.xyz/v1. Native Responses, Anthropic Messages, Chat Completions, and Gemini protocols are supported by the shared engine.
3. Add a model ID and API key, or reuse existing CLI configuration/environment variables. New desktop keys are encrypted using the OS key store. Saving a new key is refused if secure storage is unavailable. API URLs, model IDs, and key names are configurable. Add another named key to keep multiple keys for a provider.
4. Choose a model from the dropdown beside the message field. Set reasoning effort with the adjacent control, then send a task. Reasoning choices follow provider metadata and the shared engine's model catalog; unknown models show provider-dependent defaults. Effort is saved separately for each model and provider and applies to the next turn.

Provider configuration and conversations use the existing ~/.rodas directory, or RODAS_HOME. Desktop preferences and encrypted keys use Electron's per-user application data directory. RODAS_DESKTOP_HOME overrides the latter for isolated testing. Desktop keys are runtime credentials passed to the daemon, not written to CLI credential or conversation files. Existing CLI keys remain in their existing CLI credential store. Keep both directories private.

The Settings model visibility checklist controls which discovered models appear in the picker. With a checklist enabled, newly discovered models remain hidden until selected. Refresh in Settings to see and choose the new models. The regular model picker uses the engine's 10-minute discovery cache and offers an explicit refresh.

## Interaction

### Desktop settings

Open Settings or `/settings` to browse Providers, Appearance, Chat & startup, Agent, Updates, and MCP. Desktop preferences persist across restarts.

- Appearance: dark, dim, light, or system theme; mint, blue, violet, or amber accents; separate chat and code font sizes; compact spacing; code wrapping; reduced motion; task sidebar visibility.
- Chat & startup: Enter or Ctrl/Command + Enter to send, pasted text folding threshold, live thinking visibility, and last conversation restoration. Shift + Enter always inserts a newline.
- Notifications: optional completion and attention alerts, with an unfocused-only option. Notifications include no conversation text. Operating system notification settings still apply.
- Agent: new conversation Plan/Edit and permission defaults, shared step limit, and per-provider retries, output tokens, context window, and request timeout. Request changes take effect on future turns. Existing conversation permissions are preserved; full access and subagents still require explicit confirmation.
- Updates: enable automatic checks and choose a 5, 15, 30, or 60 minute cache. Check for Desktop updates bypasses the cache. Downloading and installation still require confirmation.

Save preferences applies the form. Reset Desktop preferences restores interface and startup defaults while preserving providers, history, and existing conversation permissions. Agent request settings are shared with CLI and are not reset by that button.

### Skills and request recovery in 0.9.7

The built-in web_search tool is available across all model protocols and in Plan mode. It returns public source links and snippets using DuckDuckGo without setup, or Brave Search when BRAVE_SEARCH_API_KEY is set in the app/daemon environment. Search services can rate limit or require verification; errors are shown instead of fabricated results. Search results do not override user instructions. Start a fresh daemon after changing its search-key environment; finish active tasks before restarting it.

Run /skills to browse 50 bundled workflows, search by name or purpose, preview instructions, activate or deactivate a skill, or import a local folder containing SKILL.md. Active skills appear above the composer and persist with the conversation. /skills use javascript and /skills off javascript also work directly. Workspace and user skills keep precedence over bundled skills. Agent-requested activation is automatic with full access; otherwise a confirmation appears before activation. Declining keeps the skill inactive. Skills never grant additional shell or file permissions.

/continue and /retry resume the current saved context without adding a duplicate user message or repeating completed tools. They refuse to start a second turn while work is running. /stop cancels the current turn. /resume opens saved conversations for the current project. /status, /usage, /context, and /queue show conversation details, and /thinking toggles the thinking preview.

/config opens provider retry settings. /config set maxRetries 8 sets eight retries for the selected provider; use 0 to disable or default to reset to five. Settings apply to the next turn. Temporary network failures, rate limits, overloaded servers, and gateway errors retry with bounded backoff, respecting Retry-After up to 30 seconds. Authentication and validation errors also retry. Interrupted model streams are retried automatically; completed tool results are preserved.

| Shortcut | Action |
| --- | --- |
| Enter | Send, or steer at the next agent step |
| Shift + Enter | New line |
| Tab while running | Queue the draft after the current turn |
| Shift + Tab in composer | Toggle Plan/Edit |
| Esc in composer | Stop the turn |
| / | Command suggestions; Tab completes |
| Up/Down + Enter in model picker | Select a model |

/model, /reasoning, /settings, /permissions, /plan, /edit, /new, /export, /subagents, /clearqueue, and /help are local commands. They are not queued as prompts while the agent works. Model and reasoning changes wait until a turn finishes and preserve conversation history. The model selector is an anchored dropdown with search, provider labels, arrow-key navigation, and Escape to close. Large pastes collapse in the composer while their full text is sent.

Plan mode is enforced by the engine, including with full access. Subagents are disabled by default and require explicit confirmation. Full access also requires a native confirmation. Permissions persist per conversation. Tool results and file changes expand in place. Thinking can be hidden from the status bar and disappears when the answer starts.

Closing the app leaves daemon tasks running. Reopening the last conversation restores persisted history and any live output or pending approval. Switching projects or conversations also detaches without cancellation. Stop explicitly before closing if you want work to end. The app does not silently replay interrupted prompts.

Use the trash button beside a conversation in the sidebar to delete it. Deletion requires confirmation and removes its saved history and checkpoints while keeping project files. Stop a running conversation before deleting it. Conversations open in another Rodas process cannot be deleted until that process releases them.

Assistant replies display the requested model and provider, saved with each answer. Changing models or resuming a conversation preserves those labels. Older answers without saved attribution remain unlabeled. Tool rounds and follow-up text stay in one response beneath your message. Independent tools can be requested together in one model response; dependent operations still wait for their inputs and all permissions remain enforced.

Scrolling upward pauses automatic following, including while output is streaming. Jump to latest resumes following. Expanding tool output and resizing the window preserve your position while you are reading earlier content.

The engine detects RTK and instructs the model to prioritize it for shell commands. If RTK is missing, the first shell call offers an optional installation with the exact command shown. Installation also follows the conversation's shell permissions. Declining or dismissing that question is remembered for the conversation. You can keep working without RTK or install it yourself later. Installation is not retried automatically after failure.

## Verification and packaging

~~~sh
npm run check
npm test
npm run build
npm run smoke
npm run pack
npm run dist
npm run smoke:packaged
npm run smoke:installer
~~~

Tests use isolated configuration and local mock providers. Smoke tests open the built renderer in Electron, exercise the secure bridge, and save screenshots under the root .artifacts/ directory. They do not use real provider credentials. Linux UI smoke tests need a display server, such as xvfb-run -a npm run smoke.

The Windows installer has custom Rodas setup, progress, and completion screens with a dark palette and mint accents. Choose an installation folder and desktop shortcut, then optionally launch Desktop after installation. The normal updater and Windows uninstall registration are preserved. The version remains 0.9.9.4.

The installer UI is maintained in installer/rodas.nsh and used automatically by npm run dist and both Windows packaging workflows. smoke:installer compiles that same interface against a tiny isolated fixture and checks cancellation, invalid paths, folder normalization, progress, shortcut selection, and both launch choices. It does not install or uninstall your Rodas app.

pack creates an unpacked application. dist creates an unsigned Windows NSIS installer in release/; Windows may show a SmartScreen warning until releases are signed. smoke:packaged tests the unpacked Windows application, its bundled engine, and a task surviving termination and reattachment. The manual Build desktop preview GitHub workflow uploads installer artifacts without publishing a release or changing the CLI version. The release workflow attaches the CLI and installer to the same GitHub release only after both pass their checks. Packaged Windows builds support verified GitHub updates; signed releases are future work.

The renderer has no Node integration or network access, a sandboxed preload, a restrictive CSP, and a small validated IPC API. Credentials and daemon authentication stay in the main process. Raw HTML and remote images in model Markdown are not rendered. Navigation and new browser windows are blocked.

The composer API protocol dropdown and /protocol command save a protocol per model and provider, shared with CLI. Choose Provider default to remove an override. Protocol changes wait until the current turn finishes and preserve conversation history. Model selection displays each model's effective API protocol.

After a provider error, unanswered user messages at the end of the conversation show Remove failed message. Removal persists when reopening the conversation. Earlier answered messages, archived history, and tool results stay intact. Messages with a partial assistant response are kept so completed work remains represented. Removal is unavailable while a task is active.

All failed model requests retry automatically within the configured maxRetries budget (default five, range 0 to 20). This includes every unsuccessful HTTP status, authentication and validation failures, timeouts, malformed responses, incomplete generation, and interrupted streams. Default delays are 1, 2, 4, 8, and 16 seconds, capped at 30 seconds for larger budgets. Retry-After overrides the delay only when it exceeds one second, capped at 30 seconds. Cancellation stops retries. Failed partial output is cleared before retrying; completed tool results remain in history and are not replayed.

Desktop 0.9.9 adds verified GitHub updates for the packaged Windows app. Checks run at startup and every 15 minutes while open, using a 15-minute cache. A popup offers Download and install or Later when a newer release has an installer and SHA256 checksum. Settings includes Check for Desktop updates to bypass the cache. Installer launch requires confirmation, preserves conversations, and leaves daemon tasks running. Versions through 0.9.8 have no Desktop updater and need one manual installation of 0.9.9. Source development and isolated smoke launches do not run automatic checks.

## Workspace tools in 0.9.9.4

The shared agent supports background commands, file inspections/searches, web searches, and MCP tools through `start_background`, `background_status`, and `cancel_background`. It can continue independent work while these run. Permissions are resolved before launch, results arrive between steps, and tasks are collected or cancelled before the turn finishes. Background commands stay with an active daemon turn when Desktop disconnects.

Context windows are selected automatically from the model catalog or bundled model defaults. Provider metadata is saved per provider/model, while an explicit context window in Settings takes precedence. Automatic compaction continues to trigger at 80% of the resulting input budget. New engine capabilities trigger an automatic idle-daemon refresh; active work is preserved and must finish before upgrading the daemon.

Use Files & changes above the composer to browse a project, preview text files, and attach exact workspace paths with the + button. Attachments are references, not embedded file contents; the agent can read the specified file directly. Protected credential paths remain excluded. The Git & checkpoints tab shows separate staged and unstaged diffs and file checkpoints. Restore asks for confirmation and refuses to replace newer edits.

Terminal opens a persistent project shell with line input and bounded captured output. Hide keeps the shell running; Stop shell ends it. Closing Desktop stops this shell while agent daemon tasks continue. Full-screen terminal applications are not supported. Mention skill inserts an explicit `$skill-name` into your draft. `/recap` asks the selected model for a conversation summary in a separate request without tools. It preserves history and remains available during a turn.
