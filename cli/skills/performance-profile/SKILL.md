---
name: performance-profile
description: Measure and improve a specific slow operation.
---

Define the observable latency or throughput problem and a representative input. Separate network waits, CPU work, filesystem access, and rendering costs before choosing an optimization. Measure cold and warm behavior where caching matters. Bound caches and define their invalidation and cancellation behavior. Compare before and after using the same fixture and check memory use and correctness. Prefer removing repeated work at its owner to adding speculative parallelism.

