---
name: test-repair
description: Repair a failing test suite without hiding a product regression.
---

Read the complete first failure and inspect setup and cleanup before changing assertions. Determine whether the implementation, expectation, platform assumption, or fixture is wrong. Compare canonical paths for filesystem identity and control time or randomness when those are incidental. Preserve assertions about user-visible behavior. Do not solve races with larger arbitrary sleeps or skip failing platforms. Reproduce the original failure condition and run the repaired test with its neighboring cases.

