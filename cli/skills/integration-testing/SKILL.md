---
name: integration-testing
description: Verify interactions across services, persistence, or application boundaries.
---

Exercise the real boundary code with isolated temporary state and fixture services. Verify both the returned result and persisted effects. Cover unavailable dependencies, malformed replies, and recovery without duplicating unit cases. Clean up resources even when assertions fail; never use real credentials.
