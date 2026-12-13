# Rodas Code

Release notes and verification for the current build: [0.9.9.4](release_notes/RELEASE_0.9.9.4.md). Run npm run release:verify on Windows to verify and package CLI and Desktop together.

Rodas is an agent harness with a terminal app and a desktop preview. Both use the same agent engine, native provider integrations, tools, MCP, skills, hooks, and background daemon.

Agents can run independent commands, file inspections/searches, web searches, and MCP calls in the background while continuing other work. They can inspect status and command output, cancel tasks, and receive completion results between steps. Required permissions stay in effect, and background tasks are collected or cancelled before the turn finishes.

Both apps automatically use model-specific context windows, with discovered provider limits taking precedence and manual settings preserved. `/context` reports the selected limit and its source. Idle daemons refresh automatically when an updated engine requires new capabilities, including background tools.

| Directory | Purpose |
| --- | --- |
| [cli/](cli/) | The rodas-cli npm package, currently 0.9.9.4 (npm: 0.9.9-4) |
| [desktop/](desktop/) | Electron + React desktop preview, currently 0.9.9.4 |
| [.github/workflows/](.github/workflows/) | Checks, CLI release packaging, and desktop installer builds |

## Run from source

Install Node.js 22.12 or later, then run from this directory:

~~~sh
npm run setup
npm start
~~~

On Windows, use npm.cmd if PowerShell blocks npm's script shim. Setup installs the two independent projects with their committed lockfiles. npm start builds and opens Rodas Desktop. To launch the CLI instead:

~~~sh
npm run cli
~~~

To install the terminal commands from this checkout:

~~~sh
npm install --global ./cli
~~~

The package name stays **rodas-cli**, with **rodas**, **rodas-cli**, and **rodas-code** executables. GitHub updates continue to use **Rodas-Industries/rodas-code**. The root is private and is not the publishable CLI package.

## Desktop preview

Open a project or choose Chat without a project, configure a provider in Settings, choose a model, and send a task. Desktop can reuse CLI providers and saved conversations. New desktop API keys use Electron's OS-backed encrypted storage and are excluded from returned application state and session files. They are separate from CLI keys. Existing CLI keys retain their existing storage format.

The preview includes streaming Markdown, an anchored searchable model dropdown, adjacent per-model reasoning controls, multiple providers and keys, Plan/Edit mode, permission approvals, native user questions, queued messages, expandable tool output and file diffs, context usage, plans, subagent reports, and Rodas Router balance and quota indicators. Subagents require explicit opt-in. Full access requires a separate native confirmation.

Closing the window detaches from running work. It does **not** stop the daemon. Reopen the conversation to reconnect. Use the Stop button or Esc in the composer to end the current turn, or the CLI's task management commands. A daemon restart interrupts active tasks; reconnecting the desktop does not replay the prompt.

Desktop includes MCP configuration, skill controls, and verified GitHub updates. Settings has dedicated Appearance, Chat & startup, Agent, Updates, Providers, and MCP tabs. Customize themes, accents, font sizes, spacing, input shortcuts, thinking, restoration, notifications, and request limits. Existing conversation permissions remain unchanged.

Update checks run at startup and every 15 minutes by default while the packaged app is open. Settings > Updates can disable automatic checks or change the cache to 5, 15, 30, or 60 minutes. **Check for Desktop updates** bypasses the cache without restarting the app or deleting files. When an update is available, the popup offers Download and install or Later. Installation requires confirmation.

Desktop remains a preview. It includes a persistent project shell, a file explorer with text previews and file attachment chips, separate staged and unstaged Git diffs, and guarded file checkpoint restoration. The shell uses line input and captured output; interactive full-screen terminal programs are not supported. Restoring a checkpoint requires confirmation, preserves conversation history, and refuses to overwrite newer file changes. The shared engine also reads existing CLI/project configuration. CLI and desktop cannot edit the same idle conversation concurrently; an active daemon task can be viewed from either client.

See [desktop/README.md](desktop/README.md) for keyboard shortcuts, storage, and packaging.

## Checks and builds

~~~sh
npm run check
npm test
npm run build
npm --prefix desktop run smoke
npm run dist:desktop
~~~

dist:desktop creates an unsigned Windows installer under desktop/release/. Desktop and CLI share the same release version. Desktop is not installed globally with npm.

Publishing one GitHub release tagged v0.9.9.4 builds and tests both applications. After both builds succeed, the release workflow uploads rodas-cli-0.9.9-4.tgz, SHA256SUMS, Rodas-Desktop-0.9.9.4-Setup.exe, and SHA256SUMS-desktop.txt to that same release. The CLI updater keeps its existing archive and checksum names. The workflow does not publish to npm. Future releases must update both package versions and lockfiles together with the CLI engine version; a validation script enforces this. See [CLI documentation](cli/README.md) for terminal features and registry commands.

The local registry's existing data stays at .artifacts/registry/ at repository root. Root registry scripts forward to the CLI scripts, so the existing setup remains available after the move.

Run `npm run pack:cli` to create a local CLI archive under `.artifacts/packages/`. Local package archives stay out of the repository root.

Version 0.9.9.4 adds 16 bundled skills, including creator guidance and 14 testing workflows. Agents can use `create_skill` to create a reusable skill after approval; full access bypasses that approval, while Plan and read-only modes deny creation. Mention `$skill-name` in a message or use Desktop’s Mention skill control. `/recap` asks the selected model to summarize saved requests, replies, changed files, verification, and next steps. It uses a separate request without tools, preserves history, and remains available during a turn. Large transcripts are bounded to fit the recap request.

CLI 0.9.9 predates four-part release tag support. To upgrade once from that version, run:

~~~sh
npm install --global https://github.com/Rodas-Industries/rodas-code/releases/download/v0.9.9.2/rodas-cli-0.9.9-2.tgz
~~~

Subsequent releases support normal `rodas update` discovery for numeric revisions.
