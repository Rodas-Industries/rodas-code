---
name: state-persistence
description: Implement or repair durable user state and exact session restoration.
---

Define the persisted schema and which transient values must stay out of it. Validate loaded data and handle older records without silently discarding user content. Use atomic replacement for file-backed state and a clear owner for concurrent writes. Save important user choices at the time they change. Test a real close and reopen using an isolated data directory, including empty sessions, partial work, and changed defaults. Preserve provenance and permissions when restoring conversation state.

