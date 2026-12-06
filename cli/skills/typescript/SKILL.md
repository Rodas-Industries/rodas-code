---
name: typescript
description: Improve TypeScript contracts and resolve type errors without hiding runtime bugs.
---

Identify the runtime boundary behind the type error and verify the actual input shape. Prefer discriminated unions and narrowing over assertions or broad any types. Keep optional, null, and undefined semantics aligned with serialization and API behavior. Validate untrusted data before assigning a trusted type. Preserve exported interfaces and avoid changing compiler strictness to silence a local problem. Run the relevant type checker and behavioral tests; successful compilation alone does not prove the integration works.

