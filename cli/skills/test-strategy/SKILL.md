---
name: test-strategy
description: Choose meaningful test coverage for a feature based on observable behavior and failure risks.
---

Map user-visible outcomes to boundaries: input validation, state changes, external failures, and recovery. Prefer a small set of tests that would fail if behavior broke. Separate unit, integration, and end-to-end responsibilities; avoid repeating the same assertion at every layer. List uncovered risks when environment constraints prevent validation.
