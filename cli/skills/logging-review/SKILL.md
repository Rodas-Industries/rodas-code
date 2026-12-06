---
name: logging-review
description: Add focused diagnostics without leaking user data or overwhelming output.
---

Start from the operational question a log must answer. Record stable identifiers, event order, durations, and error categories rather than entire payloads. Exclude credentials and avoid unnecessary conversation or file contents. Keep interactive output distinct from machine-readable events. Bound buffers and account for reconnect replay and duplicate events. Verify the diagnostics identify the original failure and that disabled or normal operation remains quiet.

