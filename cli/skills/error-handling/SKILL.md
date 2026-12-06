---
name: error-handling
description: Improve failure propagation and recovery for a specific application flow.
---

Distinguish user input errors, cancellation, transport failures, and corrupted state. Preserve useful cause and context while omitting credentials. Define which cleanup must run and which partial effects may already have occurred. Retry only when the operation is safe to repeat, using bounded attempts and cancellation-aware delays. Ensure the UI offers a recovery action that actually exists. Verify failures before and after the first side effect and avoid reporting success when only cleanup succeeded.

