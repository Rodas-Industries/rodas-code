---
name: flaky-test-diagnosis
description: Find nondeterministic test failures caused by timing, shared state, or environment differences.
---

Reproduce with the same platform and parallelism when possible. Inspect resource ownership, cleanup, clocks, asynchronous boundaries, and path normalization. Replace arbitrary sleeps with bounded waits for the behavior under test. Preserve failure diagnostics and do not weaken assertions merely to obtain a pass.
