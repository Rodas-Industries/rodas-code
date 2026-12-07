# Rodas Code

Rodas is an agent harness with a terminal app and a desktop preview. Both use the same agent engine, native provider integrations, tools, MCP, skills, hooks, and background daemon.

| Directory | Purpose |
| --- | --- |
| [cli/](cli/) | The rodas-cli npm package, currently 0.9.9.2 (npm: 0.9.9-2) |
| [desktop/](desktop/) | Electron + React desktop preview, currently 0.9.9.2 |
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

Desktop includes MCP configuration, skill controls, and verified GitHub updates. Update checks run at startup and every 15 minutes while the packaged app is open, with a 15-minute cache. To check immediately, open Settings and select **Check for Desktop updates**. This bypasses the cache without restarting the app or deleting files. When an update is available, the popup offers Download and install or Later. Installation requires confirmation.

Desktop remains a preview. It does not yet include a built-in terminal or Git review/checkpoint restore UI. The shared engine also reads existing CLI/project configuration. CLI and desktop cannot edit the same idle conversation concurrently; an active daemon task can be viewed from either client.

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

Publishing one GitHub release tagged v0.9.9.2 builds and tests both applications. After both builds succeed, the release workflow uploads rodas-cli-0.9.9-2.tgz, SHA256SUMS, Rodas-Desktop-0.9.9.2-Setup.exe, and SHA256SUMS-desktop.txt to that same release. The CLI updater keeps its existing archive and checksum names. The workflow does not publish to npm. Future releases must update both package versions and lockfiles together with the CLI engine version; a validation script enforces this. See [CLI documentation](cli/README.md) for terminal features and registry commands.

The local registry's existing data stays at .artifacts/registry/ at repository root. Root registry scripts forward to the CLI scripts, so the existing setup remains available after the move.

Run `npm run pack:cli` to create a local CLI archive under `.artifacts/packages/`. Local package archives stay out of the repository root.
