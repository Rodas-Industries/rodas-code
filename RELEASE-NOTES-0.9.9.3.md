# Rodas 0.9.9.3

CLI and Desktop share the same release. npm uses package version 0.9.9-3; the application and Windows installer display 0.9.9.3.

## Conversation reliability

- Interrupted streamed text and thinking are saved as distinct drafts before retrying. Draft tool calls never execute.
- A thinking-only completion is treated as an incomplete answer: its thinking draft is saved, then retried within the configured retry limit before the turn reports failure.
- Streaming output is checkpointed at most once per second while data arrives. After a process failure, resume recovers the last saved draft and flags uncertain operations for inspection.
- Every failed model request retries within the provider's configured retry budget, except explicit cancellation. The default is five retries, with waits of 1, 2, 4, 8 and 16 seconds. Retry-After only overrides the wait above one second, capped at 30 seconds.
- Completed tool calls are retained. Retrying a provider request does not replay completed tools automatically.
- Request diagnostics include provider, model, protocol, attempt, request ID and elapsed time. Known API keys and common authorization fields are redacted from diagnostic events and conversation exports.
- Permission decisions are recorded without storing approval summaries or secret values.

## Backups and migration

Use /backup to save a JSON conversation backup and /import to restore one. Desktop opens file dialogs; CLI accepts a destination/source path. Backups include conversation history, compaction archives, thinking, attachment references and file checkpoints. A SHA-256 checksum detects accidental changes before import.

Import creates a new conversation in the selected workspace. Original permissions remain recorded as importedPermission, while effective permissions reset to ask, delegation is disabled and queued prompts are cleared. Review imported skills and instructions before continuing. Attachment references do not embed project files. Checkpoint restore still checks the current file hash and requires normal approval.

Legacy unversioned config and session documents are validated before migration. The original is retained as .pre-migration.bak. Invalid or newer formats are rejected without rewriting the source. Existing version-1 documents remain version 1.

## Workspace and background work

Desktop includes a project terminal, file explorer, exact-path attachments, skill mentions, Git review and checkpoint restore. Background tools support independent commands, file inspections, searches and connected MCP operations. Background work keeps its normal permission requirements. Desktop shows live task status and expandable output.

Closing the window disconnects from the daemon; surviving tasks continue. Stopping the daemon interrupts its work. A restarted daemon does not automatically replay side effects. The agent must inspect external state before restarting uncertain operations.

## Context and Desktop preferences

Model context limits use explicit configuration first, provider metadata second and bundled defaults third. Unknown models use an estimated fallback. Desktop shows the source and output reservation. Automatic compaction begins near 80% of the input budget; full original turns remain in archives.

Desktop preferences include appearance, text sizes, density, send shortcut, thinking visibility, startup restoration, notifications and update interval. Update discovery runs periodically while Desktop is open and uses the configured cache interval. Verified installers require matching SHA-256 checksums. Failed downloads or launches leave the current installation available for another attempt.

Desktop provider settings can remove a provider and its saved keys after confirmation. If its endpoint or settings are invalid, other configured models remain selectable so the provider can be repaired or removed.

## Release verification

Run npm run release:verify from the repository root on Windows. It checks versions and committed lockfiles, syntax, both test suites, whitespace, renderer smoke, CLI packaging, Windows installer build, packaged smoke and installer smoke. It generates .artifacts/release-readiness.json and checksums beside each artifact. Use --checks-only on systems that cannot build the Windows installer, or --metadata-only for a quick version check.

CLI archives are written under .artifacts/packages/. The installer is desktop/release/Rodas-Desktop-0.9.9.3-Setup.exe. The GitHub release workflow uploads both verified applications together.

## Limits

Desktop remains a preview and Windows is the packaged installer target. Shell commands run on the host without an OS sandbox. MCP cancellation is best effort and cannot undo external effects. Checkpoints cover built-in file edits, not arbitrary shell or MCP side effects. Backups are integrity checked, not encrypted or signed: store them privately. Redaction cannot identify every secret pasted into ordinary prose. The Windows installer is checksum verified; publisher code signing requires a separately configured signing identity. Streaming checkpoints can lose data received since the latest checkpoint if the process is killed. Offline messages remain saved for explicit continuation; reconnecting does not silently run queued work after a process restart.
