---
name: schema-validation
description: Implement boundary validation with predictable errors and no partial mutation.
---

Identify the point where external data becomes trusted application state. Validate types, lengths, ranges, enums, object shape, and cross-field invariants before mutation. Distinguish omitted values from null and false when those have different meanings. Avoid silently normalizing invalid inputs into privileged defaults. Return actionable field errors without echoing secrets. Test malformed payloads, extra keys, and boundary values, and assert persisted state remains unchanged after rejection.

