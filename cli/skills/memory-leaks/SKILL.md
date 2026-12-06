---
name: memory-leaks
description: Investigate memory growth across repeated application operations.
---

Distinguish a stable working set or cache from growth that continues after work and cleanup complete. Reproduce repeated open, run, cancel, and close cycles with controlled data. Inspect retained listeners, timers, streams, child processes, and references to old sessions. Use heap or runtime measurements when available and record the measurement conditions. Fix lifecycle ownership and verify that cleanup runs on errors as well as success. Do not attribute all system memory pressure to this application without evidence.

