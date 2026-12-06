---
name: ci-troubleshooting
description: Diagnose a CI failure that differs from local execution.
---

Start with the exact failing job, checked-out commit, command, runtime, and first meaningful error. Compare runner environment assumptions such as temp paths, available shells, ports, and process startup cost. Reproduce the relevant difference in an isolated local fixture when possible. Keep release workflows building the intended immutable tag rather than silently switching to the default branch. Fix the owning code or test and explain which commit or tag must contain the change before a rerun can use it.

