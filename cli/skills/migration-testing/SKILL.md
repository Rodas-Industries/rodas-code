---
name: migration-testing
description: Verify persisted state and schema migrations preserve old data safely.
---

Create fixtures for supported old versions and interrupted migrations. Check defaults, unknown fields, idempotent reopening, and rollback or recovery behavior. Compare meaningful persisted values instead of raw platform-dependent paths. Never run migration tests against user data.
