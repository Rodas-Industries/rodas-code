# Rodas Desktop preview

An Electron and React interface for the Rodas agent engine. Desktop and CLI share version 0.9.6 and are attached to the same GitHub release. Desktop is an early preview.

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
~~~

Tests use isolated configuration and local mock providers. Smoke tests open the built renderer in Electron, exercise the secure bridge, and save screenshots under the root .artifacts/ directory. They do not use real provider credentials. Linux UI smoke tests need a display server, such as xvfb-run -a npm run smoke.

pack creates an unpacked application. dist creates an unsigned Windows NSIS installer in release/; Windows may show a SmartScreen warning until releases are signed. smoke:packaged tests the unpacked Windows application, its bundled engine, and a task surviving termination and reattachment. The manual Build desktop preview GitHub workflow uploads installer artifacts without publishing a release or changing the CLI version. The release workflow attaches the CLI and installer to the same GitHub release only after both pass their checks. Desktop auto-updates and signed releases are future work.

The renderer has no Node integration or network access, a sandboxed preload, a restrictive CSP, and a small validated IPC API. Credentials and daemon authentication stay in the main process. Raw HTML and remote images in model Markdown are not rendered. Navigation and new browser windows are blocked.
