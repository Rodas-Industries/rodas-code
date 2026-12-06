---
name: hook-design
description: Implement lifecycle hooks with clear event order and bounded execution.
---

Specify the event payload, when the hook runs relative to mutation, and whether failure blocks the operation. Prevent duplicate execution after reconnect or replay. Apply the same shell permissions and credential handling as ordinary commands. Bound runtime and output and make cancellation cleanup proportional to the event. Test successful hooks, nonzero exits, timeouts, permission denial, and shutdown. Avoid using hooks to grant privileges beyond the conversation’s current permissions.

