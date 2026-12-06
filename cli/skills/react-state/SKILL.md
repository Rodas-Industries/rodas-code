---
name: react-state
description: Repair React state synchronization, stale closures, and effect lifecycle bugs.
---

Identify the authoritative owner for each state value and avoid competing local copies of server state. Check effect dependencies and callbacks for stale session or request identities. Ignore or cancel obsolete asynchronous results when the selected entity changes. Prefer functional updates when the next value depends on the previous value. Verify development remount behavior and cleanup. Reproduce the bug through user actions rather than asserting hook implementation details.

