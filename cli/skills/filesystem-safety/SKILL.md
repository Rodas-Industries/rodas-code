---
name: filesystem-safety
description: Review file mutations for path containment, concurrent changes, and recoverability.
---

Resolve the intended root and account for symlinks, junctions, traversal, and platform-specific path forms. Distinguish logical path checks from checks against the actual filesystem target. Recheck a file after a delayed approval before overwriting it. Preserve unrelated work and use atomic writes where appropriate. For recursive removal or moves, verify the final absolute targets and use the native shell consistently. Test containment and stale-write failures with temporary files rather than user data.

