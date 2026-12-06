---
name: test-fixtures
description: Build isolated deterministic fixtures for stateful, networked, or process-based tests.
---

Use temporary directories and local mock services with explicit cleanup. Supply credentials and configuration from the fixture rather than reading the developer’s real state. Choose loopback ports without assuming a fixed port is free or permitted. Synchronize on observable readiness and events, not arbitrary delays. Provide controls to pause at meaningful boundaries for cancellation and race tests. Verify child processes and file handles are released even when an assertion fails.

