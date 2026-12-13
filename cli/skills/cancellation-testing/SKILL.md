---
name: cancellation-testing
description: Verify cancellation and steering preserve completed work and clean up active resources.
---

Hold work at a controlled boundary, request cancellation or steering, then release the boundary. Distinguish explicit cancellation from deferred user input. Assert completed effects are preserved and no duplicate operation occurs. Check timers, streams, promises, and subprocess cleanup.
