---
name: refactor-plan
description: Plan and carry out a behavior-preserving restructuring of existing code.
---

Identify public interfaces, state ownership, side effects, and existing callers before moving code. State the invariants that must survive, including error paths and serialization formats. Prefer small extraction or migration steps that remain reviewable. Keep generated files out of the source refactor. Use existing behavioral tests to guard the change and add coverage only for a meaningful untested boundary. Describe any compatibility shim and when it can be removed.

