---
name: regression-tests
description: Add tests that distinguish a corrected bug from its original behavior.
---

Turn the user-visible failure into the smallest deterministic reproduction at the layer that owns it. Prefer observable output, persisted state, or actual request payloads over source-text assertions. Include the relevant negative case and cleanup. Where practical, confirm the reproduction fails with the original behavior. Avoid sleep-based synchronization, real credentials, and assertions that merely restate implementation details. Run the new test and the surrounding suite, and report any behavior that remains untested.

