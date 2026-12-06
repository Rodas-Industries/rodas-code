---
name: database-migration
description: Design or apply a schema migration with data preservation and rollback planning.
---

Inspect the actual database engine, migration framework, schema, and deployment sequence. Separate additive changes from destructive operations and account for old and new application versions running together. Validate existing rows before tightening constraints. Test the migration on disposable representative data and verify queries and indexes afterward. Describe recovery and stopping conditions before externally mutating a real database. Never infer permission to run a production migration from permission to write its code.

