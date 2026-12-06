---
name: async-races
description: Investigate ordering bugs involving concurrent work, callbacks, and cleanup.
---

Write down the shared state and the competing events that can update it. Identify the point where ownership changes and require stale callbacks to prove they still own the state before committing. Prefer explicit signals, sequence numbers, or scoped cancellation to timing assumptions. Check cleanup during success, failure, cancellation, and immediate restart. Build a controlled fixture that pauses at the contested boundary and exercises both event orders. Do not serialize unrelated work merely to conceal a local race.

